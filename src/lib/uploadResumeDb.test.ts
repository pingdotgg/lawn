import test from "node:test";
import assert from "node:assert/strict";
import type { Id } from "@convex/_generated/dataModel";
import {
  uploadCreationIntentsMatch,
  type MultipartUploadResumeSession,
  type UploadCreationIntent,
} from "@/lib/uploadResumeDb";

function session(overrides: Partial<MultipartUploadResumeSession>): MultipartUploadResumeSession {
  return {
    videoId: "video_1" as Id<"videos">,
    creationIntent: { kind: "standalone", projectId: "project_1" as Id<"projects"> },
    fileFingerprint: "fingerprint",
    uploadId: "upload",
    updatedAt: Date.now(),
    ...overrides,
  };
}

test("standalone and version upload intents cannot cross-resume", () => {
  const projectId = "project_1" as Id<"projects">;
  const sourceVideoId = "video_source" as Id<"videos">;
  const versionStackId = "video_stack" as Id<"videos">;
  const standalone = session({
    creationIntent: { kind: "standalone", projectId },
  });
  const version = session({
    creationIntent: { kind: "version", sourceVideoId, versionStackId },
  });

  assert.equal(uploadCreationIntentsMatch(standalone, { kind: "standalone", projectId }), true);
  assert.equal(
    uploadCreationIntentsMatch(standalone, {
      kind: "standalone",
      projectId: "project_2" as Id<"projects">,
    }),
    false,
  );
  assert.equal(
    uploadCreationIntentsMatch(standalone, {
      kind: "version",
      sourceVideoId,
      versionStackId,
    }),
    false,
  );
  assert.equal(uploadCreationIntentsMatch(version, { kind: "standalone", projectId }), false);
  assert.equal(
    uploadCreationIntentsMatch(version, {
      kind: "version",
      sourceVideoId,
      versionStackId,
    }),
    true,
  );
  assert.equal(
    uploadCreationIntentsMatch(version, {
      kind: "version",
      sourceVideoId: "video_other" as Id<"videos">,
      versionStackId,
    }),
    true,
  );
  assert.equal(
    uploadCreationIntentsMatch(version, {
      kind: "version",
      sourceVideoId,
      versionStackId: "video_other_stack" as Id<"videos">,
    }),
    false,
  );
});

test("records without a usable intent never match and never throw", () => {
  const projectId = "project_1" as Id<"projects">;
  const id = "video_stack" as Id<"videos">;
  const incomplete = { kind: "version", sourceVideoId: id } as UploadCreationIntent;
  for (const creationIntent of [undefined, incomplete]) {
    const stored = session({ creationIntent });
    for (const intent of [
      { kind: "standalone", projectId },
      { kind: "version", sourceVideoId: id, versionStackId: id },
    ] satisfies UploadCreationIntent[]) {
      assert.equal(uploadCreationIntentsMatch(stored, intent), false);
    }
  }
});
