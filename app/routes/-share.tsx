import { useAction, useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import { Link, useParams } from "@tanstack/react-router";
import { useUser } from "@clerk/tanstack-react-start";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { VideoPlayer, type VideoPlayerHandle } from "@/components/video-player/VideoPlayer";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { triggerDownload } from "@/lib/download";
import { cn, formatDuration, formatTimestamp, formatRelativeTime } from "@/lib/utils";
import { useVideoPresence } from "@/lib/useVideoPresence";
import { VideoWatchers } from "@/components/presence/VideoWatchers";
import { CommentText } from "@/components/comments/CommentText";
import {
  DiscussionSidebar,
  DiscussionToggle,
  useDiscussionSidebar,
} from "@/components/comments/DiscussionSidebar";
import {
  Lock,
  Video,
  AlertCircle,
  MessageSquare,
  Clock,
  Download,
  Hourglass,
  LoaderCircle,
  RotateCw,
  Send,
  X,
} from "lucide-react";
import {
  prefetchHlsRuntime,
  selectMuxPlaybackSource,
  type MuxPlaybackRecovery,
} from "@/lib/muxPlayback";
import { useShareData } from "./-share.data";

type PlaybackRecoveryRequest = {
  scopeKey: string;
  playbackId: string;
  revision: number;
};

type PlaybackRecoveryError = PlaybackRecoveryRequest & {
  message: string;
};

type GrantRequest = {
  shareToken: string;
  requestId: number;
};

function DownloadFailure({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  const titleRef = useRef<HTMLHeadingElement>(null);

  return (
    <div className="ml-auto flex shrink-0 items-center text-foreground">
      <Dialog>
        <DialogTrigger className="focus-ring flex h-11 flex-col items-center justify-center text-xs font-bold whitespace-nowrap hover:bg-[#dc2626]/10 sm:flex-row sm:gap-3 sm:text-sm lg:h-8">
          <span className="flex items-center gap-1 sm:gap-2">
            <AlertCircle className="size-4 text-(--destructive)" aria-hidden="true" />
            <span className="sm:hidden">Failed</span>
            <span className="hidden sm:inline">Download failed</span>
          </span>
          <span className="text-xs font-medium underline underline-offset-2">
            <span className="sm:hidden">
              Details<span className="sr-only"> for download</span>
            </span>
            <span className="hidden sm:inline">View details</span>
          </span>
        </DialogTrigger>
        <DialogContent
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            titleRef.current?.focus();
          }}
          className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] grid-rows-[auto_minmax(0,1fr)] gap-3 p-4 sm:p-6 [&>button:focus]:ring-(--accent)"
        >
          <DialogTitle ref={titleRef} tabIndex={-1} className="focus-ring mr-8 w-fit">
            Download failed
          </DialogTitle>
          <p
            tabIndex={0}
            className="focus-ring min-h-0 min-w-0 overflow-y-auto overscroll-contain text-sm wrap-anywhere whitespace-pre-wrap text-foreground"
          >
            {message}
          </p>
        </DialogContent>
      </Dialog>
      <button
        type="button"
        aria-label="Dismiss download error"
        onClick={onDismiss}
        className="focus-ring grid size-11 place-items-center hover:bg-[#e8e8e0] lg:ml-2 lg:size-8"
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}

