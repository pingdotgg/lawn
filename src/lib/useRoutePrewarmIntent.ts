import { useRouter, type RegisteredRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, type PointerEvent, type SyntheticEvent } from "react";
import { PREWARM_DEBOUNCE_MS } from "@/lib/convexRouteData";

type PrewarmFn = () => void | Promise<void>;

type UseRoutePrewarmIntentOptions = {
  debounceMs?: number;
};

type RoutePrewarmIntentHandlers = {
  onMouseEnter: () => void;
  onFocus: () => void;
  onTouchStart: () => void;
  onMouseLeave: () => void;
  onBlur: () => void;
};

export function createRoutePrewarmIntent(
  prewarmFn: PrewarmFn,
  options: UseRoutePrewarmIntentOptions = {},
) {
  const debounceMs = options.debounceMs ?? PREWARM_DEBOUNCE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cancel = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = undefined;
  };

  const run = () => {
    cancel();
    Promise.resolve(prewarmFn()).catch((error) => {
      console.warn("Route prewarm intent failed", error);
    });
  };

  const schedule = () => {
    if (!timer) timer = setTimeout(run, debounceMs);
  };

  const handlers: RoutePrewarmIntentHandlers = {
    onMouseEnter: schedule,
    onFocus: schedule,
    onTouchStart: schedule,
    onMouseLeave: cancel,
    onBlur: cancel,
  };

  return { handlers, cancel, run };
}

function usePrewarmController(prewarmFn: PrewarmFn, options: UseRoutePrewarmIntentOptions = {}) {
  const prewarmRef = useRef(prewarmFn);
  prewarmRef.current = prewarmFn;

  const controller = useMemo(
    () => createRoutePrewarmIntent(() => prewarmRef.current(), options),
    [options.debounceMs],
  );

  useEffect(() => {
    return () => {
      controller.cancel();
    };
  }, [controller]);

  return controller;
}

export function useRoutePrewarmIntent(
  prewarmFn: PrewarmFn,
  options?: UseRoutePrewarmIntentOptions,
) {
  return usePrewarmController(prewarmFn, options).handlers;
}

function canSpeculate() {
  const { connection } = navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  };
  return (
    navigator.onLine &&
    !connection?.saveData &&
    (!connection?.effectiveType || connection.effectiveType === "4g")
  );
}

export function useCardPrewarmIntent(
  to: string,
  prewarmData: PrewarmFn,
  prewarmMedia?: () => void,
) {
  const router = useRouter();
  const { handlers, run, cancel } = usePrewarmController(async () => {
    if (!canSpeculate()) return prewarmData();
    prewarmMedia?.();
    await Promise.all([router.preloadRoute({ to }), prewarmData()]);
  });

  const forCard =
    (action: () => void) =>
    ({ currentTarget, target }: SyntheticEvent) => {
      // React events from portaled menus also bubble through the card.
      if (
        !(target instanceof Element) ||
        !currentTarget.contains(target) ||
        target.closest("button:not([data-card-open]), a, input, select, textarea, [role=button]")
      ) {
        cancel();
        return;
      }
      action();
    };
  const onPress = forCard(run);

  return {
    ...handlers,
    onMouseEnter: forCard(handlers.onMouseEnter),
    onFocus: forCard(handlers.onFocus),
    onTouchStart: onPress,
    onPointerDown(event: PointerEvent) {
      if (event.pointerType !== "touch" && event.button === 0 && !event.shiftKey) onPress(event);
    },
  };
}

// All items in a grid share one route chunk. Skip loaders and media until the user shows intent.
export function usePreloadRouteCode(
  routeId: keyof RegisteredRouter["routesById"],
  enabled: boolean,
) {
  const router = useRouter();
  useEffect(() => {
    if (!enabled || !canSpeculate()) return;
    router.loadRouteChunk(router.routesById[routeId])?.catch(() => {
      // Navigation can retry a failed speculative import.
    });
  }, [router, routeId, enabled]);
}
