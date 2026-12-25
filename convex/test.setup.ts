/// <reference types="vite/client" />

// Two dots in the name keep Convex from deploying this file.
import { convexTest } from "convex-test";
import type { WithoutSystemFields } from "convex/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import schema from "./schema";
import { createVersionRecord } from "./videos";

const modules = import.meta.glob("./**/*.ts");

export const OWNER = { subject: "owner", email: "owner@example.com", name: "Owner" };

export const createTest = () => convexTest(schema, modules);

type Test = Pick<ReturnType<typeof createTest>, "run">;
type VideoFields = Partial<WithoutSystemFields<Doc<"videos">>>;

/** A team with one member and one folder. */
export async function seedTeam(ctx: MutationCtx, role: Doc<"teamMembers">["role"] = "admin") {
  const teamId = await ctx.db.insert("teams", {
    name: "Garden",
    slug: "garden",
    ownerClerkId: OWNER.subject,
    plan: "basic",
  });
  await ctx.db.insert("teamMembers", {
    teamId,
    userClerkId: OWNER.subject,
    userEmail: OWNER.email,
    userName: OWNER.name,
    role,
  });
  const projectId = await ctx.db.insert("projects", { teamId, name: "Campaign" });
  return { teamId, projectId };
}

export function insertVideo(ctx: MutationCtx, projectId: Id<"projects">, fields: VideoFields = {}) {
  return ctx.db.insert("videos", {
    projectId,
    uploadedByClerkId: OWNER.subject,
    uploaderName: OWNER.name,
    title: "Cut",
    visibility: "public",
    publicId: "v1",
    status: "ready",
    workflowStatus: "review",
    ...fields,
  });
}

export function seedVideo(t: Test, fields?: VideoFields) {
  return t.run(async (ctx) => {
    const team = await seedTeam(ctx);
    return { ...team, videoId: await insertVideo(ctx, team.projectId, fields) };
  });
}

export function addVersion(
  t: Test,
  sourceVideoId: Id<"videos">,
  publicId: string,
  fileSize?: number,
) {
  return t.run((ctx) =>
    createVersionRecord(ctx, {
      sourceVideoId,
      uploadedByClerkId: OWNER.subject,
      uploaderName: OWNER.name,
      publicId,
      fileSize,
    }),
  );
}
