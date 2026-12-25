import { ConvexError } from "convex/values";
import type { Id } from "@convex/_generated/dataModel";
import {
  MAX_SIGN_PARTS_BATCH,
  MULTIPART_UPLOAD_CONCURRENCY,
  buildFileFingerprint,
  formatMaxUploadSize,
  isFileTooLarge,
} from "@/lib/uploadLimits";
import {
  deleteUploadResumeSession,
  getUploadResumeIntent,
  saveUploadResumeSession,
  type MultipartUploadResumeSession,
  type UploadCreationIntent,
  uploadCreationIntentsMatch,
} from "@/lib/uploadResumeDb";

export type UploadProgressUpdate = {
  progress: number;
  bytesPerSecond?: number;
  estimatedSecondsRemaining?: number | null;
};

export type AsyncTaskQueue = {
  add<T>(task: () => Promise<T>): Promise<T>;
};

type FrameScheduler = (callback: () => void) => () => void;

export function createAsyncTaskQueue(concurrency: number): AsyncTaskQueue {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError("Upload concurrency must be a positive integer.");
  }

  let activeTasks = 0;
  const pendingTasks: Array<() => void> = [];

  const drain = () => {
    while (activeTasks < concurrency && pendingTasks.length > 0) {
      const runTask = pendingTasks.shift();
      if (!runTask) return;
      activeTasks += 1;
      runTask();
    }
  };

  return {
    add<T>(task: () => Promise<T>) {
      return new Promise<T>((resolve, reject) => {
        pendingTasks.push(() => {
          Promise.resolve()
            .then(task)
            .then(resolve, reject)
            .finally(() => {
              activeTasks -= 1;
              drain();
            });
        });
        drain();
      });
    },
  };
}

function scheduleForNextFrame(callback: () => void) {
  if (
    typeof globalThis.requestAnimationFrame === "function" &&
    typeof globalThis.cancelAnimationFrame === "function"
  ) {
    const frameId = globalThis.requestAnimationFrame(callback);
    return () => globalThis.cancelAnimationFrame(frameId);
  }

  const timeoutId = globalThis.setTimeout(callback, 16);
  return () => globalThis.clearTimeout(timeoutId);
}

export function createFrameCoalescedPublisher<T>(
  publishUpdate: (update: T) => void,
  schedule: FrameScheduler = scheduleForNextFrame,
) {
  let pendingUpdate: { value: T } | undefined;
  let cancelScheduledFrame: (() => void) | undefined;

  const emitPendingUpdate = () => {
    cancelScheduledFrame = undefined;
    const update = pendingUpdate;
    pendingUpdate = undefined;
    if (update) publishUpdate(update.value);
  };

  return {
    publish(update: T) {
      pendingUpdate = { value: update };
      cancelScheduledFrame ??= schedule(emitPendingUpdate);
    },
    flush(update: T) {
      pendingUpdate = { value: update };
      cancelScheduledFrame?.();
      cancelScheduledFrame = undefined;
      emitPendingUpdate();
    },
    cancel() {
      cancelScheduledFrame?.();
      cancelScheduledFrame = undefined;
      pendingUpdate = undefined;
    },
  };
}

export function getUploadErrorMessage(error: unknown, fallback: string) {
  if (error instanceof ConvexError && typeof error.data === "string") return error.data;
  return error instanceof Error ? error.message : fallback;
}

export class ResumableUploadError extends Error {
  constructor(error: unknown) {
    const message = getUploadErrorMessage(error, "Upload failed");
    super(message);
    this.name = "ResumableUploadError";
  }
}

export class ProcessingRetryError extends Error {
  constructor() {
    super("Your file is uploaded, but processing didn't start.");
    this.name = "ProcessingRetryError";
  }
}

export function isResumableUploadError(error: unknown) {
  return error instanceof ResumableUploadError;
}

export function isProcessingRetryError(error: unknown) {
  return error instanceof ProcessingRetryError;
}

// Once every byte is uploaded, the server sends a ConvexError only when trying again right away
// cannot help: the file is unusable, or the team has no room for it. Anything else (a Mux outage,
// a lost connection) can be retried with the stored file. Production
// hides the text of plain errors, so never tell the two apart by message.
export async function startProcessing(
  markUploadComplete: VideoUploadActions["markUploadComplete"],
  videoId: Id<"videos">,
) {
  try {
    await markUploadComplete({ videoId });
  } catch (error) {
    if (error instanceof ConvexError) throw error;
    throw new ProcessingRetryError();
  }
}

