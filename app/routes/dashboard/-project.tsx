import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefCallback,
} from "react";
import { DropZone } from "@/components/upload/DropZone";
import { UploadButton } from "@/components/upload/UploadButton";
import { formatDuration, formatRelativeTime } from "@/lib/utils";
import { canDownloadOriginal } from "@convex/originalFile";
import { VideoThumbnail } from "@/components/upload/VideoThumbnail";
import { triggerDownload } from "@/lib/download";
import {
  Play,
  MoreVertical,
  Trash2,
  Link as LinkIcon,
  ClipboardType,
  Grid3X3,
  LayoutList,
  Download,
  MessageSquare,
  Eye,
  FolderPlus,
  FolderInput,
  Check,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Id } from "@convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { projectPath, teamHomePath, videoPath, watchPath } from "@/lib/routes";
import { copyTextToClipboard, formatLinkWithTitle } from "@/lib/clipboard";
import { ProjectCard } from "@/components/projects/ProjectCard";
import { MoveProjectDialog } from "@/components/projects/MoveProjectDialog";
import { MoveVideoDialog, type MoveVideoTarget } from "@/components/videos/MoveVideoDialog";
import { VideoSelectionBar } from "@/components/videos/VideoSelectionBar";
import { useVideoSelection } from "@/lib/videoSelection";
import { useBulkVideoActions } from "@/lib/useBulkVideoActions";
import { useMoveActions } from "@/lib/dnd/useMoveActions";
import { useDraggableCard } from "@/lib/dnd/useDraggableCard";
import type { DragPayload } from "@/lib/dnd/payload";
import { prefetchHlsRuntime, prefetchMuxPlaybackManifest } from "@/lib/muxPlayback";
import { useRoutePrewarmIntent } from "@/lib/useRoutePrewarmIntent";
import {
  VideoWorkflowStatusControl,
  type VideoWorkflowStatus,
} from "@/components/videos/VideoWorkflowStatusControl";
import { useProjectData } from "./-project.data";
import { prewarmTeam } from "./-team.data";
import { prewarmVideo } from "./-video.data";
import { useDashboardUploadContext } from "@/lib/dashboardUploadContext";
import { useRegisterPaletteCommands, type PaletteCommand } from "@/lib/commandPalette";
import { DashboardHeader } from "@/components/DashboardHeader";
import { createRequestEpoch } from "@/lib/requestEpoch";
import { DashboardSortControl } from "@/components/DashboardSortControl";
import { SegmentedControl } from "@/components/SegmentedControl";
import { ExpandableTitle } from "@/components/ExpandableTitle";
import { sortDashboardItems } from "@/lib/dashboardSort";
import { useDashboardSort } from "@/lib/useDashboardSort";

const viewModeOptions = [
  { value: "grid", label: "Grid view", Icon: Grid3X3 },
  { value: "list", label: "List view", Icon: LayoutList },
] as const;
type ViewMode = (typeof viewModeOptions)[number]["value"];
const PROJECT_PRESENCE_VIDEO_LIMIT = 40;
const PROJECT_PRESENCE_ROOT_MARGIN_PX = 480;
const PROJECT_THUMBNAIL_WIDTH_PX = 640;
const EAGER_THUMBNAIL_COUNT = 5;

type ShareToastState = {
  tone: "success" | "error";
  message: string;
  url?: string;
};

type ProjectPresenceCandidate = {
  videoId: Id<"videos">;
  top: number;
  bottom: number;
};

type ProjectPresenceSelection = {
  scopeKey?: string;
  videoIds: Id<"videos">[];
};

function sameVideoIds(left: readonly Id<"videos">[], right: readonly Id<"videos">[]) {
  return left.length === right.length && left.every((videoId, index) => videoId === right[index]);
}

export function selectProjectPresenceVideoIds(
  candidates: readonly ProjectPresenceCandidate[],
  viewport: { top: number; bottom: number },
  limit = PROJECT_PRESENCE_VIDEO_LIMIT,
) {
  const nearestByVideoId = new Map<Id<"videos">, ProjectPresenceCandidate & { distance: number }>();

  for (const candidate of candidates) {
    if (!Number.isFinite(candidate.top) || !Number.isFinite(candidate.bottom)) continue;

    const distance =
      candidate.bottom < viewport.top
        ? viewport.top - candidate.bottom
        : candidate.top > viewport.bottom
          ? candidate.top - viewport.bottom
          : 0;
    const previous = nearestByVideoId.get(candidate.videoId);
    if (
      !previous ||
      distance < previous.distance ||
      (distance === previous.distance && candidate.top < previous.top)
    ) {
      nearestByVideoId.set(candidate.videoId, { ...candidate, distance });
    }
  }

  const selected = [...nearestByVideoId.values()]
    .sort(
      (left, right) =>
        left.distance - right.distance ||
        left.top - right.top ||
        String(left.videoId).localeCompare(String(right.videoId)),
    )
    .slice(0, Math.max(0, Math.floor(limit)))
    .map(({ videoId }) => videoId);

  // Convex query arguments are value-sensitive. Keep the same selected set in
  // a canonical order so layout-only changes do not restart the subscription.
  return selected.sort((left, right) => String(left).localeCompare(String(right)));
}

