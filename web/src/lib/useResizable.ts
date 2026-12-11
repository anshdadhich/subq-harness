import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, RefObject } from "react";

export interface ResizableOptions {
  key: string;
  initial: number;
  min: number;
  max: number;
  invert?: boolean;
  cssVar?: string;
  targetRef?: RefObject<HTMLElement | null>;
}

export interface ResizableHandle {
  onPointerDown(event: ReactPointerEvent<HTMLElement>): void;
  reset(): void;
}

const STORAGE_PREFIX = "subq:panel:";

export function isResizing(): boolean {
  return document.body.classList.contains("is-resizing");
}

export function onResizeEnd(listener: () => void): () => void {
  window.addEventListener("subq:resize-end", listener);
  return () => window.removeEventListener("subq:resize-end", listener);
}

export function useResizable({ key, initial, min, max, invert = false, cssVar, targetRef }: ResizableOptions): ResizableHandle {
  const [size, setSize] = useState<number>(() => {
    try {
      const stored = Number(window.localStorage.getItem(STORAGE_PREFIX + key));
      if (Number.isFinite(stored) && stored >= min && stored <= max) return stored;
    } catch {
      // Storage may be unavailable in private modes; the default applies.
    }
    return initial;
  });
  const sizeRef = useRef(size);
  const pendingRef = useRef<number | undefined>(undefined);
  const frameRef = useRef<number | undefined>(undefined);
  const detachRef = useRef<(() => void) | undefined>(undefined);

  const applyWidth = useCallback(
    (value: number) => {
      const target = targetRef?.current;
      if (!target || !cssVar) return;
      target.style.setProperty(cssVar, `${value}px`);
    },
    [cssVar, targetRef],
  );

  useEffect(() => {
    sizeRef.current = size;
    applyWidth(size);
  }, [size, applyWidth]);

  useEffect(() => () => detachRef.current?.(), []);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      const startX = event.clientX;
      const startSize = sizeRef.current;
      document.body.classList.add("is-resizing");
      window.dispatchEvent(new CustomEvent("subq:resize-start"));

      const clamp = (value: number): number => Math.min(max, Math.max(min, value));
      const flush = (): void => {
        frameRef.current = undefined;
        const pending = pendingRef.current;
        pendingRef.current = undefined;
        if (pending !== undefined) applyWidth(pending);
      };
      const onMove = (pointerEvent: PointerEvent): void => {
        const delta = pointerEvent.clientX - startX;
        const next = Math.round(clamp(startSize + (invert ? -delta : delta)));
        sizeRef.current = next;
        if (cssVar) {
          pendingRef.current = next;
          if (frameRef.current === undefined) frameRef.current = requestAnimationFrame(flush);
        } else {
          setSize(next);
        }
      };
      const detach = (): void => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        document.body.classList.remove("is-resizing");
        detachRef.current = undefined;
      };
      const onUp = (): void => {
        detach();
        if (frameRef.current !== undefined) {
          cancelAnimationFrame(frameRef.current);
          frameRef.current = undefined;
        }
        flush();
        setSize(sizeRef.current);
        window.dispatchEvent(new CustomEvent("subq:resize-end"));
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
      detachRef.current = detach;
    },
    [invert, min, max, cssVar, applyWidth],
  );

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_PREFIX + key, String(size));
    } catch {
      // Persisting the width is a convenience, not a requirement.
    }
  }, [key, size]);

  const reset = useCallback(() => setSize(initial), [initial]);

  return { onPointerDown, reset };
}
