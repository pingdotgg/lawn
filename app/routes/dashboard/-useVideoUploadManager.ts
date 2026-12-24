import { useAction, useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { useCallback, useRef, useState } from "react";
import { api } from "@convex/_generated/api";
import { Id } from "@convex/_generated/dataModel";
import type { UploadStatus } from "@/components/upload/UploadProgress";
import { buildFileFingerprint, isFileTooLarge, formatMaxUploadSize } from "@/lib/uploadLimits";
import {
  deleteUploadResumeSession,
  findUploadResumeSessionByFingerprint,
  type UploadCreationIntent,
} from "@/lib/uploadResumeDb";
import {
  createAsyncTaskQueue,
  getUploadErrorMessage,
  isProcessingRetryError,
  ResumableUploadError,
  startProcessing,
  uploadVideoFile,
} from "@/lib/videoUpload";

// Multipart uploads already use four parallel part PUTs, so two files bound the browser at eight.
const UPLOAD_FILE_CONCURRENCY = 2;

export interface ManagedUploadItem {
  id: string;
  teamSlug?: string;
  projectId: Id<"projects">;
  creationIntent: UploadCreationIntent;
  file: File;
  videoId?: Id<"videos">;
  progress: number;
  status: UploadStatus;
  error?: string;
  bytesPerSecond?: number;
  estimatedSecondsRemaining?: number | null;
  abortController: AbortController;
  resuming?: boolean;
  canRetryProcessing?: boolean;
}

function createUploadId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2);
}

function isMissingVideoError(error: unknown) {
  return error instanceof ConvexError && error.data === "Video not found";
}

function createQueuedUpload(
  projectId: Id<"projects">,
  file: File,
  creationIntent: UploadCreationIntent,
  teamSlug?: string,
) {
  const tooLarge = isFileTooLarge(file.size);
  return {
    id: createUploadId(),
    teamSlug,
    projectId,
    creationIntent,
    file,
    progress: 0,
    status: tooLarge ? ("error" as const) : ("pending" as const),
    error: tooLarge
      ? `Video file is too large. Maximum size is ${formatMaxUploadSize()}.`
      : undefined,
    abortController: new AbortController(),
  } satisfies ManagedUploadItem;
}

