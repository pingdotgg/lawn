"use node";

import { agentTwinAction } from "./functions";
import * as videoActions from "./videoActions";

// Agent twins of the storage actions, kept apart from convex/agentApi.ts
// because they run in the Node runtime. Same rules: this is an allowlist, and
// each twin runs the exact handler the web app uses, so the server keeps
// choosing the upload strategy (single, multipart, resume, already uploaded).

export const getDownloadUrl = agentTwinAction(videoActions.getDownloadUrl);

export const initiateVideoUpload = agentTwinAction(
  videoActions.initiateVideoUpload,
  "videoActions.initiateVideoUpload",
);
export const signUploadParts = agentTwinAction(
  videoActions.signUploadParts,
  "videoActions.signUploadParts",
);
export const completeMultipartUpload = agentTwinAction(
  videoActions.completeMultipartUpload,
  "videoActions.completeMultipartUpload",
);
export const markUploadComplete = agentTwinAction(
  videoActions.markUploadComplete,
  "videoActions.markUploadComplete",
);
export const abortVideoUpload = agentTwinAction(
  videoActions.abortVideoUpload,
  "videoActions.abortVideoUpload",
);
