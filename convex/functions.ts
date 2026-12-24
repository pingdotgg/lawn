/* eslint-disable no-restricted-imports */
import {
  action as rawAction,
  internalAction as rawInternalAction,
  internalMutation as rawInternalMutation,
  internalQuery as rawInternalQuery,
  mutation as rawMutation,
  query as rawQuery,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
/* eslint-enable no-restricted-imports */
import type {
  DefaultFunctionArgs,
  RegisteredAction,
  RegisteredMutation,
  RegisteredQuery,
} from "convex/server";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { DataModel, Doc } from "./_generated/dataModel";
import { Triggers } from "convex-helpers/server/triggers";
import {
  customAction,
  customCtx,
  customMutation,
  customQuery,
} from "convex-helpers/server/customFunctions";
import { agentActor, sessionActor, type Actor } from "./auth";
import { syncFolderEntry, syncVideoEntry } from "./searchEntries";

// Every mutation must be built from the wrappers below (enforced by ESLint) so
// these triggers see all writes to `projects` and `videos`.
export const triggers = new Triggers<DataModel>();

const LATE_UPLOAD_DELETION_DELAY_MS = 24 * 60 * 60 * 1000;

triggers.register("projects", async (ctx, change) => {
  if (change.operation === "update" && change.oldDoc.name === change.newDoc.name) return;
  await syncFolderEntry(ctx, change.id, change.newDoc);
});

triggers.register("videos", async (ctx, change) => {
  // Upload progress and Mux polling patch videos constantly; skip those writes.
  if (
    change.operation === "update" &&
    change.oldDoc.title === change.newDoc.title &&
    change.oldDoc.projectId === change.newDoc.projectId &&
    change.oldDoc.supersededByVideoId === change.newDoc.supersededByVideoId
  ) {
    return;
  }
  await syncVideoEntry(ctx, change.id, change.newDoc);
});

// A video owns the file and Mux asset it points at. Media it stops pointing at is deleted, whether
// the video got a new file, gave up its upload, or is gone (alone or with its folder or team).
// Queued in a table because one transaction can delete more videos than it may schedule jobs (1,000).
triggers.register("videos", async (ctx, { oldDoc, newDoc }) => {
  if (!oldDoc) return;
  const s3Key = oldDoc.s3Key === newDoc?.s3Key ? undefined : oldDoc.s3Key;
  const muxAssetId = oldDoc.muxAssetId === newDoc?.muxAssetId ? undefined : oldDoc.muxAssetId;
  if (!s3Key && !muxAssetId) return;

  const file = { s3Key, s3MultipartUploadId: s3Key && oldDoc.s3MultipartUploadId };
  await ctx.db.insert("mediaDeletions", { ...file, muxAssetId });
  if (s3Key && oldDoc.status === "uploading") {
    // The browser may still be sending this file, and it can land after the first deletion.
    await ctx.db.insert("mediaDeletions", {
      ...file,
      notBefore: Date.now() + LATE_UPLOAD_DELETION_DELAY_MS,
    });
  }
});

// --- Public builders --------------------------------------------------------
//
// Authentication happens here, once, at the entry point. Handlers receive the
// result as `ctx.actor` (null when signed out) and pass it explicitly to the
// access checks in convex/auth.ts. Nothing downstream reads `ctx.auth`, except
// `teams.deleteTeamData`, which checks the session again.

const sessionQuery = customQuery(
  rawQuery,
  customCtx(async (ctx) => ({ actor: await sessionActor(ctx) })),
);
const sessionMutation = customMutation(
  rawMutation,
  customCtx(async (ctx) => ({ ...triggers.wrapDB(ctx), actor: await sessionActor(ctx) })),
);
const sessionAction = customAction(
  rawAction,
  customCtx(async (ctx) => ({ actor: await sessionActor(ctx) })),
);

// Remembers each public function's definition so the `agentTwin*` helpers at
// the bottom can register an internal twin that runs the exact same validators
// and handler. The builders keep their types, so nothing changes for callers.
const definitions = new WeakMap<object, unknown>();

function remember<Registered extends object>(registered: Registered, definition: unknown) {
  definitions.set(registered, definition);
  return registered;
}

export const query: typeof sessionQuery = (definition) =>
  remember(sessionQuery(definition), definition);
export const mutation: typeof sessionMutation = (definition) =>
  remember(sessionMutation(definition), definition);
export const action: typeof sessionAction = (definition) =>
  remember(sessionAction(definition), definition);
export const internalMutation = customMutation(rawInternalMutation, customCtx(triggers.wrapDB));

/** The `ctx` of a handler built with `query` above. */
export type ActorQueryCtx = QueryCtx & { actor: Actor | null };
/** The `ctx` of a handler built with `mutation` above. */
export type ActorMutationCtx = MutationCtx & { actor: Actor | null };
/** The `ctx` of a handler built with `action` above. */
export type ActorActionCtx = ActionCtx & { actor: Actor | null };

// --- Agent builders ---------------------------------------------------------
//
// A CLI login or MCP connection acts as the person who approved it. These
// builders register INTERNAL functions. Callers pass only the connection id;
// the builder re-reads the stored connection, so the actor always comes from
// the database and a revoked or expired connection stops working at once.
// Handlers then run with that actor and perform the same checks as a browser
// session would.

const agentArgs = { agentConnectionId: v.id("agentConnections") };

const REVOKED_MESSAGE = "This agent connection was revoked or expired.";
const READ_ONLY_MESSAGE =
  "This agent connection is read-only. Reconnect with full access to make changes.";
// Enough for the largest bulk command (100 ids), so no target is ever cut off.
const AUDIT_ARGS_MAX_LENGTH = 8000;
const AUDIT_REDACTED_KEYS = new Set(["password"]);

function liveConnection(connection: Doc<"agentConnections"> | null) {
  if (!connection || connection.expiresAt <= Date.now()) {
    throw new ConvexError(REVOKED_MESSAGE);
  }
  return connection;
}

function auditArgs(args: Record<string, unknown>) {
  const json = JSON.stringify(args, (key, value: unknown) =>
    AUDIT_REDACTED_KEYS.has(key) ? "[redacted]" : value,
  );
  return json.length > AUDIT_ARGS_MAX_LENGTH ? `${json.slice(0, AUDIT_ARGS_MAX_LENGTH)}…` : json;
}

const agentQuery = customQuery(rawInternalQuery, {
  args: agentArgs,
  input: async (ctx, { agentConnectionId }) => {
    const connection = liveConnection(await ctx.db.get(agentConnectionId));
    return { ctx: { actor: agentActor(connection) }, args: {} };
  },
});

const agentMutation = customMutation(rawInternalMutation, {
  args: agentArgs,
  input: async (ctx, { agentConnectionId }, extra: { audit: string }) => {
    const connection = liveConnection(await ctx.db.get(agentConnectionId));
    // Second line of defence behind the command layer: no write of any kind
    // from a read-only connection.
    if (connection.access !== "full") throw new ConvexError(READ_ONLY_MESSAGE);

    return {
      // Same trigger wrapper as browser mutations, so search indexing runs.
      ctx: { ...triggers.wrapDB(ctx), actor: agentActor(connection) },
      args: {},
      // Runs in the mutation's transaction: a change and its audit row commit
      // together or not at all.
      onSuccess: async ({ args }) => {
        await ctx.db.insert("agentAuditLog", {
          connectionId: connection._id,
          connectionName: connection.name,
          userId: connection.userId,
          action: extra.audit,
          args: auditArgs(args),
        });
      },
    };
  },
});

const agentAction = customAction(rawInternalAction, {
  args: agentArgs,
  // Annotated because `internal` includes this module, which would otherwise
  // make the builder's type depend on itself.
  input: async (
    ctx,
    { agentConnectionId },
    extra: { audit?: string },
  ): Promise<{ ctx: { actor: Actor }; args: Record<string, never> }> => {
    const actor: Actor | null = await ctx.runQuery(internal.agentAuth.connectionActor, {
      connectionId: agentConnectionId,
    });
    if (!actor) throw new ConvexError(REVOKED_MESSAGE);

    // An action with an audit name changes something. Its writes go through
    // internal mutations, so the read-only check lives here.
    if (extra.audit && actor.agent?.access !== "full") throw new ConvexError(READ_ONLY_MESSAGE);
    return { ctx: { actor }, args: {} };
  },
});

// --- Agent twins ------------------------------------------------------------
//
// `agentTwinQuery(videos.get)` registers an internal function with the same
// validators and handler as `videos.get`, plus the `agentConnectionId` arg.
// convex/agentApi.ts and convex/agentActions.ts are the only places these are
// used: together they are the allowlist of what an agent can reach.

function definitionOf(registered: object) {
  const definition = definitions.get(registered);
  if (!definition) {
    throw new Error("Agent twins need a function built with the convex/functions.ts builders.");
  }
  return definition;
}

export function agentTwinQuery<Args extends DefaultFunctionArgs, Returns>(
  registered: RegisteredQuery<"public", Args, Returns>,
) {
  // The stored definition is the one `registered` was built from, so its
  // handler has exactly these argument and return types.
  const definition = definitionOf(registered) as {
    handler: (ctx: ActorQueryCtx, args: Args) => Returns;
  };
  return agentQuery(definition);
}

/** `audit` names the change in the audit log, e.g. "videos.update". */
export function agentTwinMutation<Args extends DefaultFunctionArgs, Returns>(
  registered: RegisteredMutation<"public", Args, Returns>,
  audit: string,
) {
  const definition = definitionOf(registered) as {
    handler: (ctx: ActorMutationCtx, args: Args) => Returns;
  };
  return agentMutation({ ...definition, audit });
}

/**
 * Pass `audit` for an action that changes something; omit it for reads.
 *
 * An action is not one transaction: it can commit part of its work and then
 * fail, or outlive the connection that started it. So its audit row is written
 * before it runs, recording that the agent started this change.
 */
export function agentTwinAction<Args extends DefaultFunctionArgs, Returns>(
  registered: RegisteredAction<"public", Args, Returns>,
  audit?: string,
) {
  const definition = definitionOf(registered) as {
    handler: (ctx: ActorActionCtx, args: Args) => Returns;
  };
  if (!audit) return agentAction(definition);

  return agentAction({
    ...definition,
    audit,
    handler: async (ctx: ActorActionCtx, args: Args) => {
      const connectionId = ctx.actor?.agent?.connectionId;
      if (!connectionId) throw new ConvexError(REVOKED_MESSAGE);
      await ctx.runMutation(internal.agentAuth.recordAudit, {
        connectionId,
        action: audit,
        args: auditArgs(args),
      });
      return await definition.handler(ctx, args);
    },
  });
}
