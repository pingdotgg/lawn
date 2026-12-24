import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval(
  "reclaim stale video uploads",
  { hours: 1 },
  internal.videoActions.sweepStaleUploads,
);

crons.interval(
  "abort orphaned multipart uploads",
  { hours: 6 },
  internal.videoActions.sweepOrphanedMultipartUploads,
);

crons.interval(
  "reconcile processing Mux assets",
  { minutes: 1 },
  internal.videoActions.sweepMuxAssetStatuses,
);

crons.interval(
  "delete media of deleted videos",
  { minutes: 1 },
  internal.videoActions.sweepMediaDeletions,
);

crons.interval(
  "sweep expired share access grants",
  { hours: 1 },
  internal.shareAccess.sweepExpiredShareAccessGrants,
);

crons.interval("expire agent grants and connections", { hours: 1 }, internal.agentAuth.expire, {});

export default crons;
