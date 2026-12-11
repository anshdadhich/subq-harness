import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

export interface ResizableOptions {
  key: string;
  initial: number;
  min: number;
  max: number;
  invert?: boolean;
  cssVar?: string;
}

export interface ResizableHandle {
  size: number;
  dragging: boolean;
  onPointerDown(event: ReactPointerEvent<HTMLElement>): void;
  reset(): void;
}

const STORAGE_PREFIX = "subq:panel:";

export function useResizable({ key, initial, min, max, invert = false, cssVar }: ResizableOptions): ResizableHandle {
  const [size, setSize] = useState<number>(() => {
    try {
      const stored = Number(window.localStorage.getItem(STORAGE_PREFIX + key));
      if (Number.isFinite(stored) && stored >= min && stored <= max) return stored;
    } catch {
      // Storage may be unavailable in private modes; the default applies.
    }
    return initial;
  });
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startSize: number } | null>(null);
  const sizeRef = useRef(size);

  useEffect(() => {
    sizeRef.current = size;
    if (cssVar) document.documentElement.style.setProperty(cssVar, `${size}px`);
  }, [size, cssVar]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      dragRef.current = { startX: event.clientX, startSize: sizeRef.current };
      setDragging(true);
    },
    [],
  );

  useEffect(() => {
    if (!dragging) return;
    const clamp = (value: number): number => Math.min(max, Math.max(min, value));
    const onMove = (event: PointerEvent): void => {
      const drag = dragRef.current;
      if (!drag) return;
      const delta = event.clientX - drag.startX;
      const next = clamp(drag.startSize + (invert ? -delta : delta));
      sizeRef.current = next;
      if (cssVar) document.documentElement.style.setProperty(cssVar, `${next}px`);
      else setSize(next);
    };
    const onUp = (): void => {
      dragRef.current = null;
      setDragging(false);
      setSize(sizeRef.current);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    document.body.classList.add("is-resizing");
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("is-resizing");
    };
  }, [dragging, invert, min, max, cssVar]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_PREFIX + key, String(size));
    } catch {
      // Persisting the width is a convenience, not a requirement.
    }
  }, [key, size]);

  const reset = useCallback(() => setSize(initial), [initial]);

  return { size, dragging, onPointerDown, reset };
}
