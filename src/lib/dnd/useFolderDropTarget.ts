import { useEffect, useRef, useState } from "react";
import { dropTargetForElements } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import type { Id } from "@convex/_generated/dataModel";
import type { DragPayload } from "./payload";

type UseFolderDropTargetArgs = {
  /**
   * The destination this target represents. A folder id moves items *into* that
   * folder; `undefined` means "top level" (only folders can be dropped there).
   */
  targetProjectId?: Id<"projects">;
  /** When true, this element is not a drop target at all (e.g. viewers). */
  disabled?: boolean;
  /** Called with the source payload when a legal drop completes on this target. */
  onMove: (payload: DragPayload) => void;
};

/**
 * Decides whether `payload` may be dropped on this target. Mirrors the server
 * guards so illegal targets ignore the drag instead of accepting then erroring.
 * The server mutations remain the source of truth.
 */
function computeCanDrop(payload: DragPayload, targetProjectId?: Id<"projects">): boolean {
  if (payload.kind === "video") {
    // Videos always need a folder — top level (no targetProjectId) is illegal.
    if (!targetProjectId) return false;
    // Same folder is a no-op: don't highlight.
    if (payload.sourceProjectId === targetProjectId) return false;
    return true;
  }

  // Dropping a folder onto "top level": legal unless it's already at top level.
  if (!targetProjectId) {
    return payload.sourceParentId !== undefined;
  }
  // Can't drop a folder into itself.
  if (payload.projectId === targetProjectId) return false;
  // Same parent is a no-op: don't highlight.
  if (payload.sourceParentId === targetProjectId) return false;
  return true;
}

/**
 * Registers the returned `ref` element as a drop target for internal video /
 * folder drags. Returns `isDraggedOver` (a drag that may legally drop here is
 * over this element) so the caller can render the accept affordance.
 */
export function useFolderDropTarget<T extends HTMLElement>(args: UseFolderDropTargetArgs) {
  const { targetProjectId, disabled, onMove } = args;
  const ref = useRef<T | null>(null);
  const [isDraggedOver, setIsDraggedOver] = useState(false);

  // Latest values for the imperative callbacks without re-registering each render.
  const stateRef = useRef({ targetProjectId, onMove });
  stateRef.current = { targetProjectId, onMove };

  useEffect(() => {
    const element = ref.current;
    if (!element || disabled) return;

    return dropTargetForElements({
      element,
      canDrop: ({ source }) =>
        computeCanDrop(source.data as DragPayload, stateRef.current.targetProjectId),
      onDragEnter: () => setIsDraggedOver(true),
      onDragLeave: () => setIsDraggedOver(false),
      onDrop: ({ source }) => {
        setIsDraggedOver(false);
        stateRef.current.onMove(source.data as DragPayload);
      },
    });
  }, [disabled]);

  return { ref, isDraggedOver };
}
