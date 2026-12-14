import { useEffect, useState } from "react";

/**
 * Keeps content mounted for `duration` ms after `open` turns false so an exit
 * animation can run. Returns whether the content should be rendered.
 */
export function useDelayedUnmount(open: boolean, duration = 250): boolean {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    if (!mounted) return;
    const timer = window.setTimeout(() => setMounted(false), duration);
    return () => window.clearTimeout(timer);
  }, [open, mounted, duration]);
  return open || mounted;
}