function useProjectPresenceViewport(
  scopeKey: string | undefined,
  trackedVideoIds: readonly Id<"videos">[],
  layoutKey: string,
) {
  const [rootElement, setRootElement] = useState<HTMLDivElement | null>(null);
  const [selection, setSelection] = useState<ProjectPresenceSelection>({ videoIds: [] });
  const scopeKeyRef = useRef(scopeKey);
  const nodesByVideoIdRef = useRef(new Map<Id<"videos">, HTMLDivElement>());
  const videoIdsByNodeRef = useRef(new WeakMap<Element, Id<"videos">>());
  const nearbyVideoIdsRef = useRef(new Set<Id<"videos">>());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const recomputeSelectionRef = useRef<() => void>(() => {});
  const refCallbacksByVideoIdRef = useRef(new Map<Id<"videos">, RefCallback<HTMLDivElement>>());

  const recomputeSelection = useCallback(() => {
    const currentScopeKey = scopeKeyRef.current;
    const root = rootElement;
    let videoIds: Id<"videos">[] = [];

    if (currentScopeKey && root) {
      const rootBounds = root.getBoundingClientRect();
      const candidates = [...nearbyVideoIdsRef.current].flatMap((videoId) => {
        const node = nodesByVideoIdRef.current.get(videoId);
        if (!node?.isConnected) return [];
        const bounds = node.getBoundingClientRect();
        return [{ videoId, top: bounds.top, bottom: bounds.bottom }];
      });
      videoIds = selectProjectPresenceVideoIds(candidates, rootBounds);
    }

    setSelection((current) =>
      current.scopeKey === currentScopeKey && sameVideoIds(current.videoIds, videoIds)
        ? current
        : { scopeKey: currentScopeKey, videoIds },
    );
  }, [rootElement]);

  const scheduleSelection = useCallback(() => {
    if (typeof window === "undefined" || animationFrameRef.current !== null) return;
    animationFrameRef.current = window.requestAnimationFrame(() => {
      animationFrameRef.current = null;
      recomputeSelectionRef.current();
    });
  }, []);

  useEffect(() => {
    scopeKeyRef.current = scopeKey;
    recomputeSelectionRef.current = recomputeSelection;
    scheduleSelection();
  }, [recomputeSelection, scheduleSelection, scopeKey]);

  useEffect(() => {
    nearbyVideoIdsRef.current.clear();

    if (!rootElement || !scopeKey || typeof IntersectionObserver === "undefined") {
      scheduleSelection();
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const videoId = videoIdsByNodeRef.current.get(entry.target);
          if (!videoId || nodesByVideoIdRef.current.get(videoId) !== entry.target) continue;

          if (entry.isIntersecting) {
            nearbyVideoIdsRef.current.add(videoId);
          } else {
            nearbyVideoIdsRef.current.delete(videoId);
          }
        }
        scheduleSelection();
      },
      {
        root: rootElement,
        rootMargin: `${PROJECT_PRESENCE_ROOT_MARGIN_PX}px 0px`,
      },
    );
    observerRef.current = observer;

    for (const node of nodesByVideoIdRef.current.values()) {
      observer.observe(node);
    }

    const handleViewportChange = () => scheduleSelection();
    rootElement.addEventListener("scroll", handleViewportChange, { passive: true });
    window.addEventListener("resize", handleViewportChange);

    return () => {
      rootElement.removeEventListener("scroll", handleViewportChange);
      window.removeEventListener("resize", handleViewportChange);
      observer.disconnect();
      if (observerRef.current === observer) observerRef.current = null;
      nearbyVideoIdsRef.current.clear();
    };
  }, [rootElement, scheduleSelection, scopeKey]);

  useEffect(() => {
    const tracked = new Set(trackedVideoIds);

    for (const [videoId, node] of nodesByVideoIdRef.current) {
      if (tracked.has(videoId)) continue;
      observerRef.current?.unobserve(node);
      nodesByVideoIdRef.current.delete(videoId);
      nearbyVideoIdsRef.current.delete(videoId);
    }
    for (const videoId of refCallbacksByVideoIdRef.current.keys()) {
      if (!tracked.has(videoId)) {
        refCallbacksByVideoIdRef.current.delete(videoId);
      }
    }

    scheduleSelection();
  }, [scheduleSelection, trackedVideoIds]);

  useEffect(() => {
    scheduleSelection();
  }, [layoutKey, scheduleSelection]);

  useEffect(
    () => () => {
      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current);
      }
      observerRef.current?.disconnect();
      nodesByVideoIdRef.current.clear();
      nearbyVideoIdsRef.current.clear();
      refCallbacksByVideoIdRef.current.clear();
    },
    [],
  );

  const getVideoPresenceRef = useCallback(
    (videoId: Id<"videos">) => {
      const existingCallback = refCallbacksByVideoIdRef.current.get(videoId);
      if (existingCallback) return existingCallback;

      const callback: RefCallback<HTMLDivElement> = (node) => {
        const previousNode = nodesByVideoIdRef.current.get(videoId);
        if (previousNode === node) return;

        if (previousNode) {
          observerRef.current?.unobserve(previousNode);
          videoIdsByNodeRef.current.delete(previousNode);
          nearbyVideoIdsRef.current.delete(videoId);
        }

        if (node) {
          nodesByVideoIdRef.current.set(videoId, node);
          videoIdsByNodeRef.current.set(node, videoId);
          observerRef.current?.observe(node);
        } else {
          nodesByVideoIdRef.current.delete(videoId);
        }
        scheduleSelection();
      };
      refCallbacksByVideoIdRef.current.set(videoId, callback);
      return callback;
    },
    [scheduleSelection],
  );

  return {
    presenceRootRef: setRootElement,
    getVideoPresenceRef,
    presenceVideoIds: selection.scopeKey === scopeKey ? selection.videoIds : [],
  };
}

export function getProjectThumbnailUrl(thumbnailUrl?: string) {
  if (!thumbnailUrl?.startsWith("http")) return undefined;

  try {
    const url = new URL(thumbnailUrl);
    if (url.hostname !== "image.mux.com") return thumbnailUrl;
    if (url.searchParams.has("token")) return thumbnailUrl;

    url.searchParams.set("width", String(PROJECT_THUMBNAIL_WIDTH_PX));
    return url.toString();
  } catch {
    return undefined;
  }
}

type VideoIntentTargetProps = {
  className: string;
  teamSlug: string;
  projectId: Id<"projects">;
  videoId: Id<"videos">;
  muxPlaybackId?: string;
  onOpen: () => void;
  /** Shift-click selects instead of opening when provided. */
  onShiftSelect?: () => void;
  children: ReactNode;
  dragPayload: DragPayload;
  dragDisabled?: boolean;
  presenceRef?: RefCallback<HTMLDivElement>;
};

