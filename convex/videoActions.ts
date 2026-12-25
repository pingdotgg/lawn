"use node";

import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { ConvexError, v } from "convex/values";
import { ActionCtx, internalAction } from "./_generated/server";
import { action, type ActorActionCtx } from "./functions";
import { api, internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import {
  buildMuxPlaybackUrl,
  buildMuxThumbnailUrl,
  createMuxAssetFromInputUrl,
  createPublicPlaybackId,
  deleteMuxAsset,
  getMuxAsset,
} from "./mux";
import { BUCKET_NAME, getS3Client } from "./s3";
import {
  abortMultipartUploadSession,
  completeMultipartUploadSession,
  createMultipartUploadSession,
  getMultipartPlan,
  isMissingUploadError,
  listMultipartUploadsInitiatedBefore,
  listMultipartUploadedParts,
  signMultipartUploadParts,
  type UploadedPartInfo,
} from "./s3Multipart";
import {
  ALREADY_UPLOADED_ERROR,
  MAX_SIGN_PARTS_BATCH,
  ORPHANED_MULTIPART_SWEEP_BATCH_SIZE,
  ORPHANED_MULTIPART_UPLOAD_THRESHOLD_MS,
  PRESIGN_SINGLE_PUT_EXPIRES_SEC,
  SINGLE_PUT_MAX_BYTES,
  STALE_UPLOAD_SWEEP_BATCH_SIZE,
  STALE_UPLOAD_THRESHOLD_MS,
  UNPROCESSED_FILE_ERROR,
  assertVideoFileSizeAllowed,
  usesMultipartUpload,
} from "./uploadLimits";
const ALLOWED_UPLOAD_CONTENT_TYPES = new Set([
  "video/mp4",
  "video/x-m4v",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
]);
const MUX_STATUS_SWEEP_BATCH_SIZE = 10;
const MEDIA_DELETION_CONCURRENCY = 5;
const MUX_STATUS_SWEEP_LOCK = "mux-status-sweep";
const MUX_STATUS_SWEEP_LOCK_TTL_MS = 5 * 60 * 1000;

function getExtensionFromKey(key: string, fallback = "mp4") {
  let source = key;
  if (key.startsWith("http://") || key.startsWith("https://")) {
    try {
      source = new URL(key).pathname;
    } catch {
      source = key;
    }
  }

  const ext = source.split(".").pop();
  if (!ext) return fallback;
  if (ext.length > 8 || /[^a-zA-Z0-9]/.test(ext)) return fallback;
  return ext.toLowerCase();
}

function sanitizeFilename(input: string) {
  const trimmed = input.trim();
  const base = trimmed.length > 0 ? trimmed : "video";
  const sanitized = base
    .replace(/["']/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/_+/g, "_");
  return sanitized.slice(0, 120);
}

function buildDownloadFilename(title: string | undefined, key: string) {
  const ext = getExtensionFromKey(key);
  const safeTitle = sanitizeFilename(title ?? "video");
  return safeTitle.endsWith(`.${ext}`) ? safeTitle : `${safeTitle}.${ext}`;
}

async function buildDownloadResult(
  key: string,
  options: {
    title?: string;
    contentType?: string;
  },
): Promise<{ url: string; filename: string }> {
  const filename = buildDownloadFilename(options.title, key);

  return {
    url: await buildSignedBucketObjectUrl(key, {
      expiresIn: 600,
      filename,
      contentType: options.contentType ?? "video/mp4",
    }),
    filename,
  };
}

function getDownloadUnavailableMessage(status: string) {
  switch (status) {
    case "uploading":
      return "This video is still uploading and isn't ready to download yet.";
    case "processing":
      return "This video is still processing and isn't ready to download yet.";
    case "failed":
      return "This video couldn't be processed, so it isn't available to download.";
    default:
      return "This video isn't ready to download yet.";
  }
}

async function buildSignedBucketObjectUrl(
  key: string,
  options?: {
    expiresIn?: number;
    filename?: string;
    contentType?: string;
  },
): Promise<string> {
  const s3 = getS3Client();
  const filename = options?.filename;
  const command = new GetObjectCommand({
    Bucket: BUCKET_NAME,
    Key: key,
    ResponseContentDisposition: filename ? `attachment; filename="${filename}"` : undefined,
    ResponseContentType: options?.contentType,
  });
  return await getSignedUrl(s3, command, { expiresIn: options?.expiresIn ?? 600 });
}

function getValueString(value: unknown, field: string): string | null {
  const raw = (value as Record<string, unknown>)[field];
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

function normalizeContentType(contentType: string | null | undefined): string {
  if (!contentType) return "";
  return contentType.split(";")[0].trim().toLowerCase();
}

function assertUploadContentTypeAllowed(contentType: string) {
  if (!ALLOWED_UPLOAD_CONTENT_TYPES.has(contentType)) {
    throw new ConvexError("Unsupported video format. Allowed: mp4, m4v, mov, webm, mkv.");
  }
}

function validateUploadRequestOrThrow(args: { fileSize: number; contentType: string }) {
  if (!Number.isFinite(args.fileSize) || args.fileSize <= 0) {
    throw new Error("Video file size must be greater than zero.");
  }

  assertVideoFileSizeAllowed(args.fileSize);

  const normalizedContentType = normalizeContentType(args.contentType);
  assertUploadContentTypeAllowed(normalizedContentType);

  return normalizedContentType;
}

function validateSinglePutSizeOrThrow(fileSize: number) {
  if (fileSize > SINGLE_PUT_MAX_BYTES) {
    throw new Error("Video file requires multipart upload.");
  }
}

function buildVideoObjectKey(videoId: Id<"videos">, filename: string) {
  const ext = getExtensionFromKey(filename);
  return `videos/${videoId}/${Date.now()}-${crypto.randomUUID()}.${ext}`;
}

function normalizePartEtag(etag: string) {
  const trimmed = etag.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed;
  }
  return `"${trimmed.replaceAll('"', "")}"`;
}

function validatePartNumbersOrThrow(
  partNumbers: number[],
  partCount: number,
  options?: { maxBatchSize?: number },
) {
  if (partNumbers.length === 0) {
    throw new Error("At least one part number is required.");
  }
  const maxBatchSize = options?.maxBatchSize;
  if (maxBatchSize !== undefined && partNumbers.length > maxBatchSize) {
    throw new Error(`Cannot sign more than ${maxBatchSize} parts at once.`);
  }

  const seen = new Set<number>();
  for (const partNumber of partNumbers) {
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > partCount) {
      throw new Error("Invalid multipart part number.");
    }
    if (seen.has(partNumber)) {
      throw new Error("Duplicate multipart part number.");
    }
    seen.add(partNumber);
  }
}

function canResumeMultipartUpload(
  video: {
    status: string;
    s3Key?: string;
    s3MultipartUploadId?: string;
    s3MultipartPartSizeBytes?: number;
    s3MultipartPartCount?: number;
    fileSize?: number;
  },
  fileSize: number,
) {
  return (
    video.status === "uploading" &&
    typeof video.s3Key === "string" &&
    video.s3Key.length > 0 &&
    typeof video.s3MultipartUploadId === "string" &&
    video.s3MultipartUploadId.length > 0 &&
    typeof video.s3MultipartPartSizeBytes === "number" &&
    video.s3MultipartPartSizeBytes > 0 &&
    typeof video.s3MultipartPartCount === "number" &&
    video.s3MultipartPartCount > 0 &&
    video.fileSize === fileSize
  );
}

// Actions authorize through queries. A browser session's identity follows the
// nested call on its own. An agent's does not, so the verified connection id is
// passed explicitly and the agent twin re-resolves the actor from it.
async function getVideoAsActor(ctx: ActorActionCtx, videoId: Id<"videos">) {
  const agent = ctx.actor?.agent;
  const video = agent
    ? await ctx.runQuery(internal.agentApi.videosGet, {
        agentConnectionId: agent.connectionId,
        videoId,
      })
    : await ctx.runQuery(api.videos.get, { videoId });
  return video as (Doc<"videos"> & { role?: string }) | null;
}

async function getPlayableVideoAsActor(ctx: ActorActionCtx, videoId: Id<"videos">) {
  const agent = ctx.actor?.agent;
  const video = agent
    ? await ctx.runQuery(internal.agentApi.videosGetVideoForPlayback, {
        agentConnectionId: agent.connectionId,
        videoId,
      })
    : await ctx.runQuery(api.videos.getVideoForPlayback, { videoId });
  return video as Doc<"videos"> | null;
}

async function requireVideoMemberAccess(
  ctx: ActorActionCtx,
  videoId: Id<"videos">,
): Promise<Doc<"videos">> {
  const video = await getVideoAsActor(ctx, videoId);
  if (!video || video.role === "viewer") {
    throw new Error("Requires member role or higher");
  }
  return video;
}

function isMissingObjectError(error: unknown) {
  if (!(error instanceof Error)) return false;
  const { $metadata } = error as { $metadata?: { httpStatusCode?: number } };
  return (
    error.name === "NotFound" || error.name === "NoSuchKey" || $metadata?.httpStatusCode === 404
  );
}

/** Reads a stored file's size and type. Returns null when there is no such file. */
async function headStoredObject(key: string) {
  try {
    const head = await getS3Client().send(new HeadObjectCommand({ Bucket: BUCKET_NAME, Key: key }));
    if (head.ContentLength === undefined) throw new Error("Storage did not report the file size.");
    return { size: head.ContentLength, contentType: head.ContentType };
  } catch (error) {
    if (isMissingObjectError(error)) return null;
    throw error;
  }
}

// Storage shows a file at its key only once all of it arrived, so this never matches a partial
// upload. The size can still differ from what the client declared: `acceptStoredObject` handles it.
async function isCompletelyStored(video: { s3Key?: string }) {
  if (!video.s3Key) return false;
  const stored = await headStoredObject(video.s3Key);
  return stored !== null && stored.size > 0;
}

/**
 * Checks a stored file and records its real size and type. This is the only place that rejects a
 * file for good. Every other error leaves it stored. Returns false when the video moved on.
 */
async function acceptStoredObject(
  ctx: ActionCtx,
  file: { videoId: Id<"videos">; s3Key: string; contentType?: string },
  proof: { s3Key: string } | { attempt: number },
): Promise<boolean> {
  const stored = await headStoredObject(file.s3Key);
  const contentType = normalizeContentType(stored?.contentType ?? file.contentType);
  try {
    if (!stored || stored.size <= 0) {
      throw new ConvexError("Uploaded video file not found or empty.");
    }
    assertVideoFileSizeAllowed(stored.size);
    assertUploadContentTypeAllowed(contentType);
  } catch (error) {
    await ctx.runMutation(internal.videos.finalizeAbandonedUpload, {
      videoId: file.videoId,
      uploadError: getUserMessage(error) ?? "The uploaded file cannot be used.",
      ...proof,
    });
    throw error;
  }

  const accepted = await ctx.runMutation(internal.videos.reconcileUploadedObjectMetadata, {
    videoId: file.videoId,
    fileSize: stored.size,
    contentType,
    ...proof,
  });
  if (typeof accepted === "object") throw new ConvexError(accepted.error);
  return accepted;
}

/**
 * For an upload whose client is gone or reports a failure although storage has the whole file.
 * Keeps the file when it is usable, so processing can be retried.
 */
async function keepStoredUpload(
  ctx: ActionCtx,
  file: { videoId: Id<"videos">; s3Key: string; contentType?: string },
) {
  const proof = { s3Key: file.s3Key };
  try {
    await acceptStoredObject(ctx, file, proof);
  } catch (error) {
    // Rejected or over the limit: both are recorded on the video already.
    if (error instanceof ConvexError) return;
    throw error;
  }
  await ctx.runMutation(internal.videos.markAsFailed, {
    videoId: file.videoId,
    uploadError: UNPROCESSED_FILE_ERROR,
    ...proof,
  });
}

function getUserMessage(error: unknown) {
  return error instanceof ConvexError && typeof error.data === "string" ? error.data : undefined;
}

async function deleteUploadedObject(key: string) {
  const s3 = getS3Client();
  await s3.send(
    new DeleteObjectCommand({
      Bucket: BUCKET_NAME,
      Key: key,
    }),
  );
}

function buildPublicPlaybackSession(playbackId: string): { url: string; posterUrl: string } {
  return {
    url: buildMuxPlaybackUrl(playbackId),
    posterUrl: buildMuxThumbnailUrl(playbackId),
  };
}

async function ensurePublicPlaybackId(
  ctx: ActionCtx,
  params: {
    videoId?: Id<"videos">;
    muxAssetId?: string | null;
    muxPlaybackId: string;
  },
): Promise<string> {
  const { videoId, muxAssetId, muxPlaybackId } = params;
  if (!muxAssetId) return muxPlaybackId;

  const asset = await getMuxAsset(muxAssetId);
  const playbackIds = (asset.playback_ids ?? []) as Array<{
    id?: string;
    policy?: string;
  }>;

  let publicPlaybackId = playbackIds.find((entry) => entry.policy === "public" && entry.id)?.id;
  if (!publicPlaybackId) {
    const created = await createPublicPlaybackId(muxAssetId);
    publicPlaybackId = created.id;
  }

  const resolvedPlaybackId = publicPlaybackId ?? muxPlaybackId;
  if (videoId && resolvedPlaybackId !== muxPlaybackId) {
    await ctx.runMutation(internal.videos.setMuxPlaybackId, {
      videoId,
      muxPlaybackId: resolvedPlaybackId,
      thumbnailUrl: buildMuxThumbnailUrl(resolvedPlaybackId),
    });
  }

  return resolvedPlaybackId;
}

async function reconcileMuxAssetStatus(
  ctx: ActionCtx,
  params: {
    videoId: Id<"videos">;
    muxAssetId: string;
  },
) {
  const processingVideo = await ctx.runQuery(internal.videos.getMuxProcessingState, {
    videoId: params.videoId,
  });
  if (!processingVideo || processingVideo.muxAssetId !== params.muxAssetId) {
    return { status: "skipped" as const };
  }

  const asset = await getMuxAsset(params.muxAssetId);
  if (asset.status === "preparing") {
    return { status: "preparing" as const };
  }

  if (asset.status === "errored") {
    const uploadError =
      asset.errors?.messages?.find((message) => message.length > 0) ??
      "Mux failed to process this asset.";
    const updated = await ctx.runMutation(internal.videos.markMuxAssetAsFailed, {
      videoId: params.videoId,
      muxAssetId: params.muxAssetId,
      uploadError,
    });
    return {
      status: updated ? ("errored" as const) : ("skipped" as const),
    };
  }

  let playbackId = asset.playback_ids?.find((entry) => entry.policy === "public" && entry.id)?.id;
  if (!playbackId) {
    const created = await createPublicPlaybackId(params.muxAssetId);
    playbackId = created.id;
  }
  if (!playbackId) {
    throw new Error("Mux asset is ready but has no public playback ID.");
  }

  const updated = await ctx.runMutation(internal.videos.markAsReady, {
    videoId: params.videoId,
    muxAssetId: params.muxAssetId,
    muxPlaybackId: playbackId,
    duration: asset.duration,
    thumbnailUrl: buildMuxThumbnailUrl(playbackId),
  });
  return {
    status: updated ? ("ready" as const) : ("skipped" as const),
  };
}

const uploadedPartValidator = v.object({
  partNumber: v.number(),
  etag: v.string(),
});

const initiateVideoUploadReturns = v.union(
  v.object({
    strategy: v.literal("single"),
    url: v.string(),
    key: v.string(),
  }),
  v.object({
    strategy: v.literal("multipart"),
    key: v.string(),
    uploadId: v.string(),
    partSizeBytes: v.number(),
    partCount: v.number(),
    uploadedParts: v.array(uploadedPartValidator),
  }),
  v.object({
    strategy: v.literal("already_uploaded"),
    key: v.string(),
  }),
);

export const initiateVideoUpload = action({
  args: {
    videoId: v.id("videos"),
    filename: v.string(),
    fileSize: v.number(),
    contentType: v.string(),
  },
  returns: initiateVideoUploadReturns,
  handler: async (ctx, args) => {
    const video = await requireVideoMemberAccess(ctx, args.videoId);
    const normalizedContentType = validateUploadRequestOrThrow({
      fileSize: args.fileSize,
      contentType: args.contentType,
    });
    if (video.status === "processing" || video.status === "ready") {
      // The same file again, from a client that never heard that its upload succeeded.
      if (video.s3Key && video.fileSize === args.fileSize) {
        return { strategy: "already_uploaded" as const, key: video.s3Key };
      }
      throw new ConvexError(ALREADY_UPLOADED_ERROR);
    }
    await ctx.runQuery(internal.videos.assertVideoUploadAllowed, {
      videoId: args.videoId,
      fileSize: args.fileSize,
    });

    if (canResumeMultipartUpload(video, args.fileSize)) {
      const uploadedParts = await listMultipartUploadedParts({
        key: video.s3Key!,
        uploadId: video.s3MultipartUploadId!,
      }).catch((error: unknown) => {
        if (!isMissingUploadError(error)) throw error;
        return null;
      });
      if (uploadedParts) {
        await ctx.runMutation(internal.videos.touchUploadActivity, {
          videoId: args.videoId,
        });
        return {
          strategy: "multipart" as const,
          key: video.s3Key!,
          uploadId: video.s3MultipartUploadId!,
          partSizeBytes: video.s3MultipartPartSizeBytes!,
          partCount: video.s3MultipartPartCount!,
          uploadedParts,
        };
      }
    }

    const isStored = await isCompletelyStored(video);
    if (isStored && video.fileSize === args.fileSize) {
      if (video.s3MultipartUploadId) {
        await ctx.runMutation(internal.videos.clearMultipartUploadId, {
          videoId: args.videoId,
          s3Key: video.s3Key,
        });
      }
      return { strategy: "already_uploaded" as const, key: video.s3Key! };
    }
    if (isStored) throw new ConvexError(ALREADY_UPLOADED_ERROR);
    // An open multipart upload can still be completed after this check, so it proves nothing then.
    const missingS3Key = video.s3MultipartUploadId ? undefined : video.s3Key;

    if (usesMultipartUpload(args.fileSize)) {
      const key = buildVideoObjectKey(args.videoId, args.filename);
      const { uploadId } = await createMultipartUploadSession({
        key,
        contentType: normalizedContentType,
      });
      const { partSizeBytes, partCount } = getMultipartPlan(args.fileSize);

      await ctx.runMutation(internal.videos.setUploadInfo, {
        videoId: args.videoId,
        missingS3Key,
        s3Key: key,
        fileSize: args.fileSize,
        contentType: normalizedContentType,
        s3MultipartUploadId: uploadId,
        s3MultipartPartSizeBytes: partSizeBytes,
        s3MultipartPartCount: partCount,
      });

      return {
        strategy: "multipart" as const,
        key,
        uploadId,
        partSizeBytes,
        partCount,
        uploadedParts: [],
      };
    }

    validateSinglePutSizeOrThrow(args.fileSize);

    const s3 = getS3Client();
    const key = buildVideoObjectKey(args.videoId, args.filename);
    const command = new PutObjectCommand({
      Bucket: BUCKET_NAME,
      Key: key,
      ContentType: normalizedContentType,
    });
    const url = await getSignedUrl(s3, command, {
      expiresIn: PRESIGN_SINGLE_PUT_EXPIRES_SEC,
    });

    await ctx.runMutation(internal.videos.setUploadInfo, {
      videoId: args.videoId,
      missingS3Key,
      s3Key: key,
      fileSize: args.fileSize,
      contentType: normalizedContentType,
    });

    return {
      strategy: "single" as const,
      url,
      key,
    };
  },
});

export const signUploadParts = action({
  args: {
    videoId: v.id("videos"),
    partNumbers: v.array(v.number()),
  },
  returns: v.object({
    parts: v.array(
      v.object({
        partNumber: v.number(),
        url: v.string(),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    const video = await requireVideoMemberAccess(ctx, args.videoId);

    if (
      !video.s3Key ||
      !video.s3MultipartUploadId ||
      typeof video.s3MultipartPartCount !== "number"
    ) {
      throw new Error("Multipart upload has not been initiated for this video.");
    }

    validatePartNumbersOrThrow(args.partNumbers, video.s3MultipartPartCount, {
      maxBatchSize: MAX_SIGN_PARTS_BATCH,
    });

    const parts = await signMultipartUploadParts({
      key: video.s3Key,
      uploadId: video.s3MultipartUploadId,
      partNumbers: args.partNumbers,
    });
    await ctx.runMutation(internal.videos.touchUploadActivity, {
      videoId: args.videoId,
    });

    return { parts };
  },
});

export const completeMultipartUpload = action({
  args: {
    videoId: v.id("videos"),
    parts: v.array(uploadedPartValidator),
  },
  returns: v.object({
    success: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const video = await requireVideoMemberAccess(ctx, args.videoId);

    // A repeat of a call whose reply was lost.
    if (video.status === "processing" || video.status === "ready") return { success: true };
    if (video.s3Key && !video.s3MultipartUploadId && (await isCompletelyStored(video))) {
      return { success: true };
    }

    if (
      !video.s3Key ||
      !video.s3MultipartUploadId ||
      typeof video.s3MultipartPartCount !== "number"
    ) {
      throw new Error("Multipart upload has not been initiated for this video.");
    }

    const partCount = video.s3MultipartPartCount;
    if (args.parts.length !== partCount) {
      throw new Error("Multipart upload is missing one or more parts.");
    }

    const normalizedParts: UploadedPartInfo[] = args.parts.map((part) => ({
      partNumber: part.partNumber,
      etag: normalizePartEtag(part.etag),
    }));
    validatePartNumbersOrThrow(
      normalizedParts.map((part) => part.partNumber),
      partCount,
    );

    const partNumbers = new Set(normalizedParts.map((part) => part.partNumber));
    if (partNumbers.size !== partCount) {
      throw new Error("Multipart upload parts are incomplete.");
    }

    await ctx.runMutation(internal.videos.touchUploadActivity, { videoId: args.videoId });
    try {
      await completeMultipartUploadSession({
        key: video.s3Key,
        uploadId: video.s3MultipartUploadId,
        parts: normalizedParts,
      });
    } catch (error) {
      // An earlier call can have assembled the file and then failed.
      if (!isMissingUploadError(error) || !(await isCompletelyStored(video))) throw error;
    }

    // When the video moved on, `markUploadComplete` is the one that says so.
    await acceptStoredObject(
      ctx,
      { videoId: args.videoId, s3Key: video.s3Key, contentType: video.contentType },
      { s3Key: video.s3Key },
    );

    return { success: true };
  },
});

export const abortVideoUpload = action({
  args: {
    videoId: v.id("videos"),
  },
  returns: v.object({
    success: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const video = await requireVideoMemberAccess(ctx, args.videoId);
    await ctx.runMutation(internal.videos.finalizeAbandonedUpload, {
      videoId: args.videoId,
      s3Key: video.s3Key ?? null,
      uploadError: "Upload cancelled.",
    });

    return { success: true };
  },
});

/** @deprecated Use initiateVideoUpload */
export const getUploadUrl = action({
  args: {
    videoId: v.id("videos"),
    filename: v.string(),
    fileSize: v.number(),
    contentType: v.string(),
  },
  returns: v.object({
    url: v.string(),
    uploadId: v.string(),
  }),
  handler: async (ctx, args) => {
    const video = await requireVideoMemberAccess(ctx, args.videoId);
    const normalizedContentType = validateUploadRequestOrThrow({
      fileSize: args.fileSize,
      contentType: args.contentType,
    });
    validateSinglePutSizeOrThrow(args.fileSize);
    await ctx.runQuery(internal.videos.assertVideoUploadAllowed, {
      videoId: args.videoId,
      fileSize: args.fileSize,
    });

    if (await isCompletelyStored(video)) throw new ConvexError(ALREADY_UPLOADED_ERROR);

    const s3 = getS3Client();
    const key = buildVideoObjectKey(args.videoId, args.filename);
    const command = new PutObjectCommand({
      Bucket: BUCKET_NAME,
      Key: key,
      ContentType: normalizedContentType,
    });
    const url = await getSignedUrl(s3, command, {
      expiresIn: PRESIGN_SINGLE_PUT_EXPIRES_SEC,
    });

    await ctx.runMutation(internal.videos.setUploadInfo, {
      videoId: args.videoId,
      missingS3Key: video.s3MultipartUploadId ? undefined : video.s3Key,
      s3Key: key,
      fileSize: args.fileSize,
      contentType: normalizedContentType,
    });

    return { url, uploadId: key };
  },
});

export const markUploadComplete = action({
  args: {
    videoId: v.id("videos"),
  },
  returns: v.object({
    success: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireVideoMemberAccess(ctx, args.videoId);

    const claim = await ctx.runMutation(internal.videos.claimProcessing, args);
    if (!claim) return { success: true };
    const proof = { attempt: claim.attempt };

    try {
      if (!(await acceptStoredObject(ctx, { ...args, ...claim }, proof))) {
        throw new Error("The video changed while processing was starting.");
      }

      const ingestUrl = await buildSignedBucketObjectUrl(claim.s3Key, {
        expiresIn: 60 * 60 * 24,
      });
      const asset = await createMuxAssetFromInputUrl(args.videoId, ingestUrl);
      const linked = await ctx.runMutation(internal.videos.setMuxAssetReference, {
        videoId: args.videoId,
        muxAssetId: asset.id,
        ...proof,
      });
      if (!linked) throw new Error("The video changed while processing was starting.");
    } catch (error) {
      const userMessage = getUserMessage(error);
      await ctx.runMutation(internal.videos.markAsFailed, {
        videoId: args.videoId,
        uploadError: userMessage ?? "Mux ingest failed after upload.",
        ...proof,
      });
      if (userMessage) throw error;
      throw new Error("Mux ingest failed after upload. Retry processing without re-uploading.");
    }

    return { success: true };
  },
});

export const markUploadFailed = action({
  args: {
    videoId: v.id("videos"),
  },
  returns: v.object({
    success: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const video = await requireVideoMemberAccess(ctx, args.videoId);

    if (video.status !== "uploading") return { success: true };

    // A browser that lost its connection can report failure for an upload that finished.
    // Never delete a complete file on its word: keep it so processing can be retried.
    if (video.s3Key && (await isCompletelyStored(video))) {
      await keepStoredUpload(ctx, {
        videoId: args.videoId,
        s3Key: video.s3Key,
        contentType: video.contentType,
      });
    } else {
      await ctx.runMutation(internal.videos.finalizeAbandonedUpload, {
        videoId: args.videoId,
        s3Key: video.s3Key ?? null,
        s3MultipartUploadId: video.s3MultipartUploadId ?? null,
        uploadError: "Upload failed before Mux could process the asset.",
      });
    }

    return { success: true };
  },
});

// Every step treats "already gone" as success, so a retry can repeat all of them.
async function deleteStoredFile({ s3Key, s3MultipartUploadId }: Doc<"mediaDeletions">) {
  if (!s3Key) return;
  if (s3MultipartUploadId) {
    await abortMultipartUploadSession({ key: s3Key, uploadId: s3MultipartUploadId });
  }
  await deleteUploadedObject(s3Key);
}

export const sweepMediaDeletions = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const queued = await ctx.runQuery(internal.videos.listMediaDeletions, { now: Date.now() });
    for (let start = 0; start < queued.length; start += MEDIA_DELETION_CONCURRENCY) {
      await Promise.all(
        queued.slice(start, start + MEDIA_DELETION_CONCURRENCY).map(async (media) => {
          const [file, mux] = await Promise.allSettled([
            deleteStoredFile(media),
            media.muxAssetId ? deleteMuxAsset(media.muxAssetId) : undefined,
          ]);
          for (const result of [file, mux]) {
            if (result.status === "rejected") {
              console.error("Failed to delete stored media, will retry", media, result.reason);
            }
          }
          await ctx.runMutation(internal.videos.finishMediaDeletion, {
            id: media._id,
            fileDeleted: file.status === "fulfilled",
            muxDeleted: mux.status === "fulfilled",
          });
        }),
      );
    }
    return null;
  },
});

export const sweepStaleUploads = internalAction({
  args: {},
  returns: v.object({
    reclaimed: v.number(),
  }),
  handler: async (ctx) => {
    const cutoff = Date.now() - STALE_UPLOAD_THRESHOLD_MS;
    const candidates = await ctx.runQuery(internal.videos.listStaleUploadCandidates, {
      cutoff,
      limit: STALE_UPLOAD_SWEEP_BATCH_SIZE,
    });
    let reclaimed = 0;

    for (const candidate of candidates) {
      try {
        const { videoId, s3Key, contentType } = candidate;
        if (s3Key && (await isCompletelyStored(candidate))) {
          await keepStoredUpload(ctx, { videoId, s3Key, contentType });
          reclaimed += 1;
          continue;
        }
        const claimed = await ctx.runMutation(internal.videos.claimStaleUpload, {
          videoId,
          cutoff,
          isMissing: true,
        });
        if (claimed) reclaimed += 1;
      } catch (error) {
        console.error("Failed to reclaim stale upload", candidate.videoId, error);
      }
    }

    return { reclaimed };
  },
});

export const sweepOrphanedMultipartUploads = internalAction({
  args: {},
  returns: v.object({
    aborted: v.number(),
  }),
  handler: async () => {
    const uploads = await listMultipartUploadsInitiatedBefore({
      cutoff: Date.now() - ORPHANED_MULTIPART_UPLOAD_THRESHOLD_MS,
      limit: ORPHANED_MULTIPART_SWEEP_BATCH_SIZE,
    });
    let aborted = 0;

    for (const upload of uploads) {
      try {
        await abortMultipartUploadSession(upload);
        aborted += 1;
      } catch (error) {
        console.error("Failed to abort orphaned multipart upload", {
          key: upload.key,
          uploadId: upload.uploadId,
          error,
        });
      }
    }

    return { aborted };
  },
});

const muxAssetCheckResultValidator = v.object({
  status: v.union(
    v.literal("preparing"),
    v.literal("ready"),
    v.literal("errored"),
    v.literal("skipped"),
  ),
});

type MuxAssetCheckResult = {
  status: "preparing" | "ready" | "errored" | "skipped";
};

export const checkMuxAssetStatus = action({
  args: {
    videoId: v.id("videos"),
  },
  returns: muxAssetCheckResultValidator,
  handler: async (ctx, args): Promise<MuxAssetCheckResult> => {
    const video = await ctx.runQuery(api.videos.getVideoForPlayback, {
      videoId: args.videoId,
    });
    if (!video || video.status !== "processing" || !video.muxAssetId) {
      return { status: "skipped" as const };
    }

    return await reconcileMuxAssetStatus(ctx, {
      videoId: args.videoId,
      muxAssetId: video.muxAssetId,
    });
  },
});

export const sweepMuxAssetStatuses = internalAction({
  args: {},
  returns: v.object({
    checked: v.number(),
    reconciled: v.number(),
  }),
  handler: async (ctx) => {
    const lockOwner = crypto.randomUUID();
    const locked = await ctx.runMutation(internal.videos.claimCronLock, {
      name: MUX_STATUS_SWEEP_LOCK,
      owner: lockOwner,
      ttlMs: MUX_STATUS_SWEEP_LOCK_TTL_MS,
    });
    if (!locked) {
      return { checked: 0, reconciled: 0 };
    }

    try {
      const candidates = await ctx.runMutation(internal.videos.claimMuxProcessingCandidates, {
        limit: MUX_STATUS_SWEEP_BATCH_SIZE,
      });
      let checked = 0;
      let reconciled = 0;

      for (const candidate of candidates) {
        try {
          const result = await reconcileMuxAssetStatus(ctx, candidate);
          checked += 1;
          if (result.status === "ready" || result.status === "errored") {
            reconciled += 1;
          }
        } catch (error) {
          console.error("Failed to reconcile Mux asset status", {
            videoId: candidate.videoId,
            muxAssetId: candidate.muxAssetId,
            error,
          });
        }
      }

      return { checked, reconciled };
    } finally {
      await ctx.runMutation(internal.videos.releaseCronLock, {
        name: MUX_STATUS_SWEEP_LOCK,
        owner: lockOwner,
      });
    }
  },
});

export const getPlaybackSession = action({
  args: { videoId: v.id("videos") },
  returns: v.object({
    url: v.string(),
    posterUrl: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string; posterUrl: string }> => {
    const video = await ctx.runQuery(api.videos.getVideoForPlayback, {
      videoId: args.videoId,
    });

    if (!video || !video.muxPlaybackId || video.status !== "ready") {
      throw new Error("Video not found or not ready");
    }

    const playbackId = await ensurePublicPlaybackId(ctx, {
      videoId: args.videoId,
      muxAssetId: video.muxAssetId,
      muxPlaybackId: video.muxPlaybackId,
    });
    return buildPublicPlaybackSession(playbackId);
  },
});

export const getPlaybackUrl = action({
  args: { videoId: v.id("videos") },
  returns: v.object({
    url: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string }> => {
    const video = await ctx.runQuery(api.videos.getVideoForPlayback, {
      videoId: args.videoId,
    });

    if (!video || !video.muxPlaybackId || video.status !== "ready") {
      throw new Error("Video not found or not ready");
    }

    const playbackId = await ensurePublicPlaybackId(ctx, {
      videoId: args.videoId,
      muxAssetId: video.muxAssetId,
      muxPlaybackId: video.muxPlaybackId,
    });
    const session = buildPublicPlaybackSession(playbackId);
    return { url: session.url };
  },
});

export const getOriginalPlaybackUrl = action({
  args: { videoId: v.id("videos") },
  returns: v.object({
    url: v.string(),
    contentType: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string; contentType: string }> => {
    const video = await ctx.runQuery(api.videos.getVideoForPlayback, {
      videoId: args.videoId,
    });

    // An asset means the file passed the size, type and storage limit checks.
    const isAccepted =
      video?.status === "ready" || (video?.status === "processing" && video.muxAssetId);
    if (!video?.s3Key || !isAccepted) {
      throw new Error("Original bucket file not found for this video");
    }

    const contentType = video.contentType ?? "video/mp4";
    return {
      url: await buildSignedBucketObjectUrl(video.s3Key, {
        expiresIn: 600,
        contentType,
      }),
      contentType,
    };
  },
});

export const getPublicPlaybackSession = action({
  args: { publicId: v.string() },
  returns: v.object({
    url: v.string(),
    posterUrl: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string; posterUrl: string }> => {
    const result = await ctx.runQuery(api.videos.getByPublicId, {
      publicId: args.publicId,
    });

    if (!result?.video?.muxPlaybackId) {
      throw new Error("Video not found or not ready");
    }

    const playbackId = await ensurePublicPlaybackId(ctx, {
      videoId: result.video._id,
      muxAssetId: result.video.muxAssetId,
      muxPlaybackId: result.video.muxPlaybackId,
    });
    return buildPublicPlaybackSession(playbackId);
  },
});

export const getSharedPlaybackSession = action({
  args: { grantToken: v.string() },
  returns: v.object({
    url: v.string(),
    posterUrl: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string; posterUrl: string }> => {
    const result = await ctx.runQuery(api.videos.getByShareGrant, {
      grantToken: args.grantToken,
    });

    if (!result?.video?.muxPlaybackId) {
      throw new Error("Video not found or not ready");
    }

    const playbackId = await ensurePublicPlaybackId(ctx, {
      videoId: result.video._id,
      muxAssetId: result.video.muxAssetId,
      muxPlaybackId: result.video.muxPlaybackId,
    });
    return buildPublicPlaybackSession(playbackId);
  },
});

export const getDownloadUrl = action({
  args: { videoId: v.id("videos") },
  returns: v.object({
    url: v.string(),
    filename: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string; filename: string }> => {
    const video = await getPlayableVideoAsActor(ctx, args.videoId);

    if (!video) {
      throw new Error("Video not found");
    }

    if (video.status !== "ready") {
      throw new Error(getDownloadUnavailableMessage(video.status));
    }

    const key = getValueString(video, "s3Key");
    if (!key) {
      throw new Error("Original bucket file not found for this video");
    }

    return await buildDownloadResult(key, {
      title: video.title,
      contentType: video.contentType,
    });
  },
});

export const getPublicDownloadUrl = action({
  args: { publicId: v.string() },
  returns: v.object({
    url: v.string(),
    filename: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string; filename: string }> => {
    const result = await ctx.runQuery(api.videos.getByPublicIdForDownload, {
      publicId: args.publicId,
    });

    if (!result?.video) {
      throw new Error("Video not found");
    }

    if (result.video.status !== "ready") {
      throw new Error(getDownloadUnavailableMessage(result.video.status));
    }

    const key = getValueString(result.video, "s3Key");
    if (!key) {
      throw new Error("Original bucket file not found for this video");
    }

    return await buildDownloadResult(key, {
      title: result.video.title,
      contentType: result.video.contentType,
    });
  },
});

export const getSharedDownloadUrl = action({
  args: { grantToken: v.string() },
  returns: v.object({
    url: v.string(),
    filename: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string; filename: string }> => {
    const result = await ctx.runQuery(api.videos.getByShareGrantForDownload, {
      grantToken: args.grantToken,
    });

    if (!result?.video) {
      throw new Error("Video not found");
    }

    if (!result.allowDownload) {
      throw new Error("Downloads are disabled for this shared link.");
    }

    if (result.video.status !== "ready") {
      throw new Error(getDownloadUnavailableMessage(result.video.status));
    }

    const key = getValueString(result.video, "s3Key");
    if (!key) {
      throw new Error("Original bucket file not found for this video");
    }

    return await buildDownloadResult(key, {
      title: result.video.title,
      contentType: result.video.contentType,
    });
  },
});
