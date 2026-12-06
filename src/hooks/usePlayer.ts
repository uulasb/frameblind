import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { clamp } from '../lib/time';
import { unloadVideo } from '../lib/video/extractor';

export interface Player {
  time: number;
  playing: boolean;
  seek: (t: number) => void;
  toggle: () => void;
}

/**
 * Mirrors the visible <video> element's clock into React state.
 *
 * While `suspended`, the element gives up its media so a document nobody is looking at holds
 * no decoder. The clock keeps its value, and the element is reloaded at that time on return.
 */
export function usePlayer(
  ref: RefObject<HTMLVideoElement | null>,
  src: string | null,
  /** Probed duration. Some recordings report `Infinity` on the element itself. */
  duration: number,
  suspended = false,
): Player {
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  /** The clock value to come back to, while the element holds no media. */
  const parkedAt = useRef<number | null>(null);

  useEffect(() => {
    const video = ref.current;
    setTime(0);
    setPlaying(false);
    if (!video || !src) return;
    let raf = 0;
    const sync = () => {
      if (parkedAt.current === null) setTime(video.currentTime);
    };
    const loop = () => {
      sync();
      raf = requestAnimationFrame(loop);
    };
    const onPlay = () => {
      setPlaying(true);
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(loop);
    };
    const onPause = () => {
      setPlaying(false);
      cancelAnimationFrame(raf);
      sync();
    };
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onPause);
    video.addEventListener('seeking', sync);
    video.addEventListener('seeked', sync);
    video.addEventListener('timeupdate', sync);
    return () => {
      cancelAnimationFrame(raf);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onPause);
      video.removeEventListener('seeking', sync);
      video.removeEventListener('seeked', sync);
      video.removeEventListener('timeupdate', sync);
      // A removed element keeps its decoder until it is collected, unless it is unloaded.
      queueMicrotask(() => {
        if (!video.isConnected) unloadVideo(video);
      });
    };
  }, [ref, src]);

  useEffect(() => {
    const video = ref.current;
    if (!video || !src) return;
    if (suspended) {
      if (parkedAt.current === null) parkedAt.current = video.currentTime;
      unloadVideo(video);
      return;
    }
    const at = parkedAt.current;
    if (at === null) return;
    const restore = () => {
      const to = parkedAt.current ?? at;
      parkedAt.current = null;
      video.currentTime = to;
      setTime(to);
    };
    const failed = () => {
      parkedAt.current = null;
    };
    video.addEventListener('loadedmetadata', restore, { once: true });
    video.addEventListener('error', failed, { once: true });
    video.src = src;
    return () => {
      video.removeEventListener('loadedmetadata', restore);
      video.removeEventListener('error', failed);
    };
  }, [ref, src, suspended]);

  const seek = useCallback(
    (t: number) => {
      const video = ref.current;
      const end = video && Number.isFinite(video.duration) ? video.duration : duration;
      if (parkedAt.current !== null && Number.isFinite(end)) {
        // No media yet: move the time it will come back to.
        parkedAt.current = clamp(t, 0, end);
        setTime(parkedAt.current);
        return;
      }
      if (!video || !Number.isFinite(end)) return;
      const target = clamp(t, 0, end);
      video.currentTime = target;
      setTime(target);
    },
    [ref, duration],
  );

  const toggle = useCallback(() => {
    const video = ref.current;
    if (!video) return;
    if (video.paused) {
      if (video.ended) video.currentTime = 0;
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }, [ref]);

  return { time, playing, seek, toggle };
}