function VideoIntentTarget({
  className,
  teamSlug,
  projectId,
  videoId,
  muxPlaybackId,
  onOpen,
  onShiftSelect,
  children,
  dragPayload,
  dragDisabled,
  presenceRef,
}: VideoIntentTargetProps) {
  const convex = useConvex();
  const prewarmIntentHandlers = useRoutePrewarmIntent(() => {
    prewarmVideo(convex, {
      teamSlug,
      projectId,
      videoId,
    });
    if (muxPlaybackId) {
      prefetchHlsRuntime();
      prefetchMuxPlaybackManifest(muxPlaybackId);
    }
  });
  const { ref: dragRef, isDragging } = useDraggableCard<HTMLDivElement>({
    payload: dragPayload,
    disabled: dragDisabled,
  });
  const targetRef = useCallback(
    (node: HTMLDivElement | null) => {
      dragRef.current = node;
      presenceRef?.(node);
    },
    [dragRef, presenceRef],
  );

  return (
    <div
      ref={targetRef}
      className={cn("relative", className, isDragging && "opacity-50")}
      onClick={(event) => (event.shiftKey && onShiftSelect ? onShiftSelect() : onOpen())}
      onMouseDown={(event) => {
        // Keep shift-click selection from also selecting page text.
        if (event.shiftKey && onShiftSelect) event.preventDefault();
      }}
      {...prewarmIntentHandlers}
    >
      <button
        type="button"
        className="pointer-events-none absolute inset-0 z-20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2d5a2d]"
        aria-label={dragPayload.kind === "video" ? `Open video ${dragPayload.title}` : "Open video"}
        onClick={(event) => {
          event.stopPropagation();
          if (event.shiftKey && onShiftSelect) onShiftSelect();
          else onOpen();
        }}
      />
      {children}
    </div>
  );
}

function SelectionCheckbox({
  checked,
  visible,
  label,
  onToggle,
  className,
}: {
  checked: boolean;
  /** Always shown (selection mode); otherwise revealed on hover/focus. */
  visible: boolean;
  label: string;
  onToggle: (extendRange: boolean) => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      data-no-drag
      className={cn(
        "z-30 inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center border-2 transition-opacity",
        checked
          ? "border-[#2d5a2d] bg-[#2d5a2d] text-[#f0f0e8]"
          : "border-white bg-black/40 text-transparent hover:bg-black/60",
        visible || checked
          ? "opacity-100"
          : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
        className,
      )}
      onMouseDown={(event) => {
        if (event.shiftKey) event.preventDefault();
      }}
      onClick={(event) => {
        event.stopPropagation();
        onToggle(event.shiftKey);
      }}
    >
      <Check className="h-4 w-4" strokeWidth={3} aria-hidden="true" />
    </button>
  );
}

