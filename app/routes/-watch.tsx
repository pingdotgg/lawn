import { useAction, useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useUser } from "@clerk/tanstack-react-start";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { VideoPlayer, type VideoPlayerHandle } from "@/components/video-player/VideoPlayer";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CommentText } from "@/components/comments/CommentText";
import { triggerDownload } from "@/lib/download";
import { watchPath } from "@/lib/routes";
import { cn, formatDuration, formatTimestamp, formatRelativeTime } from "@/lib/utils";
import {
  AlertCircle,
  Layers3,
  MessageSquare,
  Clock,
  Download,
  PanelRightClose,
  PanelRightOpen,
} from "lucide-react";
import { useSidebarCollapsed } from "@/lib/useSidebarCollapsed";
import {
  prefetchHlsRuntime,
  selectMuxPlaybackSource,
  type MuxPlaybackRecovery,
} from "@/lib/muxPlayback";
import { useWatchData } from "./-watch.data";

type PlaybackRecoveryRequest = {
  scopeKey: string;
  playbackId: string;
  revision: number;
};

type PlaybackRecoveryError = PlaybackRecoveryRequest & {
  message: string;
};

export default function WatchPage() {
  const params = useParams({ strict: false });
  const publicId = params.publicId as string;
  const navigate = useNavigate();
  const { user, isLoaded: isUserLoaded } = useUser();

  const createComment = useMutation(api.comments.createForPublic);
  const getPlaybackSession = useAction(api.videoActions.getPublicPlaybackSession);
  const getDownloadUrl = useAction(api.videoActions.getPublicDownloadUrl);

  const { videoData, versions, comments } = useWatchData({ publicId });
  const [playbackRecovery, setPlaybackRecovery] = useState<MuxPlaybackRecovery | null>(null);
  const [playbackRequest, setPlaybackRequest] = useState<PlaybackRecoveryRequest | null>(null);
  const [playbackRecoveryError, setPlaybackRecoveryError] = useState<PlaybackRecoveryError | null>(
    null,
  );
  const [currentTime, setCurrentTime] = useState(0);
  const [commentText, setCommentText] = useState("");
  const [isSubmittingComment, setIsSubmittingComment] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [sidebarCollapsed, toggleSidebarCollapsed] = useSidebarCollapsed();
  const playerRef = useRef<VideoPlayerHandle | null>(null);

  const muxPlaybackId = videoData?.video?.muxPlaybackId ?? null;
  const playbackSource = selectMuxPlaybackSource({
    scopeKey: publicId,
    playbackId: muxPlaybackId,
    recovery: playbackRecovery,
  });
  const activePlaybackRequest =
    playbackRequest?.scopeKey === publicId && playbackRequest.playbackId === muxPlaybackId
      ? playbackRequest
      : null;
  const activePlaybackError =
    playbackRecoveryError?.scopeKey === publicId &&
    playbackRecoveryError.playbackId === muxPlaybackId
      ? playbackRecoveryError.message
      : null;
  const isLoadingPlayback = activePlaybackRequest !== null;

  useEffect(() => {
    if (!muxPlaybackId) return;
    prefetchHlsRuntime();
  }, [muxPlaybackId]);

  const requestPlaybackRecovery = useCallback(() => {
    if (!muxPlaybackId) return;
    setPlaybackRecoveryError(null);
    setPlaybackRequest((request) => {
      if (request?.scopeKey === publicId && request.playbackId === muxPlaybackId) {
        return request;
      }
      return {
        scopeKey: publicId,
        playbackId: muxPlaybackId,
        revision: (playbackSource?.revision ?? 0) + 1,
      };
    });
  }, [muxPlaybackId, playbackSource?.revision, publicId]);

  const handlePlaybackIssue = useCallback(() => {
    if (!muxPlaybackId || !playbackSource || activePlaybackRequest) return;
    if (playbackSource.revision > 0) {
      setPlaybackRecoveryError({
        scopeKey: publicId,
        playbackId: muxPlaybackId,
        revision: playbackSource.revision,
        message: "Unable to load the stream.",
      });
      return;
    }
    requestPlaybackRecovery();
  }, [activePlaybackRequest, muxPlaybackId, playbackSource, publicId, requestPlaybackRecovery]);

  useEffect(() => {
    if (!activePlaybackRequest) return;

    let cancelled = false;
    const request = activePlaybackRequest;

    void getPlaybackSession({ publicId })
      .then((session) => {
        if (cancelled) return;
        setPlaybackRecovery({
          ...request,
          ...session,
        });
        setPlaybackRecoveryError(null);
      })
      .catch(() => {
        if (cancelled) return;
        setPlaybackRecoveryError({
          ...request,
          message: "Unable to load playback session.",
        });
      })
      .finally(() => {
        if (cancelled) return;
        setPlaybackRequest((current) =>
          current?.scopeKey === request.scopeKey &&
          current.playbackId === request.playbackId &&
          current.revision === request.revision
            ? null
            : current,
        );
      });

    return () => {
      cancelled = true;
    };
  }, [activePlaybackRequest, getPlaybackSession, publicId]);

  useEffect(() => {
    setIsDownloading(false);
    setDownloadError(null);
  }, [publicId]);

  const flattenedComments = useMemo(() => {
    if (!comments) return [] as Array<{ _id: string; timestampSeconds: number; resolved: boolean }>;

    const markers: Array<{ _id: string; timestampSeconds: number; resolved: boolean }> = [];
    for (const comment of comments) {
      markers.push({
        _id: comment._id,
        timestampSeconds: comment.timestampSeconds,
        resolved: comment.resolved,
      });
      for (const reply of comment.replies) {
        markers.push({
          _id: reply._id,
          timestampSeconds: reply.timestampSeconds,
          resolved: reply.resolved,
        });
      }
    }
    return markers;
  }, [comments]);

  function seekToComment(timestampSeconds: number) {
    playerRef.current?.seekTo(timestampSeconds, { play: true });
  }

  const handleSubmitComment = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!commentText.trim() || isSubmittingComment) return;

    setIsSubmittingComment(true);
    setCommentError(null);
    try {
      await createComment({
        publicId,
        text: commentText.trim(),
        timestampSeconds: currentTime,
      });
      setCommentText("");
    } catch {
      setCommentError("Failed to post comment.");
    } finally {
      setIsSubmittingComment(false);
    }
  };

  const handleDownload = useCallback(async () => {
    if (isDownloading) return;

    setDownloadError(null);
    setIsDownloading(true);
    try {
      const result = await getDownloadUrl({ publicId });
      triggerDownload(result.url, result.filename);
    } catch (error) {
      console.error("Failed to prepare public download:", error);
      setDownloadError(
        error instanceof Error ? error.message : "Unable to prepare this download right now.",
      );
    } finally {
      setIsDownloading(false);
    }
  }, [getDownloadUrl, isDownloading, publicId]);

  if (videoData === undefined) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8]">
        <div className="text-[#888]">Loading...</div>
      </div>
    );
  }

  if (videoData?.processing) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center border-2 border-[#1a1a1a]">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-[#1a1a1a]/20 border-t-[#1a1a1a]" />
            </div>
            <CardTitle>Processing video</CardTitle>
            <CardDescription>
              {videoData.title ? `“${videoData.title}” is` : "This video is"} still processing and
              will be ready to watch shortly. This page updates automatically.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  if (!videoData?.video) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center border-2 border-[#dc2626] bg-[#dc2626]/10">
              <AlertCircle className="h-6 w-6 text-[#dc2626]" />
            </div>
            <CardTitle>Video unavailable</CardTitle>
            <CardDescription>
              This video is private, invalid, or no longer available.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link to="/" preload="intent" className="block">
              <Button variant="outline" className="w-full">
                Go to lawn
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  const video = videoData.video;

  return (
    <div className="flex h-[100dvh] flex-col bg-[#f0f0e8]">
      {/* Header */}
      <header className="flex flex-shrink-0 items-center justify-between gap-2 border-b-2 border-[#1a1a1a] bg-[#f0f0e8] px-3 py-2 sm:px-5 sm:py-3">
        <div className="flex min-w-0 items-center gap-2 sm:gap-4">
          <Link
            preload="intent"
            to="/"
            className="flex items-center gap-2 text-sm font-bold text-[#888] hover:text-[#1a1a1a] max-sm:min-h-11 max-sm:min-w-11"
          >
            lawn
          </Link>
          <div className="h-4 w-[2px] bg-[#1a1a1a]/20" />
          <h1 className="min-w-0 truncate text-base font-black sm:max-w-[300px]">{video.title}</h1>
        </div>
        <div className="flex shrink-0 items-center gap-2 text-xs text-[#888] sm:gap-3">
          {video.duration && (
            <>
              <span className="hidden text-[#ccc] sm:inline">·</span>
              <span className="hidden font-mono sm:inline">{formatDuration(video.duration)}</span>
            </>
          )}
          {versions && versions.length > 1 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="max-sm:size-11 max-sm:px-0"
                  aria-label={`Select version, currently v${video.versionNumber}`}
                >
                  <Layers3 className="h-4 w-4" />
                  <span className="hidden font-mono sm:inline">v{video.versionNumber}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-44">
                <DropdownMenuLabel>Versions</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuRadioGroup value={video.publicId}>
                  {versions.map((version) => (
                    <DropdownMenuRadioItem
                      key={version.publicId}
                      value={version.publicId}
                      onSelect={() => {
                        if (version.publicId !== video.publicId) {
                          void navigate({ to: watchPath(version.publicId) });
                        }
                      }}
                    >
                      <span className="font-mono font-bold">v{version.versionNumber}</span>
                      {version.isLatest && <span className="ml-2 text-xs text-[#888]">Latest</span>}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button
            variant="outline"
            size="sm"
            className="max-sm:size-11 max-sm:px-0"
            onClick={() => void handleDownload()}
            disabled={isDownloading}
            aria-label={isDownloading ? "Preparing download" : "Download video"}
          >
            <Download className="h-4 w-4" />
            <span className="hidden sm:inline">{isDownloading ? "Preparing..." : "Download"}</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="max-lg:h-11 max-lg:min-w-11 max-lg:px-2"
            onClick={toggleSidebarCollapsed}
            aria-label={sidebarCollapsed ? "Show discussion sidebar" : "Hide discussion sidebar"}
            aria-controls="public-discussion-sidebar"
            aria-expanded={!sidebarCollapsed}
          >
            <MessageSquare className="h-4 w-4 lg:hidden" aria-hidden="true" />
            {comments && comments.length > 0 && (
              <span className="text-xs lg:hidden">{comments.length}</span>
            )}
            {sidebarCollapsed ? (
              <PanelRightOpen className="hidden h-4 w-4 lg:block" aria-hidden="true" />
            ) : (
              <PanelRightClose className="hidden h-4 w-4 lg:block" aria-hidden="true" />
            )}
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row min-[30rem]:landscape:flex-row">
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-col overflow-hidden bg-black",
            sidebarCollapsed
              ? "flex-1"
              : "h-[min(56%,calc(56.25vw+5rem))] shrink-0 lg:h-auto lg:flex-1 min-[30rem]:landscape:h-auto min-[30rem]:landscape:flex-1",
          )}
        >
          {downloadError ? (
            <div
              role="alert"
              aria-live="assertive"
              aria-atomic="true"
              className="border-b border-[#dc2626]/40 bg-[#f8d7d7] px-5 py-3 text-sm text-[#7f1d1d]"
            >
              {downloadError}
            </div>
          ) : null}

          {playbackSource ? (
            <>
              {isLoadingPlayback || activePlaybackError ? (
                <div
                  className="flex flex-shrink-0 items-center justify-between gap-3 bg-[#2a2114] px-4 py-2 text-sm text-[#fff1d5]"
                  role="status"
                  aria-live="polite"
                >
                  <span>{isLoadingPlayback ? "Repairing playback…" : activePlaybackError}</span>
                  {activePlaybackError && !isLoadingPlayback ? (
                    <Button variant="outline" size="sm" onClick={requestPlaybackRecovery}>
                      Retry
                    </Button>
                  ) : null}
                </div>
              ) : null}
              <VideoPlayer
                ref={playerRef}
                src={playbackSource.url}
                sourceRevision={playbackSource.revision}
                poster={playbackSource.posterUrl}
                comments={flattenedComments}
                onTimeUpdate={setCurrentTime}
                onPlaybackIssue={handlePlaybackIssue}
                allowDownload={false}
                controlsBelow
              />
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center">
              <div className="flex flex-col items-center gap-3 text-white">
                <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-white/80" />
                <p className="text-sm font-medium text-white/85">
                  {activePlaybackError ??
                    (isLoadingPlayback ? "Loading stream..." : "Preparing stream...")}
                </p>
              </div>
            </div>
          )}
        </div>

        <aside
          id="public-discussion-sidebar"
          aria-labelledby="discussion-title"
          className={cn(
            "@container min-h-0 min-w-0 flex-1 flex-col overflow-y-auto border-t-2 border-[#1a1a1a] bg-[#f0f0e8]",
            "min-[30rem]:landscape:flex-none min-[30rem]:landscape:border-t-0 min-[30rem]:landscape:border-l-2 min-[30rem]:max-lg:landscape:w-[clamp(15rem,38vw,20rem)]",
            "lg:w-80 lg:flex-none lg:border-t-0 lg:border-l-2 xl:w-96",
            sidebarCollapsed ? "hidden" : "flex",
          )}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#1a1a1a]/10 px-3 py-2 lg:px-5 lg:py-4">
            <h2
              id="discussion-title"
              className="text-sm font-semibold tracking-tight text-[#1a1a1a]"
            >
              Discussion
            </h2>
            {comments && comments.length > 0 && (
              <span className="rounded-full bg-[#1a1a1a]/5 px-2 py-0.5 text-[11px] font-medium text-[#888]">
                {comments.length}{" "}
                <span className="hidden @min-[16rem]:inline">
                  {comments.length === 1 ? "comment" : "comments"}
                </span>
              </span>
            )}
          </div>

          <div className="min-h-24 flex-1 space-y-4 overflow-y-auto p-3 lg:p-4">
            {comments === undefined ? (
              <p className="text-sm text-[#888]">Loading comments...</p>
            ) : comments.length === 0 ? (
              <p className="text-sm text-[#888]">No comments yet.</p>
            ) : (
              <div className="space-y-3">
                {comments.map((comment) => (
                  <article key={comment._id} className="border-2 border-[#1a1a1a] bg-[#f0f0e8] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-sm font-bold wrap-anywhere text-[#1a1a1a]">
                        {comment.userName}
                      </div>
                      <button
                        type="button"
                        className="shrink-0 font-mono text-xs text-[#2d5a2d] hover:text-[#1a1a1a] max-lg:-my-2 max-lg:min-h-11 max-lg:min-w-11 max-lg:text-sm"
                        onClick={() => seekToComment(comment.timestampSeconds)}
                      >
                        {formatTimestamp(comment.timestampSeconds)}
                      </button>
                    </div>
                    <p className="mt-1 text-sm wrap-anywhere whitespace-pre-wrap text-[#1a1a1a]">
                      <CommentText text={comment.text} />
                    </p>
                    <p className="mt-1 text-[11px] text-[#888]">
                      {formatRelativeTime(comment._creationTime)}
                    </p>

                    {comment.replies.length > 0 ? (
                      <div className="mt-3 space-y-2 border-l-2 border-[#1a1a1a] pl-2 @min-[16rem]:ml-4 @min-[16rem]:pl-3">
                        {comment.replies.map((reply) => (
                          <div key={reply._id} className="text-sm">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-bold wrap-anywhere text-[#1a1a1a]">
                                {reply.userName}
                              </span>
                              <button
                                type="button"
                                className="shrink-0 font-mono text-xs text-[#2d5a2d] hover:text-[#1a1a1a] max-lg:-my-2 max-lg:min-h-11 max-lg:min-w-11 max-lg:text-sm"
                                onClick={() => seekToComment(reply.timestampSeconds)}
                              >
                                {formatTimestamp(reply.timestampSeconds)}
                              </button>
                            </div>
                            <p className="wrap-anywhere whitespace-pre-wrap text-[#1a1a1a]">
                              <CommentText text={reply.text} />
                            </p>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </article>
                ))}
              </div>
            )}
          </div>

          <div className="flex-shrink-0 border-t-2 border-[#1a1a1a] bg-[#f0f0e8] p-3 pb-[max(1rem,env(safe-area-inset-bottom))] lg:p-4">
            {isUserLoaded && user ? (
              <form onSubmit={handleSubmitComment} className="space-y-2">
                <div className="flex items-center gap-2 text-xs text-[#666]">
                  <Clock className="h-3.5 w-3.5" />
                  Comment at {formatTimestamp(currentTime)}
                </div>
                <Textarea
                  value={commentText}
                  onChange={(event) => setCommentText(event.target.value)}
                  placeholder="Leave a comment..."
                  className="min-h-16 text-base lg:min-h-[90px] lg:text-sm"
                />
                {commentError ? <p className="text-xs text-[#dc2626]">{commentError}</p> : null}
                <Button
                  type="submit"
                  size="sm"
                  disabled={!commentText.trim() || isSubmittingComment}
                  className="w-full max-lg:h-11"
                >
                  <MessageSquare className="mr-1.5 h-4 w-4" />
                  {isSubmittingComment ? "Posting..." : "Post comment"}
                </Button>
              </form>
            ) : (
              <a
                href={`/sign-in?redirect_url=${encodeURIComponent(`/watch/${publicId}`)}`}
                className="block"
              >
                <Button className="w-full max-lg:h-11 max-lg:px-2 max-lg:text-xs">
                  <MessageSquare className="mr-1.5 hidden h-4 w-4 @min-[16rem]:block" />
                  Sign in to comment
                </Button>
              </a>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
