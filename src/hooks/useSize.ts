import { useCallback, useRef, useState } from 'react';

/** Measures an element with a ResizeObserver. Attach the returned callback ref. */
export function useSize<T extends HTMLElement>(): [
  (node: T | null) => void,
  { width: number; height: number },
] {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!node) return;
    observer.current = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      // A document in a background tab is display: none and measures 0 × 0. Keep its last real
      // size, so it comes back laid out as it was instead of rebuilding from nothing.
      if (width === 0 && height === 0 && !node.isConnected) return;
      if (width === 0 && height === 0 && node.offsetParent === null) return;
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    });
    observer.current.observe(node);
  }, []);
  return [ref, size];
}