export default function ProjectPage({
  teamSlug,
  projectId,
}: {
  teamSlug: string;
  projectId: Id<"projects">;
}) {
  const navigate = useNavigate({});
  const pathname = useLocation().pathname;
  const convex = useConvex();
  const [sort, setSort] = useDashboardSort();
  const [viewMode, setViewMode] = useState<ViewMode>("grid");

  const {
    context,
    resolvedProjectId,
    resolvedTeamSlug,
    project,
    videos,
    videosStatus,
    videosSortPending,
    loadMoreVideos,
    childFolders,
    breadcrumb,
  } = useProjectData({ teamSlug, projectId, sort });
  const presenceCandidateVideoIds = useMemo(
    () => videos?.map((video) => video._id) ?? [],
    [videos],
  );
  const presenceLayoutKey = useMemo(
    () => `${viewMode}:${sort}:${presenceCandidateVideoIds.join(",")}`,
    [presenceCandidateVideoIds, sort, viewMode],
  );
  const { presenceRootRef, getVideoPresenceRef, presenceVideoIds } = useProjectPresenceViewport(
    resolvedProjectId,
    presenceCandidateVideoIds,
    presenceLayoutKey,
  );
  const presenceVideoIdSet = useMemo(() => new Set(presenceVideoIds), [presenceVideoIds]);
  const thumbnailUrls = useMemo(
    () => new Map(videos?.map((video) => [video._id, getProjectThumbnailUrl(video.thumbnailUrl)])),
    [videos],
  );
  const projectPresenceCounts = useQuery(
    api.videoPresence.listProjectOnlineCounts,
    resolvedProjectId && presenceVideoIds.length > 0
      ? { projectId: resolvedProjectId, videoIds: presenceVideoIds }
      : "skip",
  );
  const {
    requestUpload,
    thumbnails: localThumbnails,
    releaseThumbnail,
  } = useDashboardUploadContext();
  const deleteVideo = useMutation(api.videos.removeStack);
  const updateVideoWorkflowStatus = useMutation(api.videos.updateWorkflowStatus);
  const getDownloadUrl = useAction(api.videoActions.getDownloadUrl);
  const createFolder = useMutation(api.projects.create);
  const deleteFolder = useMutation(api.projects.remove);

  const teamId = context?.team?._id;
  const { moveFromDrop } = useMoveActions();

  const [shareToast, setShareToast] = useState<ShareToastState | null>(null);
  const shareToastTimeoutRef = useRef<number | null>(null);
  const shareRequestEpochRef = useRef(createRequestEpoch());
  const sharePendingRef = useRef(false);
  const [sharePending, setSharePending] = useState(false);
  const [createFolderOpen, setCreateFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [moveTarget, setMoveTarget] = useState<{
    _id: Id<"projects">;
    name: string;
  } | null>(null);
  const [moveVideoTargets, setMoveVideoTargets] = useState<MoveVideoTarget[]>([]);
  const selection = useVideoSelection(presenceCandidateVideoIds, resolvedProjectId);
  const { deleteVideos, setWorkflowStatus } = useBulkVideoActions();
  const [dndError, setDndError] = useState<string | null>(null);
  const sortedChildFolders = useMemo(
    () => sortDashboardItems(childFolders ?? [], sort),
    [childFolders, sort],
  );

  const handleDropMove = (payload: DragPayload, destProjectId?: Id<"projects">) => {
    void moveFromDrop(payload, destProjectId).then((result) => {
      setDndError(result.error ?? null);
    });
  };

  // Auto-dismiss the drop error, matching the share-toast behavior.
  useEffect(() => {
    if (!dndError) return;
    const timeout = window.setTimeout(() => setDndError(null), 3000);
    return () => window.clearTimeout(timeout);
  }, [dndError]);

  const shouldCanonicalize =
    !!context && !context.isCanonical && pathname !== context.canonicalPath;
  const prewarmTeamIntentHandlers = useRoutePrewarmIntent(() =>
    prewarmTeam(convex, { teamSlug: resolvedTeamSlug }),
  );

  useEffect(() => {
    if (shouldCanonicalize && context) {
      navigate({ to: context.canonicalPath, replace: true });
    }
  }, [shouldCanonicalize, context, navigate]);

  useEffect(
    () => () => {
      shareRequestEpochRef.current.invalidate();
      if (shareToastTimeoutRef.current !== null) {
        window.clearTimeout(shareToastTimeoutRef.current);
      }
    },
    [],
  );

  const isLoadingData =
    context === undefined ||
    project === undefined ||
    childFolders === undefined ||
    breadcrumb === undefined ||
    shouldCanonicalize;

  const handleFilesSelected = useCallback(
    (files: File[]) => {
      if (!resolvedProjectId) return;
      requestUpload(files, resolvedProjectId);
    },
    [requestUpload, resolvedProjectId],
  );

  const handleDeleteVideo = async (videoId: Id<"videos">) => {
    if (
      !confirm(
        "Delete this video and all its versions? Its comments and share links will be deleted. This can't be undone.",
      )
    )
      return;
    try {
      await deleteVideo({ videoId });
    } catch (error) {
      console.error("Failed to delete video:", error);
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim() || !teamId || !resolvedProjectId) return;

    setIsCreatingFolder(true);
    try {
      await createFolder({
        teamId,
        name: newFolderName.trim(),
        parentId: resolvedProjectId,
      });
      setCreateFolderOpen(false);
      setNewFolderName("");
    } catch (error) {
      console.error("Failed to create folder:", error);
      window.alert(error instanceof Error ? error.message : "Failed to create folder");
    } finally {
      setIsCreatingFolder(false);
    }
  };

  const handleDeleteFolder = async (childId: Id<"projects">) => {
    if (
      !confirm(
        "Delete this folder and everything inside it (sub-folders and videos)? This can't be undone.",
      )
    )
      return;
    try {
      await deleteFolder({ projectId: childId });
    } catch (error) {
      console.error("Failed to delete folder:", error);
    }
  };

  const handleDownloadVideo = useCallback(
    async (videoId: Id<"videos">, title: string) => {
      try {
        const result = await getDownloadUrl({ videoId });
        if (result?.url) {
          triggerDownload(result.url, result.filename ?? `${title}.mp4`);
        }
      } catch (error) {
        if (shareToastTimeoutRef.current !== null) {
          window.clearTimeout(shareToastTimeoutRef.current);
          shareToastTimeoutRef.current = null;
        }
        setShareToast({
          tone: "error",
          message: error instanceof Error ? error.message : "Unable to prepare download.",
        });
      }
    },
    [getDownloadUrl],
  );

  const handleUpdateWorkflowStatus = useCallback(
    async (videoId: Id<"videos">, workflowStatus: VideoWorkflowStatus) => {
      try {
        await updateVideoWorkflowStatus({ videoId, workflowStatus });
      } catch (error) {
        console.error("Failed to update video workflow status:", error);
      }
    },
    [updateVideoWorkflowStatus],
  );

  const selectedVideoIds = videos
    ?.filter((video) => selection.selectedIds.has(video._id))
    .map((video) => video._id);

  const handleBulkMove = () => {
    if (!videos) return;
    setMoveVideoTargets(
      videos
        .filter((video) => selection.selectedIds.has(video._id))
        .map((video) => ({
          _id: video._id,
          title: video.title,
          projectId: video.projectId,
          versionNumber: video.versionNumber,
        })),
    );
  };

  const handleBulkStatus = async (workflowStatus: VideoWorkflowStatus) => {
    if (!selectedVideoIds?.length) return;
    const result = await setWorkflowStatus(selectedVideoIds, workflowStatus);
    if (!result.ok) setDndError(result.error);
  };

  const handleBulkDelete = async () => {
    const count = selectedVideoIds?.length ?? 0;
    if (!selectedVideoIds || count === 0) return;
    if (
      !confirm(
        `Delete ${count} ${count === 1 ? "video" : "videos"} and all their versions? Their comments and share links will be deleted. This can't be undone.`,
      )
    )
      return;
    const result = await deleteVideos(selectedVideoIds);
    if (result.ok) selection.clear();
    else setDndError(result.error);
  };

  const showShareToast = useCallback((toast: ShareToastState, autoDismiss: boolean) => {
    setShareToast(toast);
    if (shareToastTimeoutRef.current !== null) {
      window.clearTimeout(shareToastTimeoutRef.current);
      shareToastTimeoutRef.current = null;
    }
    if (autoDismiss) {
      shareToastTimeoutRef.current = window.setTimeout(() => {
        setShareToast(null);
        shareToastTimeoutRef.current = null;
      }, 2400);
    }
  }, []);

  const handleShareVideo = useCallback(
    async (
      video: {
        _id: Id<"videos">;
        title: string;
        publicId?: string;
        visibility: "public" | "private";
      },
      withTitle = false,
    ) => {
      if (sharePendingRef.current) return;
      sharePendingRef.current = true;
      setSharePending(true);
      setShareToast(null);
      const requestEpoch = shareRequestEpochRef.current.next();
      const publicWatchPath =
        video.visibility === "public" && video.publicId ? watchPath(video.publicId) : null;
      const path = publicWatchPath ?? videoPath(resolvedTeamSlug, projectId, video._id);
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const url = `${origin}${path}`;
      const text = withTitle ? formatLinkWithTitle(video.title, url) : url;

      try {
        const copied = await copyTextToClipboard(text);
        if (!shareRequestEpochRef.current.isCurrent(requestEpoch)) return;
        sharePendingRef.current = false;
        setSharePending(false);
        if (!copied) {
          showShareToast({ tone: "error", message: "Could not copy link", url }, false);
          return;
        }
        showShareToast(
          {
            tone: "success",
            message: `${publicWatchPath ? "Share link" : "Private dashboard link"} copied${withTitle ? " with title" : ""}`,
          },
          true,
        );
      } catch {
        if (!shareRequestEpochRef.current.isCurrent(requestEpoch)) return;
        sharePendingRef.current = false;
        setSharePending(false);
        showShareToast({ tone: "error", message: "Could not copy link", url }, false);
      }
    },
    [projectId, resolvedTeamSlug, showShareToast],
  );

  const paletteCanCreateFolder = Boolean(project) && project?.role !== "viewer";
  const paletteCommands = useMemo<PaletteCommand[]>(
    () =>
      paletteCanCreateFolder
        ? [
            {
              id: "new-folder",
              label: "New folder",
              keywords: ["project", "create"],
              icon: FolderPlus,
              run: () => setCreateFolderOpen(true),
            },
          ]
        : [],
    [paletteCanCreateFolder],
  );
  useRegisterPaletteCommands(paletteCommands);

  // Not found state
  if (context === null || project === null) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-[#888]">Project not found</div>
      </div>
    );
  }

  const canUpload = project?.role !== "viewer";
  const canDeleteVideo = project?.role === "owner" || project?.role === "admin";
  // Every bulk action needs at least member access; viewers get no selection UI.
  const canSelect = canUpload;
  const selectionActive = canSelect && selection.selectedIds.size > 0;
  const activeProjectId = project?._id ?? resolvedProjectId ?? projectId;
  const hasChildFolders = (childFolders?.length ?? 0) > 0;
  const hasVideos = (videos?.length ?? 0) > 0;
  const showEmptyDropzone = !isLoadingData && !videosSortPending && !hasVideos && !hasChildFolders;
  const breadcrumbSegments =
    breadcrumb ??
    (project ? [{ _id: activeProjectId, name: project.name }] : [{ _id: projectId, name: " " }]);

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <DashboardHeader
        paths={[
          {
            label: resolvedTeamSlug,
            href: teamHomePath(resolvedTeamSlug),
            prewarmIntentHandlers: prewarmTeamIntentHandlers,
            // Drop a folder here to move it to the top level (videos can't go
            // to top level — canDrop rejects them).
            drop: teamId
              ? {
                  teamId,
                  targetProjectId: undefined,
                  disabled: !canUpload,
                  onDropMove: (payload) => handleDropMove(payload, undefined),
                }
              : undefined,
          },
          ...breadcrumbSegments.map((segment, index) =>
            index === breadcrumbSegments.length - 1
              ? { label: segment.name }
              : {
                  label: segment.name,
                  href: projectPath(resolvedTeamSlug, segment._id),
                  // Drop an item onto an ancestor crumb to move it "up" into
                  // that folder.
                  drop: teamId
                    ? {
                        teamId,
                        targetProjectId: segment._id,
                        disabled: !canUpload,
                        onDropMove: (payload: DragPayload) => handleDropMove(payload, segment._id),
                      }
                    : undefined,
                },
          ),
        ]}
      >
        <div
          className={cn(
            "flex flex-shrink-0 items-center gap-2 transition-opacity duration-300",
            isLoadingData ? "opacity-0" : "opacity-100",
          )}
        >
          <DashboardSortControl value={sort} onChange={setSort} />
          <SegmentedControl
            label="Layout"
            options={viewModeOptions}
            value={viewMode}
            onChange={setViewMode}
          />
          {canUpload && (
            <button
              type="button"
              aria-label="New folder"
              title="New folder"
              onClick={() => setCreateFolderOpen(true)}
              className="flex h-10 w-10 items-center justify-center border-2 border-(--border-subtle) text-[#888] transition-colors hover:border-(--border)! hover:text-[#1a1a1a]"
            >
              <FolderPlus className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          {canUpload && <UploadButton variant="flat" onFilesSelected={handleFilesSelected} />}
        </div>
      </DashboardHeader>

      {/* Content */}
      <div ref={presenceRootRef} className="relative flex-1 overflow-auto">
        {videosSortPending && (
          <div
            className="pointer-events-none sticky top-2 z-20 mr-3 ml-auto h-0 w-fit"
            role="status"
          >
            <span className="block bg-[#f0f0e8] px-2 py-1 text-xs font-bold text-[#888]">
              Sorting videos…
            </span>
          </div>
        )}
        {hasChildFolders && (
          <div
            className={cn(
              "p-6 transition-opacity duration-300",
              hasVideos ? "pb-0" : "",
              isLoadingData ? "opacity-0" : "opacity-100",
            )}
          >
            <h2 className="mb-3 text-xs font-black tracking-wider text-[#888] uppercase">
              Folders
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {sortedChildFolders.map((child) => (
                <ProjectCard
                  key={child._id}
                  teamSlug={resolvedTeamSlug}
                  project={child}
                  onOpen={() => navigate({ to: projectPath(resolvedTeamSlug, child._id) })}
                  onDelete={canUpload ? handleDeleteFolder : undefined}
                  onMove={canUpload ? (p) => setMoveTarget(p) : undefined}
                  dnd={
                    teamId
                      ? {
                          teamId,
                          currentParentId: resolvedProjectId,
                          disabled: !canUpload,
                          onDropMove: handleDropMove,
                        }
                      : undefined
                  }
                />
              ))}
            </div>
          </div>
        )}
        {showEmptyDropzone ? (
          <div className="animate-in fade-in flex h-full items-center justify-center p-6 duration-300">
            <DropZone
              onFilesSelected={handleFilesSelected}
              disabled={!canUpload}
              className="w-full max-w-xl"
            />
          </div>
        ) : viewMode === "grid" ? (
          /* Grid View - Responsive tiles */
          <div
            className={cn(
              "p-6 transition-opacity duration-300",
              isLoadingData ? "opacity-0" : "opacity-100",
            )}
          >
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
              {videos?.map((video, index) => {
                const thumbnailSrc = thumbnailUrls.get(video._id);
                const shouldEagerLoadThumbnail = index < EAGER_THUMBNAIL_COUNT;
                const canDownload = canDownloadOriginal(video);
                const watchingCount = presenceVideoIdSet.has(video._id)
                  ? projectPresenceCounts?.counts?.[video._id]
                  : undefined;
                const isVersionStack = video.versionNumber > 1;
                const isSelected = selection.selectedIds.has(video._id);

                return (
                  <VideoIntentTarget
                    key={video._id}
                    className="group flex cursor-pointer flex-col"
                    teamSlug={resolvedTeamSlug}
                    projectId={activeProjectId}
                    videoId={video._id}
                    muxPlaybackId={video.muxPlaybackId}
                    presenceRef={getVideoPresenceRef(video._id)}
                    dragDisabled={!canUpload || !teamId || !resolvedProjectId}
                    dragPayload={{
                      kind: "video",
                      videoId: video._id,
                      sourceProjectId: resolvedProjectId as Id<"projects">,
                      teamId: teamId as Id<"teams">,
                      title: video.title,
                    }}
                    onOpen={() =>
                      navigate({
                        to: videoPath(resolvedTeamSlug, activeProjectId, video._id),
                      })
                    }
                    onShiftSelect={canSelect ? () => selection.toggle(video._id, true) : undefined}
                  >
                    <div
                      className={cn(
                        "relative aspect-video overflow-hidden border-2 border-[#1a1a1a] bg-[#e8e8e0] transition-all group-hover:translate-x-[2px] group-hover:translate-y-[2px]",
                        isSelected && "outline-3 outline-offset-2 outline-[color:var(--accent)]",
                        isVersionStack
                          ? "shadow-[3px_3px_0px_0px_#c8c8c0,6px_6px_0px_0px_var(--shadow-color)] group-hover:shadow-[2px_2px_0px_0px_#c8c8c0,4px_4px_0px_0px_var(--shadow-color)]"
                          : "shadow-[4px_4px_0px_0px_var(--shadow-color)] group-hover:shadow-[2px_2px_0px_0px_var(--shadow-color)]",
                      )}
                    >
                      {thumbnailSrc || localThumbnails.has(video._id) ? (
                        <VideoThumbnail
                          src={thumbnailSrc}
                          localSrc={localThumbnails.get(video._id)}
                          alt={video.title}
                          eager={shouldEagerLoadThumbnail}
                          priority={index === 0}
                          onProcessedLoad={() => {
                            if (thumbnailSrc && localThumbnails.has(video._id)) {
                              releaseThumbnail(video._id, thumbnailSrc);
                            }
                          }}
                        />
                      ) : (
                        <div className="absolute inset-0 flex items-center justify-center">
                          <Play className="h-10 w-10 text-[#888]" />
                        </div>
                      )}
                      {video.status === "ready" && video.duration && (
                        <div className="absolute right-2 bottom-2 bg-black/70 px-1.5 py-0.5 font-mono text-[11px] text-white">
                          {formatDuration(video.duration)}
                        </div>
                      )}
                      {isVersionStack && (
                        <Badge
                          variant="default"
                          className="absolute top-2 left-2 z-10 px-1.5 py-0 text-[10px] text-[#f0f0e8]"
                        >
                          Version {video.versionNumber}
                        </Badge>
                      )}
                      {video.status !== "ready" && (
                        <div className="absolute inset-0 flex items-center justify-center bg-black/60">
                          <span className="text-xs font-bold tracking-wider text-white uppercase">
                            {video.status === "uploading" && "Uploading..."}
                            {video.status === "processing" && "Processing..."}
                            {video.status === "failed" && "Failed"}
                          </span>
                        </div>
                      )}
                      {canSelect && (
                        <SelectionCheckbox
                          checked={isSelected}
                          visible={selectionActive}
                          label={`Select ${video.title}`}
                          onToggle={(extendRange) => selection.toggle(video._id, extendRange)}
                          className="absolute bottom-2 left-2"
                        />
                      )}
                      {/* Hover menu */}
                      <div className="absolute top-2 right-2">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center bg-black/60 text-white hover:bg-black/80"
                              aria-label={`Open actions for ${video.title}`}
                            >
                              <MoreVertical className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {canDownload && (
                              <DropdownMenuItem
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleDownloadVideo(video._id, video.title);
                                }}
                              >
                                <Download className="mr-2 h-4 w-4" />
                                Download
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem
                              disabled={sharePending}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleShareVideo(video);
                              }}
                            >
                              <LinkIcon className="mr-2 h-4 w-4" />
                              Share
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={sharePending}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleShareVideo(video, true);
                              }}
                            >
                              <ClipboardType className="mr-2 h-4 w-4" />
                              Copy link with title
                            </DropdownMenuItem>
                            {canUpload && (
                              <DropdownMenuItem
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMoveVideoTargets([
                                    {
                                      _id: video._id,
                                      title: video.title,
                                      projectId: activeProjectId,
                                      versionNumber: video.versionNumber,
                                    },
                                  ]);
                                }}
                              >
                                <FolderInput className="mr-2 h-4 w-4" />
                                Move all versions
                              </DropdownMenuItem>
                            )}
                            {canDeleteVideo && (
                              <DropdownMenuItem
                                className="text-[#dc2626] focus:text-[#dc2626]"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleDeleteVideo(video._id);
                                }}
                              >
                                <Trash2 className="mr-2 h-4 w-4" />
                                Delete video
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                    <div className="mt-2.5">
                      <ExpandableTitle
                        title={video.title}
                        className="text-[15px] leading-tight font-black text-[#1a1a1a]"
                      />
                      <div className="mt-1.5 flex items-center gap-3">
                        <VideoWorkflowStatusControl
                          status={video.workflowStatus}
                          stopPropagation
                          disabled={!canUpload}
                          onChange={(workflowStatus) =>
                            void handleUpdateWorkflowStatus(video._id, workflowStatus)
                          }
                        />
                        {video.commentCount > 0 && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-[#888]">
                            <MessageSquare className="h-3 w-3" />
                            {video.commentCount}
                            {video.commentCountIsCapped ? "+" : ""}
                          </span>
                        )}
                        {watchingCount !== undefined && watchingCount > 0 && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-[#1a1a1a]">
                            <Eye className="h-3 w-3" />
                            {watchingCount}
                          </span>
                        )}
                        <span className="ml-auto font-mono text-[11px] text-[#888]">
                          {formatRelativeTime(video._creationTime)}
                        </span>
                      </div>
                    </div>
                  </VideoIntentTarget>
                );
              })}
            </div>
          </div>
        ) : (
          /* List View - Horizontal rows */
          <div
            className={cn(
              "divide-y-2 divide-[#1a1a1a] transition-opacity duration-300",
              isLoadingData ? "opacity-0" : "opacity-100",
            )}
          >
            {videos?.map((video, index) => {
              const thumbnailSrc = thumbnailUrls.get(video._id);
              const shouldEagerLoadThumbnail = index < EAGER_THUMBNAIL_COUNT;
              const canDownload = canDownloadOriginal(video);
              const watchingCount = presenceVideoIdSet.has(video._id)
                ? projectPresenceCounts?.counts?.[video._id]
                : undefined;
              const isVersionStack = video.versionNumber > 1;
              const isSelected = selection.selectedIds.has(video._id);

              return (
                <VideoIntentTarget
                  key={video._id}
                  className="group flex cursor-pointer items-center gap-5 px-6 py-3 transition-colors hover:bg-[#e8e8e0]"
                  teamSlug={resolvedTeamSlug}
                  projectId={activeProjectId}
                  videoId={video._id}
                  muxPlaybackId={video.muxPlaybackId}
                  presenceRef={getVideoPresenceRef(video._id)}
                  dragDisabled={!canUpload || !teamId || !resolvedProjectId}
                  dragPayload={{
                    kind: "video",
                    videoId: video._id,
                    sourceProjectId: resolvedProjectId as Id<"projects">,
                    teamId: teamId as Id<"teams">,
                    title: video.title,
                  }}
                  onOpen={() =>
                    navigate({
                      to: videoPath(resolvedTeamSlug, activeProjectId, video._id),
                    })
                  }
                  onShiftSelect={canSelect ? () => selection.toggle(video._id, true) : undefined}
                >
                  {/* Thumbnail */}
                  <div
                    className={cn(
                      "relative aspect-video w-44 shrink-0 overflow-hidden border-2 border-[#1a1a1a] bg-[#e8e8e0] transition-all group-hover:translate-x-[2px] group-hover:translate-y-[2px]",
                      isSelected && "outline-3 outline-offset-2 outline-[color:var(--accent)]",
                      isVersionStack
                        ? "shadow-[3px_3px_0px_0px_#c8c8c0,6px_6px_0px_0px_var(--shadow-color)] group-hover:shadow-[2px_2px_0px_0px_#c8c8c0,4px_4px_0px_0px_var(--shadow-color)]"
                        : "shadow-[4px_4px_0px_0px_var(--shadow-color)] group-hover:shadow-[2px_2px_0px_0px_var(--shadow-color)]",
                    )}
                  >
                    {thumbnailSrc || localThumbnails.has(video._id) ? (
                      <VideoThumbnail
                        src={thumbnailSrc}
                        localSrc={localThumbnails.get(video._id)}
                        alt={video.title}
                        eager={shouldEagerLoadThumbnail}
                        priority={index === 0}
                        onProcessedLoad={() => {
                          if (thumbnailSrc && localThumbnails.has(video._id)) {
                            releaseThumbnail(video._id, thumbnailSrc);
                          }
                        }}
                      />
                    ) : (
                      <div className="absolute inset-0 flex items-center justify-center">
                        <Play className="h-6 w-6 text-[#888]" />
                      </div>
                    )}
                    {video.status !== "ready" && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/60">
                        <span className="text-[10px] font-bold tracking-wider text-white uppercase">
                          {video.status === "uploading" && "Uploading..."}
                          {video.status === "processing" && "Processing..."}
                          {video.status === "failed" && "Failed"}
                        </span>
                      </div>
                    )}
                    {video.status === "ready" && video.duration && (
                      <div className="absolute right-1 bottom-1 bg-black/70 px-1 py-0.5 font-mono text-[10px] text-white">
                        {formatDuration(video.duration)}
                      </div>
                    )}
                    {isVersionStack && (
                      <Badge
                        variant="default"
                        className="absolute top-1 left-1 z-10 px-1 py-0 text-[9px] text-[#f0f0e8]"
                      >
                        Version {video.versionNumber}
                      </Badge>
                    )}
                    {canSelect && (
                      <SelectionCheckbox
                        checked={isSelected}
                        visible={selectionActive}
                        label={`Select ${video.title}`}
                        onToggle={(extendRange) => selection.toggle(video._id, extendRange)}
                        className="absolute bottom-1 left-1"
                      />
                    )}
                  </div>

                  {/* Info */}
                  <div className="min-w-0 flex-1">
                    <ExpandableTitle title={video.title} className="font-black text-[#1a1a1a]" />
                    <div className="mt-1 flex items-center gap-3">
                      <VideoWorkflowStatusControl
                        status={video.workflowStatus}
                        stopPropagation
                        disabled={!canUpload}
                        onChange={(workflowStatus) =>
                          void handleUpdateWorkflowStatus(video._id, workflowStatus)
                        }
                      />
                      {video.commentCount > 0 && (
                        <span className="inline-flex items-center gap-1 text-xs text-[#888]">
                          <MessageSquare className="h-3.5 w-3.5" />
                          {video.commentCount}
                          {video.commentCountIsCapped ? "+" : ""}
                        </span>
                      )}
                      {watchingCount !== undefined && watchingCount > 0 && (
                        <span className="inline-flex items-center gap-1 text-xs text-[#1a1a1a]">
                          <Eye className="h-3.5 w-3.5" />
                          {watchingCount}
                        </span>
                      )}
                      <span className="font-mono text-xs text-[#888]">
                        {formatRelativeTime(video._creationTime)}
                      </span>
                      {video.uploaderName && (
                        <span className="text-xs text-[#888]">{video.uploaderName}</span>
                      )}
                    </div>
                  </div>

                  {/* Actions */}
                  <div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="inline-flex h-8 w-8 cursor-pointer items-center justify-center text-[#888] hover:text-[#1a1a1a]"
                          aria-label={`Open actions for ${video.title}`}
                        >
                          <MoreVertical className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {canDownload && (
                          <DropdownMenuItem
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDownloadVideo(video._id, video.title);
                            }}
                          >
                            <Download className="mr-2 h-4 w-4" />
                            Download
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem
                          disabled={sharePending}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleShareVideo(video);
                          }}
                        >
                          <LinkIcon className="mr-2 h-4 w-4" />
                          Share
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={sharePending}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleShareVideo(video, true);
                          }}
                        >
                          <ClipboardType className="mr-2 h-4 w-4" />
                          Copy link with title
                        </DropdownMenuItem>
                        {canUpload && (
                          <DropdownMenuItem
                            onClick={(e) => {
                              e.stopPropagation();
                              setMoveVideoTargets([
                                {
                                  _id: video._id,
                                  title: video.title,
                                  projectId: activeProjectId,
                                  versionNumber: video.versionNumber,
                                },
                              ]);
                            }}
                          >
                            <FolderInput className="mr-2 h-4 w-4" />
                            Move all versions
                          </DropdownMenuItem>
                        )}
                        {canDeleteVideo && (
                          <DropdownMenuItem
                            className="text-[#dc2626] focus:text-[#dc2626]"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteVideo(video._id);
                            }}
                          >
                            <Trash2 className="mr-2 h-4 w-4" />
                            Delete video
                          </DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </VideoIntentTarget>
              );
            })}
          </div>
        )}
        {(videosStatus === "CanLoadMore" || videosStatus === "LoadingMore") && (
          <div className="flex justify-center px-6 pb-6">
            <Button
              variant="primary"
              disabled={videosStatus === "LoadingMore"}
              onClick={loadMoreVideos}
            >
              {videosStatus === "LoadingMore" ? "Loading..." : "Load more videos"}
            </Button>
          </div>
        )}
      </div>

      {shareToast ? (
        <div className="fixed top-4 right-4 z-50 w-[min(28rem,calc(100vw-2rem))]">
          <div
            role={shareToast.tone === "error" ? "alert" : "status"}
            aria-live={shareToast.tone === "error" ? "assertive" : "polite"}
            className={cn(
              "border-2 px-3 py-2 text-sm font-bold shadow-[4px_4px_0px_0px_var(--shadow-color)]",
              shareToast.tone === "success"
                ? "border-[#1a1a1a] bg-[#f0f0e8] text-[#1a1a1a]"
                : "border-[#dc2626] bg-[#fef2f2] text-[#dc2626]",
            )}
          >
            <p>{shareToast.message}</p>
            {shareToast.url ? (
              <div className="mt-2 space-y-2">
                <Input
                  aria-label="Link to copy manually"
                  className="bg-white font-mono text-xs font-normal"
                  readOnly
                  value={shareToast.url}
                  onFocus={(event) => event.currentTarget.select()}
                  onClick={(event) => event.currentTarget.select()}
                />
                <Button size="sm" variant="outline" onClick={() => setShareToast(null)}>
                  Dismiss
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {dndError ? (
        <div className="fixed top-16 right-4 z-50" aria-live="polite">
          <button
            type="button"
            onClick={() => setDndError(null)}
            className="border-2 border-[#dc2626] bg-[#fef2f2] px-3 py-2 text-sm font-bold text-[#dc2626] shadow-[4px_4px_0px_0px_var(--shadow-color)]"
          >
            {dndError}
          </button>
        </div>
      ) : null}

      <Dialog open={createFolderOpen} onOpenChange={setCreateFolderOpen}>
        <DialogContent>
          <form onSubmit={handleCreateFolder}>
            <DialogHeader>
              <DialogTitle>New folder</DialogTitle>
              <DialogDescription>
                Create a folder inside {project?.name ?? "this folder"} to organize videos and
                sub-folders.
              </DialogDescription>
            </DialogHeader>
            <div className="py-4">
              <Input
                placeholder="Folder name"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                autoFocus
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateFolderOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!newFolderName.trim() || isCreatingFolder}>
                {isCreatingFolder ? "Creating..." : "Create"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {teamId && (
        <MoveProjectDialog
          teamId={teamId}
          project={moveTarget}
          open={moveTarget !== null}
          onOpenChange={(open) => {
            if (!open) setMoveTarget(null);
          }}
        />
      )}

      {teamId && (
        <MoveVideoDialog
          teamId={teamId}
          videos={moveVideoTargets}
          open={moveVideoTargets.length > 0}
          onOpenChange={(open) => {
            if (!open) setMoveVideoTargets([]);
          }}
        />
      )}

      {selectionActive && (
        <VideoSelectionBar
          count={selection.selectedIds.size}
          onMove={canUpload ? handleBulkMove : undefined}
          onSetStatus={canUpload ? (status) => void handleBulkStatus(status) : undefined}
          onDelete={canDeleteVideo ? () => void handleBulkDelete() : undefined}
          onClear={selection.clear}
        />
      )}
    </div>
  );
}