type UploadedPart = { partNumber: number; etag: string };
const MAX_PART_UPLOAD_ATTEMPTS = 4;
const PART_RETRY_BASE_DELAY_MS = 500;

class UploadPartError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "UploadPartError";
  }
}

type InitiateSingle = {
  strategy: "single";
  url: string;
  key: string;
};

type InitiateMultipart = {
  strategy: "multipart";
  key: string;
  uploadId: string;
  partSizeBytes: number;
  partCount: number;
  uploadedParts: UploadedPart[];
};

type InitiateAlreadyUploaded = {
  strategy: "already_uploaded";
  key: string;
};

export type InitiateVideoUploadResult =
  | InitiateSingle
  | InitiateMultipart
  | InitiateAlreadyUploaded;

export type VideoUploadActions = {
  initiateVideoUpload: (args: {
    videoId: Id<"videos">;
    filename: string;
    fileSize: number;
    contentType: string;
  }) => Promise<InitiateVideoUploadResult>;
  signUploadParts: (args: {
    videoId: Id<"videos">;
    partNumbers: number[];
  }) => Promise<{ parts: Array<{ partNumber: number; url: string }> }>;
  completeMultipartUpload: (args: {
    videoId: Id<"videos">;
    parts: UploadedPart[];
  }) => Promise<{ success: boolean }>;
  markUploadComplete: (args: { videoId: Id<"videos"> }) => Promise<{ success: boolean }>;
};

function normalizeEtag(etag: string) {
  return etag.trim().replaceAll('"', "");
}

function uploadPartWithXhr(
  url: string,
  blob: Blob,
  signal: AbortSignal,
  onProgress: (loaded: number) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;

    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
    const rejectOnce = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onAbort = () => {
      xhr.abort();
      rejectOnce(new Error("Upload cancelled"));
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });

    xhr.upload.addEventListener("progress", (event) => {
      if (!event.lengthComputable || settled) return;
      onProgress(event.loaded);
    });

    xhr.addEventListener("load", () => {
      if (settled) return;
      if (xhr.status >= 200 && xhr.status < 300) {
        const etag = xhr.getResponseHeader("ETag");
        if (!etag) {
          rejectOnce(new Error("Upload part succeeded but no ETag was returned."));
          return;
        }
        settled = true;
        cleanup();
        resolve(normalizeEtag(etag));
        return;
      }
      rejectOnce(
        new UploadPartError(`Upload part failed: ${xhr.status} ${xhr.statusText}`, xhr.status),
      );
    });

    xhr.addEventListener("error", () => {
      rejectOnce(new UploadPartError("Upload part failed: Network error"));
    });

    xhr.addEventListener("abort", () => {
      rejectOnce(new Error("Upload cancelled"));
    });

    xhr.open("PUT", url);
    xhr.send(blob);
  });
}

function waitForRetry(delayMs: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      window.clearTimeout(timeout);
      reject(new Error("Upload cancelled"));
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function shouldRetryPartUpload(error: unknown) {
  if (!(error instanceof UploadPartError)) return false;
  return (
    error.status === undefined ||
    error.status === 403 ||
    error.status === 408 ||
    error.status === 429 ||
    error.status >= 500
  );
}

async function uploadPartWithRetry(args: {
  initialUrl: string;
  blob: Blob;
  partNumber: number;
  videoId: Id<"videos">;
  actions: VideoUploadActions;
  signal: AbortSignal;
  onProgress: (loaded: number) => void;
}) {
  let url = args.initialUrl;
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_PART_UPLOAD_ATTEMPTS; attempt += 1) {
    try {
      return await uploadPartWithXhr(url, args.blob, args.signal, args.onProgress);
    } catch (error) {
      lastError = error;
      if (
        args.signal.aborted ||
        !shouldRetryPartUpload(error) ||
        attempt === MAX_PART_UPLOAD_ATTEMPTS
      ) {
        throw error;
      }

      args.onProgress(0);
      if (error instanceof UploadPartError && error.status === 403) {
        const signed = await args.actions.signUploadParts({
          videoId: args.videoId,
          partNumbers: [args.partNumber],
        });
        const replacement = signed.parts[0];
        if (!replacement) {
          throw new Error("Failed to refresh upload part URL.");
        }
        url = replacement.url;
      }

      const jitter = Math.floor(Math.random() * PART_RETRY_BASE_DELAY_MS);
      await waitForRetry(PART_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1) + jitter, args.signal);
    }
  }

  throw lastError;
}