export function useVideoUploadManager() {
  const createVideo = useMutation(api.videos.create);
  const createVersion = useMutation(api.videos.createVersion);
  const initiateVideoUpload = useAction(api.videoActions.initiateVideoUpload);
  const signUploadParts = useAction(api.videoActions.signUploadParts);
  const completeMultipartUpload = useAction(api.videoActions.completeMultipartUpload);
  const markUploadComplete = useAction(api.videoActions.markUploadComplete);
  const markUploadFailed = useAction(api.videoActions.markUploadFailed);
  const abortVideoUpload = useAction(api.videoActions.abortVideoUpload);
  const [uploads, setUploads] = useState<ManagedUploadItem[]>([]);
  const uploadsRef = useRef<ManagedUploadItem[]>([]);
  // Videos this tab is uploading to. A second copy of the same file must not resume into one.
  const activeVideoIdsRef = useRef(new Set<Id<"videos">>());
  const uploadQueueRef = useRef<ReturnType<typeof createAsyncTaskQueue> | null>(null);
  uploadQueueRef.current ??= createAsyncTaskQueue(UPLOAD_FILE_CONCURRENCY);
  const uploadQueue = uploadQueueRef.current;

  const updateUploads = useCallback(
    (updater: (currentUploads: ManagedUploadItem[]) => ManagedUploadItem[]) => {
      setUploads((currentUploads) => {
        const nextUploads = updater(currentUploads);
        uploadsRef.current = nextUploads;
        return nextUploads;
      });
    },
    [],
  );

  const patchUpload = useCallback(
    (uploadId: string, fields: Partial<ManagedUploadItem>) => {
      updateUploads((prev) =>
        prev.map((upload) => (upload.id === uploadId ? { ...upload, ...fields } : upload)),
      );
    },
    [updateUploads],
  );

  const completeUpload = useCallback(
    (uploadId: string, creationIntent: UploadCreationIntent) => {
      patchUpload(uploadId, { status: "complete", progress: 100, resuming: false });
      setTimeout(
        () => {
          updateUploads((prev) => prev.filter((upload) => upload.id !== uploadId));
        },
        creationIntent.kind === "version" ? 10_000 : 3000,
      );
    },
    [patchUpload, updateUploads],
  );

  const processUpload = useCallback(
    async (queuedUpload: ManagedUploadItem) => {
      const { id: uploadId, file, creationIntent, abortController } = queuedUpload;
      if (abortController.signal.aborted || queuedUpload.status === "error") {
        return undefined;
      }

      const preparedUpload = await (async () => {
        const fingerprint = await buildFileFingerprint(file);
        if (abortController.signal.aborted) throw new Error("Upload cancelled");

        const resumeCandidate = await findUploadResumeSessionByFingerprint(
          fingerprint,
          creationIntent,
        );
        if (abortController.signal.aborted) throw new Error("Upload cancelled");

        const existingResume =
          resumeCandidate && !activeVideoIdsRef.current.has(resumeCandidate.videoId)
            ? resumeCandidate
            : undefined;
        if (existingResume) {
          activeVideoIdsRef.current.add(existingResume.videoId);
        }
        return { fingerprint, existingResume };
      })().catch((error) => {
        patchUpload(uploadId, {
          status: "error",
          error: getUploadErrorMessage(error, "Upload failed"),
        });
        return undefined;
      });
      if (!preparedUpload) return undefined;
      const { fingerprint, existingResume } = preparedUpload;

      const createVideoForIntent = async () => {
        if (creationIntent.kind === "version") {
          const created = await createVersion({
            sourceVideoId: creationIntent.sourceVideoId,
            fileSize: file.size,
            contentType: file.type || "video/mp4",
          });
          return created.videoId;
        }

        return await createVideo({
          projectId: creationIntent.projectId,
          title: file.name.replace(/\.[^/.]+$/, ""),
          fileSize: file.size,
          contentType: file.type || "video/mp4",
        });
      };

      let createdVideoId: Id<"videos"> | undefined = existingResume?.videoId;

      try {
        if (!createdVideoId) {
          createdVideoId = await createVideoForIntent();
          activeVideoIdsRef.current.add(createdVideoId);
        }
        if (abortController.signal.aborted) {
          throw new Error("Upload cancelled");
        }

        const runUpload = async (videoId: Id<"videos">, currentResume: typeof existingResume) => {
          patchUpload(uploadId, {
            videoId,
            status: "uploading",
            resuming: Boolean(currentResume),
          });

          await uploadVideoFile({
            file,
            creationIntent,
            videoId,
            actions: {
              initiateVideoUpload,
              signUploadParts,
              completeMultipartUpload,
              markUploadComplete,
            },
            signal: abortController.signal,
            resumeSession: currentResume,
            fileFingerprint: fingerprint,
            onResumingChange: (resuming) => patchUpload(uploadId, { resuming }),
            onProgress: (update) => patchUpload(uploadId, update),
            onProcessing: () =>
              patchUpload(uploadId, {
                status: "processing",
                progress: 100,
                bytesPerSecond: 0,
                estimatedSecondsRemaining: 0,
              }),
          });
        };

        try {
          await runUpload(createdVideoId, existingResume);
        } catch (error) {
          if (!existingResume || !isMissingVideoError(error)) {
            throw error;
          }

          await deleteUploadResumeSession(createdVideoId);
          activeVideoIdsRef.current.delete(createdVideoId);
          createdVideoId = await createVideoForIntent();
          activeVideoIdsRef.current.add(createdVideoId);
          await runUpload(createdVideoId, undefined);
        }

        completeUpload(uploadId, creationIntent);

        return createdVideoId;
      } catch (error) {
        const errorMessage = getUploadErrorMessage(error, "Upload failed");
        const resumable = error instanceof ResumableUploadError;
        const canRetryProcessing = isProcessingRetryError(error);

        patchUpload(uploadId, { status: "error", error: errorMessage, canRetryProcessing });

        if (abortController.signal.aborted) {
          if (createdVideoId) {
            await deleteUploadResumeSession(createdVideoId);
            try {
              await abortVideoUpload({ videoId: createdVideoId });
            } catch (cleanupError) {
              if (!isMissingVideoError(cleanupError)) {
                console.error(cleanupError);
              }
            }
          }
        } else if (createdVideoId && !resumable && !canRetryProcessing) {
          await deleteUploadResumeSession(createdVideoId);
          try {
            await markUploadFailed({ videoId: createdVideoId });
          } catch (cleanupError) {
            if (!isMissingVideoError(cleanupError)) {
              console.error(cleanupError);
            }
          }
        }
        return undefined;
      } finally {
        if (createdVideoId) activeVideoIdsRef.current.delete(createdVideoId);
      }
    },
    [
      createVideo,
      createVersion,
      initiateVideoUpload,
      signUploadParts,
      completeMultipartUpload,
      markUploadComplete,
      markUploadFailed,
      abortVideoUpload,
      patchUpload,
      completeUpload,
    ],
  );

  const uploadFilesToProject = useCallback(
    async (projectId: Id<"projects">, files: File[], teamSlug?: string) => {
      const queuedUploads = files.map((file) =>
        createQueuedUpload(projectId, file, { kind: "standalone", projectId }, teamSlug),
      );

      updateUploads((prev) => [...prev, ...queuedUploads]);
      await Promise.all(
        queuedUploads.map((upload) => uploadQueue.add(() => processUpload(upload))),
      );
    },
    [processUpload, updateUploads, uploadQueue],
  );

  const uploadNewVersion = useCallback(
    async (
      sourceVideoId: Id<"videos">,
      versionStackId: Id<"videos">,
      projectId: Id<"projects">,
      file: File,
      teamSlug?: string,
    ) => {
      const queuedUpload = createQueuedUpload(
        projectId,
        file,
        {
          kind: "version" as const,
          sourceVideoId,
          versionStackId,
        },
        teamSlug,
      );

      updateUploads((prev) => [...prev, queuedUpload]);
      return await uploadQueue.add(() => processUpload(queuedUpload));
    },
    [processUpload, updateUploads, uploadQueue],
  );

  const cancelUpload = useCallback(
    (uploadId: string) => {
      const upload = uploadsRef.current.find((item) => item.id === uploadId);
      if (upload?.canRetryProcessing) {
        updateUploads((prev) => prev.filter((item) => item.id !== uploadId));
        return;
      }

      upload?.abortController.abort();
      if (upload?.videoId) {
        abortVideoUpload({ videoId: upload.videoId }).catch((error) => {
          if (!isMissingVideoError(error)) {
            console.error(error);
          }
        });
        void deleteUploadResumeSession(upload.videoId);
      }
      updateUploads((prev) => prev.filter((item) => item.id !== uploadId));
    },
    [abortVideoUpload, updateUploads],
  );

  const retryProcessing = useCallback(
    async (uploadId: string) => {
      const upload = uploadsRef.current.find((item) => item.id === uploadId);
      if (!upload?.videoId || !upload.canRetryProcessing) return;

      patchUpload(uploadId, {
        status: "processing",
        error: undefined,
        canRetryProcessing: false,
      });

      try {
        await startProcessing(markUploadComplete, upload.videoId);
        await deleteUploadResumeSession(upload.videoId);
        completeUpload(uploadId, upload.creationIntent);
      } catch (error) {
        const errorMessage = getUploadErrorMessage(error, "Processing failed");
        const canRetryProcessing = isProcessingRetryError(error);
        if (!canRetryProcessing) {
          await deleteUploadResumeSession(upload.videoId);
        }
        patchUpload(uploadId, { status: "error", error: errorMessage, canRetryProcessing });
      }
    },
    [markUploadComplete, patchUpload, completeUpload],
  );

  return {
    uploads,
    uploadFilesToProject,
    uploadNewVersion,
    cancelUpload,
    retryProcessing,
  };
}
