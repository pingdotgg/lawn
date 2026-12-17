import { useRouter, type RegisteredRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, type PointerEvent } from "react";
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

export function useCardPrewarmIntent(to: string, prewarmFn: PrewarmFn) {
  const router = useRouter();
  const { handlers, run } = usePrewarmController(async () => {
    await Promise.all([router.preloadRoute({ to }), prewarmFn()]);
  });

  return {
    ...handlers,
    onMouseEnter() {
      if (canSpeculate()) handlers.onMouseEnter();
    },
    onTouchStart: run,
    onPointerDown(event: PointerEvent) {
      if (event.pointerType !== "touch" && event.button === 0 && !event.shiftKey) run();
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
