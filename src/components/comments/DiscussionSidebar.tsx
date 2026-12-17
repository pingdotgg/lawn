import { type ComponentProps, useCallback, useLayoutEffect, useRef, useState } from "react";
import { MessageSquare, PanelRightClose, PanelRightOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSidebarCollapsed } from "@/lib/useSidebarCollapsed";
import { cn } from "@/lib/utils";

const SIDE_BY_SIDE = "(min-width: 48rem), (min-width: 30rem) and (orientation: landscape)";

export function useDiscussionSidebar(id: string) {
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  const [stacked, setStacked] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const open = stacked || !collapsed || revealed;

  useLayoutEffect(() => {
    const media = window.matchMedia(SIDE_BY_SIDE);
    function update() {
      setStacked(!media.matches);
      // Keep an active draft or marker visible without changing the saved preference.
      setRevealed(!!sidebarRef.current?.querySelector("textarea:focus, [data-highlighted]"));
    }
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const openDiscussion = useCallback(() => {
    if (!open) setRevealed(true);
  }, [open]);

  function toggle() {
    setRevealed(false);
    if (!revealed || !collapsed) toggleCollapsed();
  }

  // Allow space for a 16:9 frame and the controls, capped to leave room for comments.
  const layoutClassName = cn(
    "relative min-h-0 flex-1 overflow-hidden",
    stacked ? "grid grid-cols-1 grid-rows-[min(54%,calc(56.25vw+5.5rem))_1fr]" : "flex",
  );

  return { id, stacked, open, sidebarRef, toggle, openDiscussion, layoutClassName };
}

type DiscussionProps = { discussion: ReturnType<typeof useDiscussionSidebar> };

export function DiscussionToggle({
  discussion,
  count,
  className,
}: DiscussionProps & { count?: number; className?: string }) {
  if (discussion.stacked) return null;
  const Icon = discussion.open ? PanelRightClose : PanelRightOpen;
  const label = discussion.open ? "Hide discussion sidebar" : "Show discussion sidebar";
  return (
    <Button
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

// Keep the same aside mounted so drafts survive toggles and rotation.
export function DiscussionSidebar({
  discussion,
  className,
  children,
  style,
}: DiscussionProps & Pick<ComponentProps<"aside">, "className" | "children" | "style">) {
  return (
    <aside
      ref={discussion.sidebarRef}
      id={discussion.id}
      aria-labelledby="discussion-title"
      style={style}
      className={cn(
        "relative min-h-0 min-w-0 flex-none flex-col overscroll-contain border-[#1a1a1a] bg-[#f0f0e8] pr-[env(safe-area-inset-right)]",
        discussion.stacked ? "border-t-2" : "w-[clamp(15rem,38vw,20rem)] border-l-2",
        discussion.open ? "flex" : "hidden",
        className,
      )}
    >
      {children}
    </aside>
  );
}
