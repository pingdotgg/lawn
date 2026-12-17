import { useEffect, useState, type RefObject } from "react";

type FullscreenMode = "inline" | "native" | "video" | "viewport";

type SafariVideo = HTMLVideoElement & {
  webkitEnterFullscreen?: () => void | Promise<void>;
  webkitExitFullscreen?: () => void;
  webkitDisplayingFullscreen?: boolean;
};

export function usePlayerFullscreen(
  wrapperRef: RefObject<HTMLDivElement | null>,
  videoRef: RefObject<HTMLVideoElement | null>,
  showControls: () => void,
) {
  const [mode, setMode] = useState<FullscreenMode>("inline");

  useEffect(() => {
    const wrapper = wrapperRef.current;
    const video = videoRef.current;
    if (!wrapper || !video) return;

    const onFullscreenChange = (event: Event) => {
      if (document.fullscreenElement === wrapper || document.fullscreenElement === video) {
        setMode("native");
        showControls();
      } else {
        setMode((current) => (current === "native" ? "inline" : current));
        if (event.target === wrapper || event.target === video) showControls();
      }
    };
    const onBegin = () => setMode("video");
    const onEnd = () => {
      setMode("inline");
      showControls();
    };

    document.addEventListener("fullscreenchange", onFullscreenChange);
    video.addEventListener("webkitbeginfullscreen", onBegin);
    video.addEventListener("webkitendfullscreen", onEnd);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      video.removeEventListener("webkitbeginfullscreen", onBegin);
      video.removeEventListener("webkitendfullscreen", onEnd);
    };
  }, [wrapperRef, videoRef, showControls]);

  useEffect(() => {
    if (mode !== "viewport") return;
    const root = document.documentElement;
    const rootOverflow = root.style.overflow;
    const bodyOverflow = document.body.style.overflow;
    root.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setMode("inline");
      showControls();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      root.style.overflow = rootOverflow;
      document.body.style.overflow = bodyOverflow;
    };
  }, [mode, showControls]);

  async function toggleFullscreen() {
    const wrapper = wrapperRef.current;
    const video = videoRef.current as SafariVideo | null;
    if (!wrapper || !video) return;
    showControls();

    if (document.fullscreenElement === wrapper || document.fullscreenElement === video) {
      try {
        await document.exitFullscreen();
      } catch {
        // A browser exit gesture can race the button. The event owns the state.
      }
      return;
    }
    if (mode === "video" || video.webkitDisplayingFullscreen) {
      try {
        video.webkitExitFullscreen?.();
      } catch {
        // Safari may already have dismissed its native player.
      }
      setMode("inline");
      return;
    }
    // The browser can clear fullscreenElement before fullscreenchange arrives.
    if (mode === "native" || mode === "viewport") {
      setMode("inline");
      return;
    }

    if (typeof wrapper.requestFullscreen === "function") {
      if (document.fullscreenEnabled !== false) {
        try {
          await wrapper.requestFullscreen();
          if (document.fullscreenElement === wrapper) return;
        } catch {
          // A blocked element request falls back to viewport mode.
        }
      }
    } else if (video.webkitEnterFullscreen) {
      // Safari needs the original tap when element fullscreen is unavailable.
      try {
        await video.webkitEnterFullscreen();
        if (video.webkitDisplayingFullscreen) {
          setMode("video");
          return;
        }
      } catch {
        // Safari can reject before metadata arrives or inside a restricted embed.
      }
    }
    if (wrapperRef.current !== wrapper) return;
    // Some WebViews silently ignore the video request. Keep the same element
    // expanded until Safari confirms native playback with webkitbeginfullscreen.
    setMode((current) => (current === "inline" ? "viewport" : current));
  }

  return { isFullscreen: mode !== "inline", isViewport: mode === "viewport", toggleFullscreen };
}