function uploadSingleWithXhr(
  url: string,
  file: File,
  contentType: string,
  signal: AbortSignal,
  onProgress: (update: UploadProgressUpdate) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const progressPublisher = createFrameCoalescedPublisher(onProgress);
    let lastTime = Date.now();
    let lastLoaded = 0;
    let settled = false;
    const recentSpeeds: number[] = [];

    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
      progressPublisher.cancel();
    };
    const resolveOnce = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const rejectOnce = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onAbort = () => {
      xhr.abort();
      rejectOnce(new Error("Upload cancelled"));
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });

    xhr.upload.addEventListener("progress", (event) => {
      if (!event.lengthComputable || settled) return;

      const percentage = Math.round((event.loaded / event.total) * 100);
      const now = Date.now();
      const timeDelta = (now - lastTime) / 1000;
      const bytesDelta = event.loaded - lastLoaded;

      if (timeDelta > 0.1) {
        const speed = bytesDelta / timeDelta;
        recentSpeeds.push(speed);
        if (recentSpeeds.length > 5) recentSpeeds.shift();
        lastTime = now;
        lastLoaded = event.loaded;
      }

      const avgSpeed =
        recentSpeeds.length > 0
          ? recentSpeeds.reduce((sum, speed) => sum + speed, 0) / recentSpeeds.length
          : 0;
      const remaining = event.total - event.loaded;
      const eta = avgSpeed > 0 ? Math.ceil(remaining / avgSpeed) : null;

      progressPublisher.publish({
        progress: percentage,
        bytesPerSecond: avgSpeed,
        estimatedSecondsRemaining: eta,
      });
    });

    xhr.addEventListener("load", () => {
      if (settled) return;
      if (xhr.status >= 200 && xhr.status < 300) {
        progressPublisher.flush({
          progress: 100,
          bytesPerSecond: 0,
          estimatedSecondsRemaining: 0,
        });
        resolveOnce();
        return;
      }
      rejectOnce(new Error(`Upload failed: ${xhr.status} ${xhr.statusText}`));
    });

    xhr.addEventListener("error", () => {
      rejectOnce(new Error("Upload failed: Network error"));
    });

    xhr.addEventListener("abort", () => {
      rejectOnce(new Error("Upload cancelled"));
    });

    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.send(file);
  });
}

function chunkArray<T>(items: T[], size: number) {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

function mergeUploadedParts(...partGroups: UploadedPart[][]) {
  const merged = new Map<number, string>();
  for (const group of partGroups) {
    for (const part of group) {
      merged.set(part.partNumber, part.etag);
    }
  }
  return [...merged.entries()]
    .sort(([a], [b]) => a - b)
    .map(([partNumber, etag]) => ({ partNumber, etag }));
}

function getPartByteRange(fileSize: number, partSizeBytes: number, partNumber: number) {
  const start = (partNumber - 1) * partSizeBytes;
  const end = Math.min(start + partSizeBytes, fileSize);
  return { start, end };
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  signal: AbortSignal,
  worker: (item: T, signal: AbortSignal) => Promise<void>,
) {
  let index = 0;
  let firstError: unknown;
  let hasError = false;
  const workerController = new AbortController();
  const abortWorkers = () => {
    workerController.abort(signal.reason);
  };
  if (signal.aborted) {
    abortWorkers();
  } else {
    signal.addEventListener("abort", abortWorkers, { once: true });
  }

  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!workerController.signal.aborted && index < items.length) {
      const current = items[index];
      index += 1;
      try {
        await worker(current, workerController.signal);
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
          workerController.abort(error);
        }
        return;
      }
    }
  });
  await Promise.all(runners);
  signal.removeEventListener("abort", abortWorkers);

  if (hasError) {
    throw firstError;
  }
  if (signal.aborted) {
    throw new Error("Upload cancelled");
  }
}

async function persistResumeSession(session: MultipartUploadResumeSession) {
  await saveUploadResumeSession(session);
}

