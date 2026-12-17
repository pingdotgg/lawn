import {
  type ComponentProps,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { MessageSquare, PanelRightClose, PanelRightOpen, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSidebarCollapsed } from "@/lib/useSidebarCollapsed";
import { cn } from "@/lib/utils";

const INLINE_DISCUSSION = "(min-width: 48rem), (min-width: 30rem) and (orientation: landscape)";

export function useDiscussionSidebar(id: string) {
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  const [mode, setMode] = useState<"inline" | "inline-open" | "closed" | "drawer">("closed");
  const drawerOpen = mode === "drawer";
  const open = mode === "inline" ? !collapsed : mode !== "closed";
  const triggerRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // A rotation changes the presentation, never the saved inline preference.
  useLayoutEffect(() => {
    const media = window.matchMedia(INLINE_DISCUSSION);
    function update() {
      const composing = sidebarRef.current?.querySelector("textarea:focus");
      if (media.matches) setMode(composing ? "inline-open" : "inline");
      else setMode(composing ? "drawer" : "closed");
    }
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useLayoutEffect(() => {
    if (drawerOpen && !sidebarRef.current?.contains(document.activeElement)) {
      closeRef.current?.focus({ preventScroll: true });
    }
  }, [drawerOpen]);

  const openDiscussion = useCallback(() => {
    if (!open) setMode(mode === "closed" ? "drawer" : "inline-open");
  }, [mode, open]);

  const closeDrawer = useCallback(() => {
    if (!drawerOpen) return;
    setMode("closed");
    triggerRef.current?.focus({ preventScroll: true });
  }, [drawerOpen]);

  useEffect(() => {
    if (!drawerOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      closeDrawer();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen, closeDrawer]);

  function toggle() {
    if (mode === "closed") openDiscussion();
    else if (drawerOpen) closeDrawer();
    else {
      setMode("inline");
      if (mode === "inline" || !collapsed) toggleCollapsed();
    }
  }

  return {
    id,
    open,
    drawerOpen,
    triggerRef,
    sidebarRef,
    closeRef,
    toggle,
    openDiscussion,
    closeDrawer,
  };
}

type DiscussionProps = { discussion: ReturnType<typeof useDiscussionSidebar> };

export function DiscussionToggle({
  discussion,
  count,
  className,
}: DiscussionProps & { count?: number; className?: string }) {
  const Icon = discussion.open ? PanelRightClose : PanelRightOpen;
  const label = discussion.open ? "Hide discussion sidebar" : "Show discussion sidebar";
  return (
    <Button
      ref={discussion.triggerRef}
      type="button"
      variant="outline"
      size="sm"
      className={className ?? "max-lg:h-11 max-lg:min-w-11 max-lg:px-2"}
      onClick={discussion.toggle}
      aria-label={label}
      title={label}
      aria-controls={discussion.id}
      aria-expanded={discussion.open}
    >
      <MessageSquare className="h-4 w-4 lg:hidden" aria-hidden="true" />
      {!!count && <span className="text-xs lg:hidden">{count}</span>}
      <Icon className="hidden h-4 w-4 lg:block" aria-hidden="true" />
    </Button>
  );
}

export function DiscussionClose({ discussion }: DiscussionProps) {
  if (!discussion.drawerOpen) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-11 shrink-0"
      aria-label="Close discussion"
      onClick={discussion.closeDrawer}
      ref={discussion.closeRef}
    >
      <X aria-hidden="true" />
    </Button>
  );
}

// Place beside the player in a relative flex row. Inert the player while the drawer is open.
// Keep the same aside mounted so composing a reply survives toggles and rotation.
export function DiscussionSidebar({
  discussion,
  className,
  children,
  style,
}: DiscussionProps & Pick<ComponentProps<"aside">, "className" | "children" | "style">) {
  return (
    <>
      {discussion.drawerOpen && (
        <div
          aria-hidden="true"
          className="absolute inset-0 z-40 bg-black/50"
          onClick={discussion.closeDrawer}
        />
      )}
      <aside
        ref={discussion.sidebarRef}
        id={discussion.id}
        role={discussion.drawerOpen ? "dialog" : undefined}
        aria-labelledby="discussion-title"
        style={style}
        className={cn(
          "min-h-0 min-w-0 flex-none flex-col overscroll-contain border-l-2 border-[#1a1a1a] bg-[#f0f0e8] pr-[env(safe-area-inset-right)]",
          discussion.drawerOpen
            ? "absolute inset-y-0 right-0 z-40 w-[min(22rem,90%)]"
            : "relative w-[clamp(15rem,38vw,20rem)]",
          discussion.open ? "flex" : "hidden",
          className,
        )}
      >
        {children}
      </aside>
    </>
  );
}
