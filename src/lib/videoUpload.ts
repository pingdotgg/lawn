import { ConvexError } from "convex/values";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { MAX_SIGN_PARTS_BATCH, MULTIPART_UPLOAD_CONCURRENCY } from "@/lib/uploadLimits";
import {
  deleteUploadResumeSession,
  saveUploadResumeSession,
  type MultipartUploadResumeSession,
  type UploadCreationIntent,
} from "@/lib/uploadResumeDb";
import { chunk } from "@/lib/videoSelection";

export type UploadProgressUpdate = {
  progress: number;
  bytesPerSecond?: number;
  estimatedSecondsRemaining?: number | null;
};

export type AsyncTaskQueue = {
  add<T>(task: () => Promise<T>): Promise<T>;
};

export function createAsyncTaskQueue(concurrency: number): AsyncTaskQueue {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError("Upload concurrency must be a positive integer.");
  }

  let activeTasks = 0;
  const pendingTasks: Array<() => void> = [];

  const drain = () => {
    while (activeTasks < concurrency && pendingTasks.length > 0) {
      activeTasks += 1;
      pendingTasks.shift()();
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

export function isProcessingRetryError(error: unknown) {
  return error instanceof ProcessingRetryError;
}

// Once every byte is uploaded, the server rejects a file for good only with a ConvexError.
// Anything else (a Mux outage, a lost connection) leaves the stored file usable. Production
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

type VideoActionsApi = typeof api.videoActions;
type ActionCall<Name extends keyof VideoActionsApi> = (
  args: FunctionArgs<VideoActionsApi[Name]>,
) => Promise<FunctionReturnType<VideoActionsApi[Name]>>;

export type VideoUploadActions = {
  initiateVideoUpload: ActionCall<"initiateVideoUpload">;
  signUploadParts: ActionCall<"signUploadParts">;
  completeMultipartUpload: ActionCall<"completeMultipartUpload">;
  markUploadComplete: ActionCall<"markUploadComplete">;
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

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await uploadPartWithXhr(url, args.blob, args.signal, args.onProgress);
    } catch (error) {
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
}

function createProgressReporter(
  totalBytes: number,
  initialLoaded: number,
  onProgress: (update: UploadProgressUpdate) => void,
) {
  let lastTime = Date.now();
  let lastLoaded = initialLoaded;
  let lastReportedAt = 0;
  const recentSpeeds: number[] = [];

  return (loaded: number, force = false) => {
    const now = Date.now();
    if (!force && now - lastReportedAt < 100) return;
    lastReportedAt = now;

    const totalLoaded = Math.min(totalBytes, loaded);
    const percentage = Math.min(100, Math.round((totalLoaded / totalBytes) * 100));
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
    const remaining = totalBytes - totalLoaded;
    const eta = avgSpeed > 0 ? Math.ceil(remaining / avgSpeed) : null;
    onProgress({
      progress: percentage,
      bytesPerSecond: avgSpeed,
      estimatedSecondsRemaining: eta,
    });
  };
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
    const reportProgress = createProgressReporter(file.size, 0, onProgress);
    let settled = false;

    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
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
      reportProgress(event.loaded);
    });

    xhr.addEventListener("load", () => {
      if (settled) return;
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress({ progress: 100, bytesPerSecond: 0, estimatedSecondsRemaining: 0 });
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

async function uploadMultipartFile(args: {
  file: File;
  creationIntent: UploadCreationIntent;
  videoId: Id<"videos">;
  initiate: Extract<
    FunctionReturnType<VideoActionsApi["initiateVideoUpload"]>,
    { strategy: "multipart" }
  >;
  actions: VideoUploadActions;
  signal: AbortSignal;
  onProgress: (update: UploadProgressUpdate) => void;
  resumeSession?: MultipartUploadResumeSession;
  onResumingChange?: (resuming: boolean) => void;
  fileFingerprint: string;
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
  const canReuseResumeSession = resumeSession?.uploadId === initiate.uploadId;
  onResumingChange?.(canReuseResumeSession);
  const completedParts = mergeUploadedParts(
    initiate.uploadedParts,
    canReuseResumeSession ? resumeSession.completedParts : [],
  );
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

  const inFlightLoaded = new Map<number, number>();
  const report = createProgressReporter(file.size, bytesUploaded, onProgress);
  const reportProgress = (force = false) => {
    const inFlightBytes = [...inFlightLoaded.values()].reduce((sum, loaded) => sum + loaded, 0);
    report(bytesUploaded + inFlightBytes, force);
  };

  reportProgress(true);

  const resumeBase: MultipartUploadResumeSession = {
    videoId,
    creationIntent,
    fileFingerprint,
    uploadId: initiate.uploadId,
    completedParts: mergeUploadedParts(completedParts),
    updatedAt: Date.now(),
  };

  await saveUploadResumeSession(resumeBase);

  try {
    for (const signBatch of chunk(pendingPartNumbers, MAX_SIGN_PARTS_BATCH)) {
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
              if (workerSignal.aborted) return;
              inFlightLoaded.set(signedPart.partNumber, Math.min(loaded, blob.size));
              reportProgress();
            },
          });
          if (workerSignal.aborted) {
            throw new Error("Upload cancelled");
          }

          inFlightLoaded.delete(signedPart.partNumber);
          completedMap.set(signedPart.partNumber, etag);
          bytesUploaded += end - start;
          reportProgress(true);

          await saveUploadResumeSession({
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
  fileFingerprint: string;
}) {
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