async function uploadMultipartFile(args: {
  file: File;
  creationIntent: UploadCreationIntent;
  videoId: Id<"videos">;
  initiate: InitiateMultipart;
  actions: VideoUploadActions;
  signal: AbortSignal;
  onProgress: (update: UploadProgressUpdate) => void;
  resumeSession?: MultipartUploadResumeSession;
  onResumingChange?: (resuming: boolean) => void;
  fileFingerprint?: string;
}) {
  const {
    file,
    creationIntent,
    videoId,
    initiate,
    actions,
    signal,
    onProgress,
    resumeSession,
    onResumingChange,
    fileFingerprint,
  } = args;
  const canReuseResumeSession =
    !!resumeSession &&
    resumeSession.strategy === "multipart" &&
    resumeSession.uploadId === initiate.uploadId &&
    resumeSession.s3Key === initiate.key &&
    resumeSession.partSizeBytes === initiate.partSizeBytes &&
    resumeSession.partCount === initiate.partCount &&
    resumeSession.fileSize === file.size &&
    resumeSession.fileLastModified === file.lastModified &&
    resumeSession.fileName === file.name &&
    uploadCreationIntentsMatch(resumeSession, creationIntent);
  onResumingChange?.(canReuseResumeSession);
  if (resumeSession && !canReuseResumeSession) {
    await deleteUploadResumeSession(resumeSession.videoId);
  }
  // Only what storage lists right now. A part it does not have would make every completion fail.
  const completedParts = mergeUploadedParts(initiate.uploadedParts);
  const completedMap = new Map(completedParts.map((part) => [part.partNumber, part.etag] as const));

  const pendingPartNumbers = Array.from(
    { length: initiate.partCount },
    (_, index) => index + 1,
  ).filter((partNumber) => !completedMap.has(partNumber));

  let bytesUploaded = 0;
  for (const partNumber of completedMap.keys()) {
    const { start, end } = getPartByteRange(file.size, initiate.partSizeBytes, partNumber);
    bytesUploaded += end - start;
  }

  let lastTime = Date.now();
  let lastLoaded = bytesUploaded;
  let lastReportedAt = 0;
  let uploadActive = true;
  const recentSpeeds: number[] = [];
  const inFlightLoaded = new Map<number, number>();

  const reportProgress = (force = false) => {
    const now = Date.now();
    if (!force && now - lastReportedAt < 100) return;
    lastReportedAt = now;

    const inFlightBytes = [...inFlightLoaded.values()].reduce((sum, loaded) => sum + loaded, 0);
    const totalLoaded = Math.min(file.size, bytesUploaded + inFlightBytes);
    const percentage = Math.min(100, Math.round((totalLoaded / file.size) * 100));
    const timeDelta = (now - lastTime) / 1000;
    const bytesDelta = totalLoaded - lastLoaded;
    if (timeDelta > 0.1) {
      const speed = Math.max(0, bytesDelta / timeDelta);
      recentSpeeds.push(speed);
      if (recentSpeeds.length > 5) recentSpeeds.shift();
      lastTime = now;
      lastLoaded = totalLoaded;
    }
    const avgSpeed =
      recentSpeeds.length > 0
        ? recentSpeeds.reduce((sum, speed) => sum + speed, 0) / recentSpeeds.length
        : 0;
    const remaining = file.size - totalLoaded;
    const eta = avgSpeed > 0 ? Math.ceil(remaining / avgSpeed) : null;
    onProgress({
      progress: percentage,
      bytesPerSecond: avgSpeed,
      estimatedSecondsRemaining: eta,
    });
  };

  reportProgress(true);

  const resumeBase: MultipartUploadResumeSession = {
    videoId,
    creationIntent: getUploadResumeIntent(creationIntent),
    fileName: file.name,
    fileSize: file.size,
    fileLastModified: file.lastModified,
    fileFingerprint: fileFingerprint ?? (await buildFileFingerprint(file)),
    strategy: "multipart",
    uploadId: initiate.uploadId,
    s3Key: initiate.key,
    partSizeBytes: initiate.partSizeBytes,
    partCount: initiate.partCount,
    completedParts: mergeUploadedParts(completedParts),
    updatedAt: Date.now(),
  };

  await persistResumeSession(resumeBase);

  const signBatches = chunkArray(pendingPartNumbers, MAX_SIGN_PARTS_BATCH);
  try {
    for (const signBatch of signBatches) {
      if (signBatch.length === 0) continue;

      const { parts: signedParts } = await actions.signUploadParts({
        videoId,
        partNumbers: signBatch,
      });

      await runWithConcurrency(
        signedParts,
        MULTIPART_UPLOAD_CONCURRENCY,
        signal,
        async (signedPart, workerSignal) => {
          const { start, end } = getPartByteRange(
            file.size,
            initiate.partSizeBytes,
            signedPart.partNumber,
          );
          const blob = file.slice(start, end);
          const etag = await uploadPartWithRetry({
            initialUrl: signedPart.url,
            blob,
            partNumber: signedPart.partNumber,
            videoId,
            actions,
            signal: workerSignal,
            onProgress: (loaded) => {
              if (!uploadActive || workerSignal.aborted) return;
              inFlightLoaded.set(signedPart.partNumber, Math.min(loaded, blob.size));
              reportProgress();
            },
          });
          if (!uploadActive || workerSignal.aborted) {
            throw new Error("Upload cancelled");
          }

          inFlightLoaded.delete(signedPart.partNumber);
          completedMap.set(signedPart.partNumber, etag);
          bytesUploaded += end - start;
          reportProgress(true);

          if (!uploadActive || workerSignal.aborted) {
            throw new Error("Upload cancelled");
          }
          await persistResumeSession({
            ...resumeBase,
            completedParts: mergeUploadedParts(
              [...completedMap.entries()].map(([partNumber, partEtag]) => ({
                partNumber,
                etag: partEtag,
              })),
            ),
            updatedAt: Date.now(),
          });
        },
      );
    }
  } catch (error) {
    uploadActive = false;
    inFlightLoaded.clear();
    if (error instanceof Error && error.message === "Upload cancelled") {
      throw error;
    }
    throw new ResumableUploadError(error);
  }

  const allParts = mergeUploadedParts(
    [...completedMap.entries()].map(([partNumber, etag]) => ({
      partNumber,
      etag,
    })),
  );

  if (allParts.length !== initiate.partCount) {
    throw new Error("Multipart upload is missing one or more parts.");
  }

  try {
    await actions.completeMultipartUpload({ videoId, parts: allParts });
  } catch (error) {
    if (error instanceof ConvexError) throw error;
    throw new ResumableUploadError(error);
  }
}