export default function SharePage() {
  const params = useParams({ strict: false });
  const token = params.token as string;
  const { user, isLoaded: isUserLoaded } = useUser();

  const issueAccessGrant = useMutation(api.shareLinks.issueAccessGrant);
  const createComment = useMutation(api.comments.createForShareGrant);
  const getPlaybackSession = useAction(api.videoActions.getSharedPlaybackSession);
  const getDownloadUrl = useAction(api.videoActions.getSharedDownloadUrl);

  const [accessGrant, setAccessGrant] = useState<{
    shareToken: string;
    grantToken: string;
  } | null>(null);
  const grantToken = accessGrant?.shareToken === token ? accessGrant.grantToken : null;
  const [hasAttemptedAutoGrant, setHasAttemptedAutoGrant] = useState(false);
  const [grantError, setGrantError] = useState<{
    shareToken: string;
    message: string;
  } | null>(null);
  const activeGrantError = grantError?.shareToken === token ? grantError.message : null;
  const [passwordInput, setPasswordInput] = useState("");
  const [passwordError, setPasswordError] = useState(false);
  const [grantRequest, setGrantRequest] = useState<GrantRequest | null>(null);
  const [playbackRecovery, setPlaybackRecovery] = useState<MuxPlaybackRecovery | null>(null);
  const [playbackRequest, setPlaybackRequest] = useState<PlaybackRecoveryRequest | null>(null);
  const [playbackRecoveryError, setPlaybackRecoveryError] = useState<PlaybackRecoveryError | null>(
    null,
  );
  const [currentTime, setCurrentTime] = useState(0);
  const discussion = useDiscussionSidebar("share-discussion-sidebar");
  const [shortViewport, setShortViewport] = useState(false);
  const [commentText, setCommentText] = useState("");
  const [isSubmittingComment, setIsSubmittingComment] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const downloadButtonRef = useRef<HTMLButtonElement>(null);
  const [titleTruncated, setTitleTruncated] = useState(false);
  const playerRef = useRef<VideoPlayerHandle | null>(null);
  const playerContainerRef = useRef<HTMLDivElement>(null);
  const grantRequestIdRef = useRef(0);
  const activeGrantRequestRef = useRef<GrantRequest | null>(null);
  const isRequestingGrant = grantRequest?.shareToken === token;

  // On short screens, fit the frame and its controls above the video details.
  useLayoutEffect(() => {
    const media = window.matchMedia("(orientation: landscape) and (max-height: 36rem)");
    const update = () => setShortViewport(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    setIsDownloading(false);
    setDownloadError(null);
  }, [token]);

  const { shareInfo, videoData, comments } = useShareData({ token, grantToken });

  const measureHeaderTitle = useCallback(
    (text: HTMLSpanElement | null) => {
      const heading = text?.parentElement;
      if (!text || !heading) return;

      const measure = () => {
        const textWidth = text.getBoundingClientRect().width;
        setTitleTruncated(textWidth > heading.getBoundingClientRect().width);
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(heading);
      // ResizeObserver doesn't report size changes for inline text.
      document.fonts.addEventListener("loadingdone", measure);
      return () => {
        observer.disconnect();
        document.fonts.removeEventListener("loadingdone", measure);
      };
    },
    [videoData?.video?.title, downloadError, isDownloading],
  );

  const muxPlaybackId = grantToken ? (videoData?.video?.muxPlaybackId ?? null) : null;
  const playbackSource = selectMuxPlaybackSource({
    scopeKey: token,
    playbackId: muxPlaybackId,
    recovery: playbackRecovery,
  });
  const activePlaybackRequest =
    playbackRequest?.scopeKey === token && playbackRequest.playbackId === muxPlaybackId
      ? playbackRequest
      : null;
  const activePlaybackError =
    playbackRecoveryError?.scopeKey === token && playbackRecoveryError.playbackId === muxPlaybackId
      ? playbackRecoveryError.message
      : null;
  const isLoadingPlayback = activePlaybackRequest !== null;
  const canTrackPresence = Boolean(playbackSource && videoData?.video?._id);
  const { watchers } = useVideoPresence({
    videoId: videoData?.video?._id,
    enabled: canTrackPresence,
    shareToken: token,
  });

  useEffect(() => {
    if (!muxPlaybackId) return;
    prefetchHlsRuntime();
  }, [muxPlaybackId]);

  useEffect(() => {
    grantRequestIdRef.current += 1;
    activeGrantRequestRef.current = null;
    setGrantRequest(null);
    setAccessGrant(null);
    setHasAttemptedAutoGrant(false);
    setGrantError(null);
    setPasswordInput("");
    setPasswordError(false);
  }, [token]);

  const acquireGrant = useCallback(
    (password?: string) => {
      if (activeGrantRequestRef.current?.shareToken === token) return null;

      const request = {
        shareToken: token,
        requestId: ++grantRequestIdRef.current,
      };
      activeGrantRequestRef.current = request;
      setGrantRequest(request);
      setGrantError(null);
      setPasswordError(false);

      const isCurrentRequest = () =>
        activeGrantRequestRef.current?.requestId === request.requestId &&
        activeGrantRequestRef.current.shareToken === request.shareToken;

      return issueAccessGrant({ token, password })
        .then((result) => {
          if (!isCurrentRequest()) return false;
          if (result.ok && result.grantToken) {
            setAccessGrant({ shareToken: token, grantToken: result.grantToken });
            return true;
          }

          if (password) {
            setPasswordError(true);
          } else {
            setGrantError({
              shareToken: token,
              message: "Unable to open this shared video. Please try again.",
            });
          }
          return false;
        })
        .catch(() => {
          if (isCurrentRequest()) {
            if (password) {
              setPasswordError(true);
            } else {
              setGrantError({
                shareToken: token,
                message: "Unable to open this shared video. Please try again.",
              });
            }
          }
          return false;
        })
        .finally(() => {
          if (!isCurrentRequest()) return;
          activeGrantRequestRef.current = null;
          setGrantRequest(null);
        });
    },
    [issueAccessGrant, token],
  );

  useEffect(() => {
    if (!shareInfo || grantToken) return;
    if (shareInfo.status !== "ok" || hasAttemptedAutoGrant) return;

    const request = acquireGrant();
    if (!request) return;
    setHasAttemptedAutoGrant(true);
    void request;
  }, [acquireGrant, grantToken, hasAttemptedAutoGrant, shareInfo]);

  const requestPlaybackRecovery = useCallback(() => {
    if (!grantToken || !muxPlaybackId) return;
    setPlaybackRecoveryError(null);
    setPlaybackRequest((request) => {
      if (request?.scopeKey === token && request.playbackId === muxPlaybackId) {
        return request;
      }
      return {
        scopeKey: token,
        playbackId: muxPlaybackId,
        revision: (playbackSource?.revision ?? 0) + 1,
      };
    });
  }, [grantToken, muxPlaybackId, playbackSource?.revision, token]);

  const handlePlaybackIssue = useCallback(() => {
    if (!muxPlaybackId || !playbackSource || activePlaybackRequest) return;
    if (playbackSource.revision > 0) {
      setPlaybackRecoveryError({
        scopeKey: token,
        playbackId: muxPlaybackId,
        revision: playbackSource.revision,
        message: "Unable to load the stream.",
      });
      return;
    }
    requestPlaybackRecovery();
  }, [activePlaybackRequest, muxPlaybackId, playbackSource, requestPlaybackRecovery, token]);

  useEffect(() => {
    if (!grantToken || !activePlaybackRequest) return;

    let cancelled = false;
    const request = activePlaybackRequest;

    void getPlaybackSession({ grantToken })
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
  }, [activePlaybackRequest, getPlaybackSession, grantToken]);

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
    playerContainerRef.current?.scrollIntoView({ block: "nearest" });
  }

  const handleSubmitComment = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!grantToken || !commentText.trim() || isSubmittingComment) return;

    setIsSubmittingComment(true);
    setCommentError(null);
    try {
      await createComment({
        grantToken,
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
    if (!grantToken || isDownloading) return;

    setIsDownloading(true);
    try {
      const result = await getDownloadUrl({ grantToken });
      triggerDownload(result.url, result.filename);
      setDownloadError(null);
    } catch (error) {
      console.error("Failed to prepare shared download:", error);
      setDownloadError(
        error instanceof Error && error.message.trim()
          ? error.message
          : "Unable to prepare this download right now.",
      );
    } finally {
      setIsDownloading(false);
    }
  }, [getDownloadUrl, grantToken, isDownloading]);

  const isBootstrappingShare =
    shareInfo === undefined ||
    (shareInfo?.status === "ok" &&
      ((!grantToken && (!hasAttemptedAutoGrant || isRequestingGrant)) ||
        (Boolean(grantToken) && videoData === undefined)));

  if (isBootstrappingShare) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8]">
        <div className="text-[#888]">Opening shared video...</div>
      </div>
    );
  }

  if (shareInfo.status === "missing" || shareInfo.status === "expired") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center border-2 border-[#dc2626] bg-[#dc2626]/10">
              <AlertCircle className="h-6 w-6 text-[#dc2626]" />
            </div>
            <CardTitle>Link expired or invalid</CardTitle>
            <CardDescription>
              This share link is no longer valid. Please ask the video owner for a new link.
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

  if (shareInfo.status === "requiresPassword" && !grantToken) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center border-2 border-[#1a1a1a] bg-[#e8e8e0]">
              <Lock className="h-6 w-6 text-[#888]" />
            </div>
            <CardTitle>Password required</CardTitle>
            <CardDescription>
              This video is password protected. Enter the password to view.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={async (event) => {
                event.preventDefault();
                await acquireGrant(passwordInput);
              }}
              className="space-y-4"
            >
              <Input
                type="password"
                placeholder="Enter password"
                value={passwordInput}
                onChange={(event) => setPasswordInput(event.target.value)}
                autoFocus
              />
              {passwordError && <p className="text-sm text-[#dc2626]">Incorrect password</p>}
              <Button
                type="submit"
                className="w-full"
                disabled={!passwordInput || isRequestingGrant}
              >
                {isRequestingGrant ? "Verifying..." : "View video"}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (shareInfo.status === "ok" && !grantToken && activeGrantError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center border-2 border-[#dc2626] bg-[#dc2626]/10">
              <AlertCircle className="h-6 w-6 text-[#dc2626]" />
            </div>
            <CardTitle>Couldn&apos;t open shared video</CardTitle>
            <CardDescription>{activeGrantError}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              className="w-full"
              disabled={isRequestingGrant}
              onClick={() => void acquireGrant()}
            >
              {isRequestingGrant ? "Retrying..." : "Try again"}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!videoData?.video) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center border-2 border-[#1a1a1a] bg-[#e8e8e0]">
              <Video className="h-6 w-6 text-[#888]" />
            </div>
            <CardTitle>Video not available</CardTitle>
            <CardDescription>This video is not available or is still processing.</CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const video = videoData.video;
  const playerFirst = shortViewport || discussion.stacked;

  const videoDetails = (
    <div
      className={cn(
        "wrap-anywhere",
        discussion.stacked ? "space-y-1 pt-2 text-sm" : shortViewport && "order-1 px-3",
      )}
    >
      {!discussion.stacked && (
        <h1 className="text-xl font-black text-[#1a1a1a] sm:text-2xl">{video.title}</h1>
      )}
      {discussion.stacked && titleTruncated && (
        <p aria-hidden="true" className="font-black text-[#1a1a1a]">
          {video.title}
        </p>
      )}
      {video.description && <p className="mt-1 text-[#888]">{video.description}</p>}
      <div
        className={cn(
          "flex flex-wrap items-center text-[#888]",
          discussion.stacked ? "gap-2 text-xs" : "mt-2 gap-3 text-sm sm:gap-4",
        )}
      >
        {video.duration && <span className="font-mono">{formatDuration(video.duration)}</span>}
        {comments && (
          <span>
            {comments.length} {comments.length === 1 ? "thread" : "threads"}
          </span>
        )}
        <VideoWatchers watchers={watchers} className="ml-auto" />
      </div>
    </div>
  );

  const footer = (
    <footer className="order-last border-t-2 border-[#1a1a1a] px-6 py-4">
      <div className="mx-auto max-w-6xl text-center text-sm text-[#888]">
        Shared via{" "}
        <Link to="/" preload="intent" className="font-bold text-[#1a1a1a] hover:text-[#2d5a2d]">
          lawn
        </Link>
      </div>
    </footer>
  );

  return (
    <div className="flex h-dvh flex-col bg-[#f0f0e8]">
      <header className="shrink-0 border-b-2 border-[#1a1a1a] bg-[#f0f0e8] px-3 py-2 sm:px-6 lg:py-4">
        <span role="alert" className="sr-only">
          {downloadError && !isDownloading && "Download failed. View details or retry."}
        </span>
        <div
          className={cn(
            "mx-auto flex max-w-6xl items-center gap-3",
            downloadError && "max-sm:gap-1",
          )}
        >
          <Link
            preload="intent"
            to="/"
            className="focus-ring flex shrink-0 items-center gap-2 text-sm font-bold text-[#888] hover:text-[#1a1a1a] max-sm:min-h-11 max-sm:min-w-11"
          >
            lawn
          </Link>
          {discussion.stacked && (
            <h1 className={cn("min-w-0 truncate font-black", downloadError && "max-sm:text-sm")}>
              <span ref={measureHeaderTitle}>{video.title}</span>
            </h1>
          )}
          {downloadError && (
            <DownloadFailure
              message={downloadError}
              onDismiss={() => {
                setDownloadError(null);
                downloadButtonRef.current?.focus();
              }}
            />
          )}
          <Button
            ref={downloadButtonRef}
            variant="outline"
            size="sm"
            className={cn(
              "focus-ring shrink-0 max-lg:h-11",
              downloadError ? "max-sm:w-11 max-sm:px-0" : "ml-auto aria-disabled:opacity-50",
            )}
            aria-label={downloadError ? "Retry download" : undefined}
            aria-disabled={!grantToken || isDownloading}
            aria-busy={isDownloading}
            onClick={() => void handleDownload()}
          >
            {downloadError ? (
              <>
                {isDownloading ? (
                  <>
                    <Hourglass aria-hidden="true" className="motion-safe:hidden" />
                    <LoaderCircle
                      aria-hidden="true"
                      className="hidden motion-safe:block motion-safe:animate-spin"
                    />
                  </>
                ) : (
                  <RotateCw aria-hidden="true" />
                )}
                <span className="hidden sm:inline">Retry</span>
              </>
            ) : (
              <>
                <Download aria-hidden="true" />
                {isDownloading ? "Preparing..." : "Download"}
              </>
            )}
          </Button>
          <DiscussionToggle discussion={discussion} count={comments?.length} />
        </div>
      </header>

      <main className={cn(discussion.layoutClassName, "mx-auto w-full max-w-6xl")}>
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col",
            !discussion.stacked && "gap-4 overflow-y-auto sm:gap-6",
            !playerFirst && "p-3 sm:p-6",
          )}
        >
          {!discussion.stacked && videoDetails}

          <div
            ref={playerContainerRef}
            className={cn(
              "shrink-0 overflow-hidden border-y-2 border-[#1a1a1a] sm:border-x-2",
              playerFirst ? "flex h-full flex-col" : "max-sm:-mx-3",
            )}
          >
            {playbackSource ? (
              <>
                {isLoadingPlayback || activePlaybackError ? (
                  <div
                    className="flex items-center justify-between gap-3 bg-[#2a2114] px-4 py-2 text-sm text-[#fff1d5]"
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
                  controlsBelow={playerFirst}
                />
              </>
            ) : (
              <div className="relative aspect-video flex-1 overflow-hidden rounded-xl border border-zinc-800/80 bg-black shadow-[0_10px_40px_rgba(0,0,0,0.45)]">
                {video.thumbnailUrl?.startsWith("http") ? (
                  <img
                    src={video.thumbnailUrl}
                    alt={`${video.title} thumbnail`}
                    className="h-full w-full object-cover blur-[4px]"
                  />
                ) : null}
                <div className="absolute inset-0 bg-black/45" />
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-white">
                  <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-white/80" />
                  <p className="text-sm font-medium text-white/85">
                    {activePlaybackError ??
                      (isLoadingPlayback ? "Loading stream..." : "Preparing stream...")}
                  </p>
                </div>
              </div>
            )}
          </div>

          {!discussion.stacked && footer}
        </div>

        <DiscussionSidebar
          discussion={discussion}
          className="[container-type:size] overflow-y-auto bg-[#e8e8e0] lg:w-80 xl:w-96"
        >
          <div
            className={cn(
              "space-y-4 px-3 @xs:px-4 [@container(max-height:26rem)]:space-y-2",
              discussion.stacked ? "pb-[max(1rem,env(safe-area-inset-bottom))]" : "pb-4",
            )}
          >
            {discussion.stacked && videoDetails}
            <div className="sticky top-0 z-10 flex items-center gap-2 bg-[#e8e8e0] py-2">
              <h2 id="discussion-title" className="font-black text-[#1a1a1a]">
                Comments
              </h2>
              <span className="ml-auto font-mono text-xs text-[#888]">
                {formatTimestamp(currentTime)}
              </span>
            </div>

            {isUserLoaded && user ? (
              <form
                onSubmit={handleSubmitComment}
                className="grid grid-cols-1 items-center gap-2 [@container(max-height:26rem)]:grid-cols-[minmax(0,1fr)_auto]"
              >
                <label
                  htmlFor="share-comment"
                  className="flex items-center gap-2 text-xs text-[#666] [@container(max-height:26rem)]:sr-only"
                >
                  <Clock className="h-3.5 w-3.5" />
                  Comment at {formatTimestamp(currentTime)}
                </label>
                <Textarea
                  id="share-comment"
                  value={commentText}
                  onChange={(event) => setCommentText(event.target.value)}
                  placeholder="Leave a comment..."
                  className="min-h-[90px] min-w-0 max-lg:text-base [@container(max-height:26rem)]:min-h-0 [@container(max-height:26rem)]:p-2 [@container(max-height:26rem)]:leading-5"
                />
                <Button
                  type="submit"
                  className="max-w-full justify-self-start @max-xs:px-2 @max-xs:text-xs [@container(max-height:26rem)]:size-11 [@container(max-height:26rem)]:px-0"
                  disabled={!commentText.trim() || isSubmittingComment}
                >
                  <Send
                    aria-hidden="true"
                    className="hidden [@container(max-height:26rem)]:block"
                  />
                  <MessageSquare className="mr-1.5 h-4 w-4 [@container(max-height:26rem)]:hidden" />
                  <span className="[@container(max-height:26rem)]:sr-only">
                    {isSubmittingComment ? "Posting..." : "Post comment"}
                  </span>
                </Button>
                {commentError ? (
                  <p className="col-span-full text-xs text-[#dc2626]">{commentError}</p>
                ) : null}
              </form>
            ) : (
              <Button
                asChild
                className="h-auto min-h-11 max-w-full text-center whitespace-normal @max-xs:px-2 @max-xs:text-xs"
              >
                <a href={`/sign-in?redirect_url=${encodeURIComponent(`/share/${token}`)}`}>
                  <MessageSquare className="h-4 w-4" />
                  Sign in to comment
                </a>
              </Button>
            )}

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
                      <div className="mt-3 ml-4 space-y-2 border-l-2 border-[#1a1a1a] pl-3">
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
            {discussion.stacked && footer}
          </div>
        </DiscussionSidebar>
      </main>
    </div>
  );
}
