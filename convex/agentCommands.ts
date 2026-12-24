import { ConvexError } from "convex/values";
import { z } from "zod";
import { internal } from "./_generated/api";
import type { Id, TableNames } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import type { AgentAccess } from "./auth";
import { configuredSiteOrigin, destructiveAgentCommandsAllowed, siteOrigin } from "./deployment";

// The one command layer behind both front doors: the CLI API
// (POST /api/agents/v1/<command>) and the hosted MCP server (/mcp).
//
// A command validates its input, then calls the agent twins in
// convex/agentApi.ts and convex/agentActions.ts with the caller's connection
// id. Those twins are where access is decided. This layer adds three gates of
// its own before anything runs: read-only connections cannot use write
// commands, destructive commands need an explicit confirmation, and preview
// deployments refuse destructive commands outright.

export type Agent = {
  connectionId: Id<"agentConnections">;
  access: AgentAccess;
  source: "cli" | "mcp";
};

type CommandKind = "read" | "write" | "destructive";

type CommandResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; status: number; message: string };

class CommandFailure extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const fail = (status: number, message: string) => new CommandFailure(status, message);

// --- Input pieces -----------------------------------------------------------

// Ids arrive as strings from agents. Convex re-validates each one against its
// table when the twin runs, so a wrong or foreign id never reaches a handler.
// Dashboard URLs are /dashboard/<team>/<folder>/<video>. People paste them, so
// they work wherever the matching id does.
function idFromDashboardUrl(value: string, table: TableNames) {
  if (!/^https?:\/\//.test(value) || !URL.canParse(value)) return value;
  const [root, , folder, video] = new URL(value).pathname.split("/").filter(Boolean);
  if (root !== "dashboard") return value;
  return (table === "videos" ? video : table === "projects" ? folder : undefined) ?? value;
}

const id = <Table extends TableNames>(table: Table, description: string) =>
  z
    .string()
    .min(1)
    .max(500)
    .describe(description)
    .transform((value) => idFromDashboardUrl(value, table) as Id<Table>);

const videoId = id("videos", "Video id, from videos or search. A lawn dashboard URL works too.");
const folderId = id(
  "projects",
  "Folder id, from folders or search. A lawn dashboard URL works too.",
);
const team = z
  .string()
  .min(1)
  .max(120)
  .optional()
  .describe("Team slug, name or id. Required when you belong to more than one team.");
const confirm = z
  .literal(true, {
    error:
      "This is permanent. Ask the user for an explicit yes, then pass confirm: true (--yes in the CLI).",
  })
  .describe("Must be true. Set it only after the user explicitly said yes to this exact deletion.");

const UPLOAD_CONTENT_TYPES = [
  "video/mp4",
  "video/x-m4v",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
] as const;

// --- Output pieces ----------------------------------------------------------

const iso = (ms: number | undefined | null) =>
  typeof ms === "number" ? new Date(ms).toISOString() : null;

function timecode(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** Accepts seconds or a timecode like 1:23 or 1:02:03. */
function parseTimestamp(value: number | string) {
  if (typeof value === "number") return value;
  // Digits only, so "1::30" and "1e308:0" are refused instead of guessed at.
  if (!/^\d{1,6}(\.\d{1,3})?$|^\d{1,4}(:\d{1,2}){1,2}(\.\d{1,3})?$/.test(value)) {
    throw fail(400, "Use seconds or a timecode like 1:23 for the timestamp.");
  }
  return value.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

const urls = {
  folder: (teamSlug: string, folder: string) => `${siteOrigin()}/dashboard/${teamSlug}/${folder}`,
  video: (teamSlug: string, folder: string, video: string) =>
    `${siteOrigin()}/dashboard/${teamSlug}/${folder}/${video}`,
  watch: (publicId: string) => `${siteOrigin()}/watch/${publicId}`,
  share: (token: string) => `${siteOrigin()}/share/${token}`,
};

// --- Shared lookups ---------------------------------------------------------

const as = (agent: Agent) => ({ agentConnectionId: agent.connectionId });

async function listTeams(ctx: ActionCtx, agent: Agent) {
  const teams = await ctx.runQuery(internal.agentApi.teamsList, as(agent));
  return teams.map((item) => ({ id: item._id, slug: item.slug, name: item.name, role: item.role }));
}

async function resolveTeam(ctx: ActionCtx, agent: Agent, selector: string | undefined) {
  const teams = await listTeams(ctx, agent);
  if (teams.length === 0) throw fail(403, "You are not a member of any lawn team.");

  if (!selector) {
    if (teams.length === 1) return teams[0];
    throw fail(
      400,
      "You belong to several teams. Run teams, then pass one as team (--team in the CLI).",
    );
  }

  // An exact id or slug always wins. Names are only a fallback, since two
  // teams can share one and a name can equal another team's slug.
  const key = selector.trim().toLowerCase();
  const exact = teams.filter((item) => item.id === selector || item.slug === key);
  const matches = exact.length ? exact : teams.filter((item) => item.name.toLowerCase() === key);
  if (matches.length === 1) return matches[0];
  throw fail(
    matches.length ? 400 : 404,
    matches.length
      ? "That team name is ambiguous. Use its slug from teams."
      : "No team by that name. Run teams to see yours.",
  );
}

/** Team and folder for a video or folder id. Fails the same way for missing and forbidden. */
async function resolveContext(
  ctx: ActionCtx,
  agent: Agent,
  target: { videoId: Id<"videos"> } | { projectId: Id<"projects"> },
) {
  const context = await ctx.runQuery(internal.agentApi.workspaceResolveContext, {
    ...as(agent),
    ...target,
  });
  if (!context?.project) {
    throw fail(404, "videoId" in target ? "Video not found." : "Folder not found.");
  }
  return { team: context.team, project: context.project, video: context.video };
}

// Compares paths however they were typed: "A/B", "/A/B/" and the "A / B" that
// lawn prints are the same place. Whole paths are compared, never split into
// names, because a folder name can itself contain a slash.
const normalizePath = (path: string) =>
  path
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean)
    .join("/");

// What every Convex document id looks like: 31 to 37 characters of lowercase base32.
const CONVEX_ID_SHAPE = /^[0-9a-hjkmnp-tv-z]{31,37}$/;

/**
 * The folder an agent named by id, dashboard URL or path ("Campaigns/Spring").
 * An id always wins and carries its own team. A path is looked up in one team.
 */
export async function resolveFolder(
  ctx: ActionCtx,
  agent: Agent,
  folder: string,
  teamSelector: string | undefined,
): Promise<Id<"projects">> {
  const value = idFromDashboardUrl(folder, "projects");
  const context = await ctx.runQuery(internal.agentApi.workspaceResolveContext, {
    ...as(agent),
    projectId: value,
  });
  if (context?.project) {
    if (teamSelector && (await resolveTeam(ctx, agent, teamSelector)).id !== context.team._id) {
      throw fail(400, `That folder belongs to another team: ${context.team.slug}.`);
    }
    return context.project._id;
  }
  // A URL or an id that leads nowhere is a mistake to report, not a path to try.
  if (/^https?:\/\//.test(folder) || CONVEX_ID_SHAPE.test(value)) {
    throw fail(404, "Folder not found.");
  }

  const path = normalizePath(folder);
  if (!path) throw fail(400, "Name a folder. Videos cannot be uploaded to the top of a team.");
  const selected = await resolveTeam(ctx, agent, teamSelector);
  const folders = await ctx.runQuery(internal.agentApi.projectsListForMove, {
    ...as(agent),
    teamId: selected.id,
  });
  const matches = folders.filter((item) => normalizePath(item.path) === path);
  if (matches.length === 1) return matches[0]._id;
  if (matches.length > 1) {
    const ids = matches.map((item) => item._id).join(", ");
    throw fail(400, `Several folders share the path "${path}". Pass one by id: ${ids}.`);
  }
  throw fail(
    404,
    `No folder "${path}" in team ${selected.slug}. Paths start at the team's top level and match names exactly. Run folders to see what is there. To create it, run mkdir once per missing folder, with its parent's id as parent.`,
  );
}

// Threads are one level deep: a reply to a reply would never be shown. So a
// reply always attaches to the top-level comment of the thread it answers.
async function threadRoot(
  ctx: ActionCtx,
  agent: Agent,
  video: Id<"videos">,
  comment: Id<"comments">,
) {
  const threads = await ctx.runQuery(internal.agentApi.commentsGetThreaded, {
    ...as(agent),
    videoId: video,
  });
  const root = threads.find(
    (thread) => thread._id === comment || thread.replies.some((reply) => reply._id === comment),
  );
  if (!root) throw fail(404, "That comment is not on this video.");
  return root;
}

const PENDING_UPLOAD_MESSAGE =
  "This video is not waiting for an upload. Use version to upload a new cut of it.";

// Resuming, sending parts and aborting are only for an upload in flight. The
// storage actions refuse them for a finished video too, but this names the way
// forward.
async function requirePendingUpload(
  ctx: ActionCtx,
  agent: Agent,
  video: Id<"videos">,
  allowed: readonly ("uploading" | "failed")[],
) {
  const details = await ctx.runQuery(internal.agentApi.videosGet, { ...as(agent), videoId: video });
  if (!allowed.some((status) => status === details.status)) {
    throw fail(409, PENDING_UPLOAD_MESSAGE);
  }
  return details;
}

// What the CLI needs to send the bytes, and nothing else: storage keys and
// multipart upload ids stay on the server.
function uploadPlan(
  upload:
    | { strategy: "single"; url: string }
    | {
        strategy: "multipart";
        partSizeBytes: number;
        partCount: number;
        uploadedParts: { partNumber: number; etag: string }[];
      }
    | { strategy: "already_uploaded" },
) {
  switch (upload.strategy) {
    case "single":
      return { strategy: upload.strategy, url: upload.url };
    case "multipart":
      return {
        strategy: upload.strategy,
        partSizeBytes: upload.partSizeBytes,
        partCount: upload.partCount,
        uploadedParts: upload.uploadedParts,
      };
    default:
      return { strategy: upload.strategy };
  }
}

// --- Commands ---------------------------------------------------------------

type CommandInfo = {
  description: string;
  /** read: any connection. write: full access only. destructive: also needs confirm. */
  kind: CommandKind;
  /** Exposed as an MCP tool. Uploads need local files, so they are CLI only. */
  mcp: boolean;
};

export type AgentCommand = CommandInfo & {
  input: z.ZodType;
  /** Validates the raw input against `input`, then runs the command. */
  execute: (ctx: ActionCtx, agent: Agent, rawInput: unknown) => Promise<Record<string, unknown>>;
};

// Each command is written against its own input type; the table holds them in
// one uniform shape. Validation is the bridge, so no command ever sees input
// its schema did not produce.
function command<Schema extends z.ZodType>(
  definition: CommandInfo & {
    input: Schema;
    run: (
      ctx: ActionCtx,
      agent: Agent,
      input: z.output<Schema>,
    ) => Promise<Record<string, unknown>>;
  },
): AgentCommand {
  const { run, ...info } = definition;
  return {
    ...info,
    execute: async (ctx, agent, rawInput) => {
      const input = definition.input.safeParse(rawInput ?? {});
      if (!input.success) throw fail(400, inputMessage(input.error));
      return await run(ctx, agent, input.data);
    },
  };
}

// Annotated so this module's exports never depend on the generated API types,
// which include this module.
export const commands: Record<string, AgentCommand> = {
  whoami: command({
    description: "Check the connection: who you act as, your access level and your teams.",
    kind: "read",
    mcp: true,
    input: z.strictObject({}),
    run: async (ctx, agent) => {
      const actor = await ctx.runQuery(internal.agentAuth.connectionActor, {
        connectionId: agent.connectionId,
      });
      if (!actor) throw fail(401, "This connection was revoked or expired.");
      return {
        name: actor.name,
        email: actor.email,
        access: agent.access,
        teams: await listTeams(ctx, agent),
      };
    },
  }),

  teams: command({
    description: "List the teams you belong to, with your role in each.",
    kind: "read",
    mcp: true,
    input: z.strictObject({}),
    run: async (ctx, agent) => ({ teams: await listTeams(ctx, agent) }),
  }),

  folders: command({
    description:
      "List folders. Without parent, lists a team's top-level folders. With parent, lists that folder's subfolders. Use videos to list what a folder contains.",
    kind: "read",
    mcp: true,
    input: z.strictObject({
      team,
      parent: folderId.optional().describe("Folder id whose subfolders to list."),
    }),
    run: async (ctx, agent, input) => {
      if (input.parent) {
        const [context, crumbs, children] = await Promise.all([
          resolveContext(ctx, agent, { projectId: input.parent }),
          ctx.runQuery(internal.agentApi.projectsBreadcrumb, {
            ...as(agent),
            projectId: input.parent,
          }),
          ctx.runQuery(internal.agentApi.projectsListChildren, {
            ...as(agent),
            projectId: input.parent,
          }),
        ]);
        return {
          team: context.team.slug,
          parent: input.parent,
          path: crumbs.map((crumb) => crumb.name).join(" / "),
          folders: children.map((folder) => shapeFolder(context.team.slug, folder)),
        };
      }

      const selected = await resolveTeam(ctx, agent, input.team);
      const roots = await ctx.runQuery(internal.agentApi.projectsList, {
        ...as(agent),
        teamId: selected.id,
      });
      return {
        team: selected.slug,
        folders: roots.map((folder) => shapeFolder(selected.slug, folder)),
      };
    },
  }),

  videos: command({
    description:
      "List the videos in a folder, latest version of each. Continue with nextCursor until it is null.",
    kind: "read",
    mcp: true,
    input: z.strictObject({
      folder: folderId,
      sort: z.enum(["last-uploaded", "alphabetical"]).optional(),
      limit: z.int().min(1).max(100).optional().describe("Page size, default 50."),
      cursor: z.string().max(4096).optional().describe("nextCursor from the previous page."),
    }),
    run: async (ctx, agent, input) => {
      const [context, page] = await Promise.all([
        resolveContext(ctx, agent, { projectId: input.folder }),
        ctx.runQuery(internal.agentApi.videosList, {
          ...as(agent),
          projectId: input.folder,
          sort: input.sort,
          paginationOpts: { numItems: input.limit ?? 50, cursor: input.cursor ?? null },
        }),
      ]);
      return {
        team: context.team.slug,
        folder: { id: context.project._id, name: context.project.name },
        videos: page.page.map((video) => ({
          ...shapeVideo(context.team.slug, video),
          comments: video.commentCountIsCapped ? "200+" : video.commentCount,
        })),
        nextCursor: page.isDone ? null : page.continueCursor,
      };
    },
  }),

  search: command({
    description: "Search a team's folders and videos by title.",
    kind: "read",
    mcp: true,
    input: z.strictObject({
      query: z.string().min(1).max(200).describe("Words to match against titles."),
      team,
    }),
    run: async (ctx, agent, input) => {
      const selected = await resolveTeam(ctx, agent, input.team);
      const results = await ctx.runQuery(internal.agentApi.searchSearch, {
        ...as(agent),
        teamSlug: selected.slug,
        query: input.query,
      });
      return {
        team: selected.slug,
        results: results.map((result) =>
          result.kind === "video"
            ? {
                kind: result.kind,
                id: result.videoId,
                title: result.title,
                path: result.path,
                url: urls.video(selected.slug, result.projectId, result.videoId),
              }
            : {
                kind: result.kind,
                id: result.projectId,
                title: result.title,
                path: result.path,
                url: urls.folder(selected.slug, result.projectId),
              },
        ),
      };
    },
  }),

  video: command({
    description:
      "Get one video: status, review status, visibility, links and every version. Use comments for feedback.",
    kind: "read",
    mcp: true,
    input: z.strictObject({ video: videoId }),
    run: async (ctx, agent, input) => describeVideo(ctx, agent, input.video),
  }),

  comments: command({
    description:
      "Read the feedback on a video: timestamped comments with replies. Each version of a video has its own comments.",
    kind: "read",
    mcp: true,
    input: z.strictObject({
      video: videoId,
      unresolved: z.boolean().optional().describe("Only comments that are not resolved yet."),
    }),
    run: async (ctx, agent, input) => {
      const threads = await ctx.runQuery(internal.agentApi.commentsGetThreaded, {
        ...as(agent),
        videoId: input.video,
      });
      return {
        video: input.video,
        comments: threads
          .filter((thread) => !input.unresolved || !thread.resolved)
          .map((thread) => ({
            id: thread._id,
            author: thread.userName,
            text: thread.text,
            at: thread.timestampSeconds,
            timecode: timecode(thread.timestampSeconds),
            resolved: thread.resolved,
            createdAt: iso(thread._creationTime),
            replies: thread.replies.map((reply) => ({
              id: reply._id,
              author: reply.userName,
              text: reply.text,
              createdAt: iso(reply._creationTime),
            })),
          })),
      };
    },
  }),

  comment: command({
    description: "Post a comment at a timestamp, or reply to one. It is posted under your name.",
    kind: "write",
    mcp: true,
    input: z.strictObject({
      video: videoId,
      text: z.string().trim().min(1).max(5000),
      at: z
        .union([z.number().min(0), z.string().max(12)])
        .optional()
        .describe("Seconds or a timecode like 1:23. Defaults to 0. Ignored for replies."),
      replyTo: id("comments", "Comment id to reply to.").optional(),
    }),
    run: async (ctx, agent, input) => {
      const thread = input.replyTo
        ? await threadRoot(ctx, agent, input.video, input.replyTo)
        : null;
      const commentId = await ctx.runMutation(internal.agentApi.commentsCreate, {
        ...as(agent),
        videoId: input.video,
        text: input.text,
        // A reply sits at its thread's timestamp, whatever `at` says.
        timestampSeconds: thread ? thread.timestampSeconds : parseTimestamp(input.at ?? 0),
        parentId: thread?._id,
      });
      return { id: commentId, video: input.video };
    },
  }),

  resolve: command({
    description: "Mark a comment resolved, or reopen it with resolved: false.",
    kind: "write",
    mcp: true,
    input: z.strictObject({
      comment: id("comments", "Comment id, from comments."),
      resolved: z.boolean().optional().describe("Defaults to true."),
    }),
    run: async (ctx, agent, input) => {
      const resolved = input.resolved ?? true;
      await ctx.runMutation(internal.agentApi.commentsSetResolved, {
        ...as(agent),
        commentId: input.comment,
        resolved,
      });
      return { id: input.comment, resolved };
    },
  }),

  update: command({
    description:
      "Change a video's title, description, review status (review, rework, done) or visibility (public, private). Status applies to this version; visibility applies to every version.",
    kind: "write",
    mcp: true,
    input: z.strictObject({
      video: videoId,
      title: z.string().trim().min(1).max(300).optional(),
      description: z.string().max(5000).optional(),
      status: z.enum(["review", "rework", "done"]).optional(),
      visibility: z.enum(["public", "private"]).optional(),
    }),
    run: async (ctx, agent, input) => {
      const { video, title, description, status, visibility } = input;
      if ([title, description, status, visibility].every((value) => value === undefined)) {
        throw fail(400, "Pass at least one of title, description, status or visibility.");
      }
      if (title !== undefined || description !== undefined) {
        await ctx.runMutation(internal.agentApi.videosUpdate, {
          ...as(agent),
          videoId: video,
          title,
          description,
        });
      }
      if (status) {
        await ctx.runMutation(internal.agentApi.videosUpdateWorkflowStatus, {
          ...as(agent),
          videoId: video,
          workflowStatus: status,
        });
      }
      if (visibility) {
        await ctx.runMutation(internal.agentApi.videosSetVisibility, {
          ...as(agent),
          videoId: video,
          visibility,
        });
      }
      return describeVideo(ctx, agent, video);
    },
  }),

  move: command({
    description: "Move videos, with all their versions, into another folder in the same team.",
    kind: "write",
    mcp: true,
    input: z.strictObject({
      videos: z.array(videoId).min(1).max(100),
      folder: folderId.describe("Destination folder id."),
    }),
    run: async (ctx, agent, input) => {
      await ctx.runMutation(internal.agentApi.videosMoveMany, {
        ...as(agent),
        videoIds: input.videos,
        projectId: input.folder,
      });
      return { moved: input.videos, folder: input.folder };
    },
  }),

  shares: command({
    description: "List a video's share links.",
    kind: "read",
    mcp: true,
    input: z.strictObject({ video: videoId }),
    run: async (ctx, agent, input) => {
      const links = await ctx.runQuery(internal.agentApi.shareLinksList, {
        ...as(agent),
        videoId: input.video,
      });
      return {
        video: input.video,
        links: links.map((link) => ({
          id: link._id,
          url: urls.share(link.token),
          allowDownload: link.allowDownload,
          hasPassword: link.hasPassword,
          expiresAt: iso(link.expiresAt),
          expired: link.isExpired,
          views: link.viewCount,
          createdBy: link.createdByName,
        })),
      };
    },
  }),

  share: command({
    description:
      "Create a share link for a video. Anyone with the link can watch, so treat it as you would the video. Public videos already have a watch link in video.",
    kind: "write",
    mcp: true,
    input: z.strictObject({
      video: videoId,
      expiresInDays: z.int().min(1).max(3650).optional().describe("Omit for no expiry."),
      password: z.string().min(1).max(256).optional(),
      allowDownload: z.boolean().optional().describe("Let viewers download the original."),
    }),
    run: async (ctx, agent, input) => {
      const { token } = await ctx.runMutation(internal.agentApi.shareLinksCreate, {
        ...as(agent),
        videoId: input.video,
        expiresInDays: input.expiresInDays,
        password: input.password,
        allowDownload: input.allowDownload,
      });
      return { url: urls.share(token), video: input.video };
    },
  }),

  download: command({
    description:
      "Get a link to a video's original file. Fetch it promptly: the link works for ten minutes for anyone who has it. Call again for a fresh one.",
    kind: "read",
    mcp: true,
    input: z.strictObject({ video: videoId }),
    run: async (ctx, agent, input) => {
      const file = await ctx.runAction(internal.agentActions.getDownloadUrl, {
        ...as(agent),
        videoId: input.video,
      });
      return { video: input.video, filename: file.filename, url: file.url, expiresIn: 600 };
    },
  }),

  mkdir: command({
    description: "Create a folder, at the top level of a team or inside parent.",
    kind: "write",
    mcp: true,
    input: z.strictObject({
      name: z.string().trim().min(1).max(200),
      team,
      parent: folderId.optional().describe("Parent folder id. Omit for a top-level folder."),
      description: z.string().max(2000).optional(),
    }),
    run: async (ctx, agent, input) => {
      const owner = input.parent
        ? (await resolveContext(ctx, agent, { projectId: input.parent })).team
        : await resolveTeam(ctx, agent, input.team);
      const teamId = "id" in owner ? owner.id : owner._id;
      const created = await ctx.runMutation(internal.agentApi.projectsCreate, {
        ...as(agent),
        teamId,
        name: input.name,
        description: input.description,
        parentId: input.parent,
      });
      return { id: created, name: input.name, url: urls.folder(owner.slug, created) };
    },
  }),

  "update-folder": command({
    description:
      'Rename a folder, change its description, or move it under another folder. Use parent: "root" to move it to the top level.',
    kind: "write",
    mcp: true,
    input: z.strictObject({
      folder: folderId,
      name: z.string().trim().min(1).max(200).optional(),
      description: z.string().max(2000).optional(),
      parent: z
        .string()
        .min(1)
        .max(500)
        .optional()
        .describe('New parent folder id or dashboard URL, or "root" for the top level.'),
    }),
    run: async (ctx, agent, input) => {
      const { folder, name, description, parent } = input;
      if ([name, description, parent].every((value) => value === undefined)) {
        throw fail(400, "Pass at least one of name, description or parent.");
      }
      // The move goes first: it is the step that can be refused (a cycle, another
      // team, too deep), and then nothing has been renamed yet.
      if (parent !== undefined) {
        await ctx.runMutation(internal.agentApi.projectsMove, {
          ...as(agent),
          projectId: folder,
          newParentId:
            parent === "root"
              ? undefined
              : (idFromDashboardUrl(parent, "projects") as Id<"projects">),
        });
      }
      if (name !== undefined || description !== undefined) {
        await ctx.runMutation(internal.agentApi.projectsUpdate, {
          ...as(agent),
          projectId: folder,
          name,
          description,
        });
      }
      const context = await resolveContext(ctx, agent, { projectId: folder });
      return {
        id: folder,
        name: context.project.name,
        url: urls.folder(context.team.slug, folder),
      };
    },
  }),

  "delete-comment": command({
    description:
      "Permanently delete a comment and its replies. You can delete your own; deleting someone else's needs the admin role.",
    kind: "destructive",
    mcp: true,
    input: z.strictObject({ comment: id("comments", "Comment id, from comments."), confirm }),
    run: async (ctx, agent, input) => {
      await ctx.runMutation(internal.agentApi.commentsRemove, {
        ...as(agent),
        commentId: input.comment,
      });
      return { deleted: input.comment };
    },
  }),

  unshare: command({
    description: "Permanently revoke a share link. Anyone holding it loses access.",
    kind: "destructive",
    mcp: true,
    input: z.strictObject({ link: id("shareLinks", "Share link id, from shares."), confirm }),
    run: async (ctx, agent, input) => {
      await ctx.runMutation(internal.agentApi.shareLinksRemove, {
        ...as(agent),
        linkId: input.link,
      });
      return { deleted: input.link };
    },
  }),

  delete: command({
    description:
      "Permanently delete videos with every version, their comments and share links. With versionOnly, delete just the one version you name. Needs the admin role. Cannot be undone.",
    kind: "destructive",
    mcp: true,
    input: z.strictObject({
      videos: z.array(videoId).min(1).max(100),
      versionOnly: z
        .boolean()
        .optional()
        .describe("Delete only the given version and keep the rest of the video. One id."),
      confirm,
    }),
    run: async (ctx, agent, input) => {
      if (input.versionOnly) {
        if (input.videos.length !== 1) throw fail(400, "versionOnly takes exactly one video id.");
        const { replacementVideoId } = await ctx.runMutation(internal.agentApi.videosRemove, {
          ...as(agent),
          videoId: input.videos[0],
        });
        // The neighbouring version that takes this one's place, if any is left.
        return { deleted: input.videos, replacement: replacementVideoId };
      }
      await ctx.runMutation(internal.agentApi.videosRemoveStacks, {
        ...as(agent),
        videoIds: input.videos,
      });
      return { deleted: input.videos };
    },
  }),

  rmdir: command({
    description:
      "Permanently delete a folder with every subfolder and video inside it. Needs the admin role. Cannot be undone. List the folder first and tell the user what will be lost.",
    kind: "destructive",
    mcp: true,
    input: z.strictObject({ folder: folderId, confirm }),
    run: async (ctx, agent, input) => {
      await ctx.runMutation(internal.agentApi.projectsRemove, {
        ...as(agent),
        projectId: input.folder,
      });
      return { deleted: input.folder };
    },
  }),

  // --- Uploads: the protocol the CLI drives. Not MCP tools. -----------------

  "upload-start": command({
    description:
      "Begin an upload. Creates the video (or a new version) and returns the strategy the server chose.",
    kind: "write",
    mcp: false,
    input: z.strictObject({
      folder: z
        .string()
        .min(1)
        .max(2000)
        .optional()
        .describe("Upload a new video into this folder: its id, dashboard URL or path."),
      team,
      newVersionOf: videoId.optional().describe("Upload a new version of this video."),
      resume: videoId.optional().describe("Continue an upload this video already started."),
      title: z.string().trim().min(1).max(300).optional(),
      description: z.string().max(5000).optional(),
      filename: z.string().min(1).max(500),
      fileSize: z.int().min(1),
      contentType: z.enum(UPLOAD_CONTENT_TYPES, {
        error: "Unsupported video format. Allowed: mp4, m4v, mov, webm, mkv.",
      }),
    }),
    run: async (ctx, agent, input) => {
      const { folder, newVersionOf, resume, filename, fileSize, contentType } = input;
      if ([folder, newVersionOf, resume].filter(Boolean).length !== 1) {
        throw fail(400, "Pass exactly one of folder, newVersionOf or resume.");
      }

      // Resuming restarts the upload on that record, so it has to be one that
      // never finished. A finished video gets a new version instead.
      if (resume) {
        const pending = await requirePendingUpload(ctx, agent, resume, ["uploading", "failed"]);
        // A failed record can still hold a complete file (processing failed,
        // not the upload). Restarting would drop that file and its encode, so
        // it gets a processing retry or a new version instead.
        const hasStoredFile = Boolean(pending.s3Key) && !pending.s3MultipartUploadId;
        if (pending.status === "failed" && (hasStoredFile || pending.muxAssetId)) {
          throw fail(
            409,
            "This upload's file is already stored. Use retry to process it again, or version to upload a different file.",
          );
        }
      }

      const destination = folder ? await resolveFolder(ctx, agent, folder, input.team) : undefined;
      const video =
        resume ??
        (newVersionOf
          ? (
              await ctx.runMutation(internal.agentApi.videosCreateVersion, {
                ...as(agent),
                sourceVideoId: newVersionOf,
                fileSize,
                contentType,
              })
            ).videoId
          : await ctx.runMutation(internal.agentApi.videosCreate, {
              ...as(agent),
              // Checked above: without resume or newVersionOf there is a folder.
              projectId: destination!,
              title: input.title ?? filename.replace(/\.[^.]+$/, ""),
              description: input.description,
              fileSize,
              contentType,
            }));

      try {
        const upload = await ctx.runAction(internal.agentActions.initiateVideoUpload, {
          ...as(agent),
          videoId: video,
          filename,
          fileSize,
          contentType,
        });
        return { video, folder: destination, upload: uploadPlan(upload) };
      } catch (error) {
        // Do not leave a record waiting for a file that will never arrive.
        if (!resume) {
          await ctx
            .runAction(internal.agentActions.abortVideoUpload, { ...as(agent), videoId: video })
            .catch(() => null);
        }
        throw error;
      }
    },
  }),

  "upload-parts": command({
    description: "Sign a batch of multipart part URLs.",
    kind: "write",
    mcp: false,
    input: z.strictObject({
      video: videoId,
      partNumbers: z.array(z.int().min(1)).min(1).max(20),
    }),
    run: async (ctx, agent, input) => {
      await requirePendingUpload(ctx, agent, input.video, ["uploading"]);
      return await ctx.runAction(internal.agentActions.signUploadParts, {
        ...as(agent),
        videoId: input.video,
        partNumbers: input.partNumbers,
      });
    },
  }),

  "upload-complete": command({
    description: "Finish an upload and start processing. Pass parts for a multipart upload.",
    kind: "write",
    mcp: false,
    input: z.strictObject({
      video: videoId,
      parts: z
        .array(z.strictObject({ partNumber: z.int().min(1), etag: z.string().min(1).max(200) }))
        .max(10_000)
        .optional(),
    }),
    run: async (ctx, agent, input) => {
      const details = await ctx.runQuery(internal.agentApi.videosGet, {
        ...as(agent),
        videoId: input.video,
      });

      // Two steps, and either can be the one that failed last time. Assembly
      // runs only while the multipart session is still open, so repeating this
      // command after it succeeded goes straight to processing, which does
      // nothing for a video that already started.
      // A failed upload can have been rolled back, which removes its file.
      // Then there is nothing to process until it is uploaded again.
      if (!details.s3Key && (details.status === "uploading" || details.status === "failed")) {
        throw fail(
          409,
          "This upload's file is no longer stored. Upload it again with upload --resume.",
        );
      }
      if (details.s3MultipartUploadId) {
        if (!input.parts) {
          throw fail(
            409,
            "This upload is not assembled yet. Continue it with upload --resume, which finishes the parts first.",
          );
        }
        await ctx.runAction(internal.agentActions.completeMultipartUpload, {
          ...as(agent),
          videoId: input.video,
          parts: input.parts,
        });
      }
      await ctx.runAction(internal.agentActions.markUploadComplete, {
        ...as(agent),
        videoId: input.video,
      });
      return describeVideo(ctx, agent, input.video);
    },
  }),

  "upload-abort": command({
    description: "Cancel an upload and clean up what was stored.",
    kind: "write",
    mcp: false,
    input: z.strictObject({ video: videoId }),
    run: async (ctx, agent, input) => {
      // Aborting deletes the stored file. Only an upload still in flight may be aborted.
      await requirePendingUpload(ctx, agent, input.video, ["uploading"]);
      await ctx.runAction(internal.agentActions.abortVideoUpload, {
        ...as(agent),
        videoId: input.video,
      });
      return { aborted: input.video };
    },
  }),
};

// --- Shapes -----------------------------------------------------------------

function shapeFolder(
  teamSlug: string,
  folder: {
    _id: Id<"projects">;
    name: string;
    description?: string;
    videoCount: number;
    videoCountIsCapped: boolean;
    subfolderCount: number;
    subfolderCountIsCapped: boolean;
    lastUploadedAt?: number;
  },
) {
  return {
    id: folder._id,
    name: folder.name,
    description: folder.description ?? null,
    videos: folder.videoCountIsCapped ? "100+" : folder.videoCount,
    subfolders: folder.subfolderCountIsCapped ? "100+" : folder.subfolderCount,
    lastUploadedAt: iso(folder.lastUploadedAt),
    url: urls.folder(teamSlug, folder._id),
  };
}

// Never the storage key, Mux ids or upload internals: only what a reviewer sees.
function shapeVideo(
  teamSlug: string,
  video: {
    _id: Id<"videos">;
    _creationTime: number;
    projectId: Id<"projects">;
    title: string;
    description?: string;
    status: string;
    workflowStatus: string;
    visibility: "public" | "private";
    publicId: string;
    versionNumber: number;
    uploaderName: string;
    duration?: number;
    fileSize?: number;
    contentType?: string;
    uploadError?: string;
  },
) {
  return {
    id: video._id,
    title: video.title,
    description: video.description ?? null,
    status: video.status,
    reviewStatus: video.workflowStatus,
    visibility: video.visibility,
    version: video.versionNumber,
    durationSeconds: video.duration ?? null,
    sizeBytes: video.fileSize ?? null,
    contentType: video.contentType ?? null,
    uploadedBy: video.uploaderName,
    createdAt: iso(video._creationTime),
    ...(video.uploadError ? { uploadError: video.uploadError } : {}),
    url: urls.video(teamSlug, video.projectId, video._id),
    // Only public videos can be watched without a share link.
    watchUrl: video.visibility === "public" ? urls.watch(video.publicId) : null,
  };
}

async function describeVideo(ctx: ActionCtx, agent: Agent, video: Id<"videos">) {
  const [context, details, versions] = await Promise.all([
    resolveContext(ctx, agent, { videoId: video }),
    ctx.runQuery(internal.agentApi.videosGet, { ...as(agent), videoId: video }),
    ctx.runQuery(internal.agentApi.videosListVersions, { ...as(agent), videoId: video }),
  ]);
  const teamSlug = context.team.slug;
  return {
    ...shapeVideo(teamSlug, details),
    isLatestVersion: details.isLatestVersion,
    yourRole: details.role,
    team: teamSlug,
    folder: { id: context.project._id, name: context.project.name },
    versions: versions.map((version) => ({
      id: version._id,
      version: version.versionNumber,
      status: version.status,
      latest: version.isLatestVersion,
      createdAt: iso(version.createdAt),
      url: urls.video(teamSlug, version.projectId, version._id),
    })),
  };
}

// --- Dispatch ---------------------------------------------------------------

const READ_ONLY_MESSAGE =
  "This connection is read-only. Reconnect and choose full access to make changes.";
const PREVIEW_MESSAGE = "Destructive commands are turned off on preview deployments.";
const GENERIC_MESSAGE = "lawn could not complete this request.";
const NOT_CONFIGURED_MESSAGE = "Agent access is not set up on this deployment yet.";

function inputMessage(error: z.ZodError) {
  const issue = error.issues[0];
  const path = issue?.path.join(".");
  const message = issue?.message ?? "check the command's inputs";
  return `Invalid arguments${path ? ` (${path})` : ""}: ${message.replace(/\.$/, "")}.`;
}

/**
 * Turns anything a command threw into a message that is safe to hand to an
 * agent. Application errors pass through; everything else stays generic so
 * storage and infrastructure details never leave the server.
 */
function failure(error: unknown): { status: number; message: string } {
  if (error instanceof CommandFailure) return { status: error.status, message: error.message };
  if (error instanceof ConvexError && typeof error.data === "string") {
    return { status: 400, message: error.data };
  }
  if (error instanceof Error) {
    if (error.message.includes("ArgumentValidationError")) {
      return { status: 400, message: "One of the ids you passed is not valid." };
    }
    // Errors from a nested function arrive as "Uncaught <Name>: <message>".
    const nested = error.message.match(/Uncaught (ConvexError|Error): (.+)/);
    if (nested) return { status: 400, message: nested[2].slice(0, 300) };
  }
  return { status: 500, message: GENERIC_MESSAGE };
}

// A Map, so a name like "constructor" can never resolve to something inherited.
const commandTable = new Map(Object.entries(commands));

export async function runAgentCommand(
  ctx: ActionCtx,
  agent: Agent,
  name: string,
  rawInput: unknown,
): Promise<CommandResult> {
  const definition = commandTable.get(name);
  if (!definition) {
    return { ok: false, status: 404, message: "Unknown command. Run lawn help." };
  }

  if (definition.kind !== "read" && agent.access !== "full") {
    return { ok: false, status: 403, message: READ_ONLY_MESSAGE };
  }
  if (definition.kind === "destructive" && !destructiveAgentCommandsAllowed()) {
    return { ok: false, status: 403, message: PREVIEW_MESSAGE };
  }

  // Results link back into the web app. Check that it is configured before
  // anything is written, so a command never changes data and then fails.
  if (!configuredSiteOrigin()) {
    return { ok: false, status: 503, message: NOT_CONFIGURED_MESSAGE };
  }

  try {
    return { ok: true, value: await definition.execute(ctx, agent, rawInput) };
  } catch (error) {
    const { status, message } = failure(error);
    if (status === 500) console.error(`Agent command ${name} failed`, error);
    return { ok: false, status, message };
  }
}