export async function uploadVideoFile(args: {
  file: File;
  creationIntent: UploadCreationIntent;
  videoId: Id<"videos">;
  actions: VideoUploadActions;
  signal: AbortSignal;
  onProgress: (update: UploadProgressUpdate) => void;
  onProcessing?: () => void;
  resumeSession?: MultipartUploadResumeSession;
  onResumingChange?: (resuming: boolean) => void;
  fileFingerprint?: string;
}) {
  if (isFileTooLarge(args.file.size)) {
    throw new Error(`Video file is too large. Maximum size is ${formatMaxUploadSize()}.`);
  }
  if (args.signal.aborted) {
    throw new Error("Upload cancelled");
  }

  const contentType = args.file.type || "video/mp4";
  const initiate = await args.actions.initiateVideoUpload({
    videoId: args.videoId,
    filename: args.file.name,
    fileSize: args.file.size,
    contentType,
  });
  if (args.signal.aborted) {
    throw new Error("Upload cancelled");
  }

  if (initiate.strategy === "single") {
    args.onResumingChange?.(false);
    await uploadSingleWithXhr(initiate.url, args.file, contentType, args.signal, args.onProgress);
  } else if (initiate.strategy === "already_uploaded") {
    args.onResumingChange?.(false);
    args.onProgress({ progress: 100, bytesPerSecond: 0, estimatedSecondsRemaining: 0 });
  } else {
    await uploadMultipartFile({
      file: args.file,
      creationIntent: args.creationIntent,
      videoId: args.videoId,
      initiate,
      actions: args.actions,
      signal: args.signal,
      onProgress: args.onProgress,
      resumeSession: args.resumeSession,
      onResumingChange: args.onResumingChange,
      fileFingerprint: args.fileFingerprint,
    });
  }

  args.onProcessing?.();
  await startProcessing(args.actions.markUploadComplete, args.videoId);
  await deleteUploadResumeSession(args.videoId);
}
