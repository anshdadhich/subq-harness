import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "../styles/tooltip.css";

interface TooltipState {
  text: string;
  anchor: number;
  left: number;
  top: number;
  below: boolean;
}

function findTip(target: EventTarget | null): { element: HTMLElement; text: string } | undefined {
  if (!(target instanceof Element)) return undefined;
  const element = target.closest<HTMLElement>("[data-tip]");
  const text = element?.dataset.tip;
  return element && text ? { element, text } : undefined;
}

export function Tooltip() {
  const [tip, setTip] = useState<TooltipState | undefined>(undefined);
  const tipRef = useRef<HTMLDivElement | null>(null);

  // The rough clamp only prevents a first-paint overflow; the layout effect
  // below corrects the position using the tooltip's real width.
  useLayoutEffect(() => {
    if (!tip) return;
    const element = tipRef.current;
    if (!element) return;
    const half = element.offsetWidth / 2;
    const left = Math.min(Math.max(tip.anchor, half + 8), window.innerWidth - half - 8);
    if (Math.abs(left - tip.left) > 0.5) setTip((current) => (current ? { ...current, left } : current));
  }, [tip]);

  useEffect(() => {
    let timer: number | undefined;
    const hide = (): void => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      setTip(undefined);
    };
    const place = (element: HTMLElement, text: string): void => {
      const rect = element.getBoundingClientRect();
      const below = rect.top < 120;
      const anchor = rect.left + rect.width / 2;
      const roughHalf = Math.min(160, window.innerWidth / 2);
      const left = Math.min(Math.max(anchor, roughHalf), window.innerWidth - roughHalf);
      setTip({ text, anchor, left, top: below ? rect.bottom + 8 : rect.top - 8, below });
    };
    const onOver = (event: PointerEvent): void => {
      const found = findTip(event.target);
      if (!found) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        place(found.element, found.text);
      }, 180);
    };
    const onOut = (event: PointerEvent): void => {
      if (findTip(event.target)) hide();
    };
    const onFocus = (event: FocusEvent): void => {
      const found = findTip(event.target);
      if (found) place(found.element, found.text);
    };
    const onBlur = (): void => hide();
    const onScroll = (): void => hide();
    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerout", onOut);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", onBlur);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", onBlur);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, []);

  if (!tip) return null;
  return createPortal(
    <div
      ref={tipRef}
      className={`hover-tip${tip.below ? " is-below" : ""}`}
      role="tooltip"
      style={{ left: tip.left, top: tip.top }}
    >
      {tip.text}
    </div>,
    document.body,
  );
}

export default Tooltip;
