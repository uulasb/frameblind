import { useEffect, useMemo, useRef, useState } from 'react';
import { useCaptures } from '../hooks/useCaptures';
import { useFilmExtractor } from '../hooks/useFilmExtractor';
import { useFilmstrip } from '../hooks/useFilmstrip';
import { useSize } from '../hooks/useSize';
import { strategies } from '../lib/sampling';
import { disposeVideo, loadVideo, type LoadedVideo } from '../lib/video/loadVideo';
import { AlertIcon, Logo } from './icons';

interface Props {
  onFile: (file: File) => void;
  /** Asks for a saved project file. */
  onProject?: () => void;
  /** Fallback when the preloaded sample is not ready: fetch and open it from scratch. */
  onSample: () => void;
  /** Hands the already decoded sample clip to the workspace. */
  onAdopt: (video: LoadedVideo) => void;
  loading: boolean;
  error: string | null;
  /** True after the last open video was closed: the page is the empty state, not a first visit. */
  returning?: boolean;
}

const SAMPLE_CLIP = 'sample/flash-12s.webm';
/** How long the film's decoder may sit unused before it is released. */
const FILM_IDLE_MS = 2000;
const DURATION = 12;
const EVENT = { start: 7.3, end: 7.7 };
const BUDGET = 8;

/**
 * Opening. The sentence is split by the thing it describes: "See what your video model" sits
 * above the sample clip's own frames, veiled except for eight sampled slits, and "never saw."
 * hangs from the 0.4 s flash that falls between two of them. Opening the sample carries both
 * the strip and those words into the workspace, where they stay.
 */
export function Opening({
  onFile,
  onProject,
  onSample,
  onAdopt,
  loading,
  error,
  returning,
}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [video, setVideo] = useState<LoadedVideo | null>(null);
  const adopted = useRef(false);
  const [bandRef, band] = useSize<HTMLDivElement>();

  // Decode the sample clip in the background, so the opening shows real frames and opens instantly.
  useEffect(() => {
    let alive = true;
    let loaded: LoadedVideo | null = null;
    void (async () => {
      try {
        const res = await fetch(import.meta.env.BASE_URL + SAMPLE_CLIP);
        if (!res.ok) return;
        const blob = await res.blob();
        loaded = await loadVideo(new File([blob], 'flash-12s.webm', { type: 'video/webm' }));
        if (alive) setVideo(loaded);
        else disposeVideo(loaded);
      } catch {
        // The opening still works without pictures; the button falls back to a normal load.
      }
    })();
    return () => {
      alive = false;
      if (loaded && !adopted.current) disposeVideo(loaded);
    };
  }, []);

  const filmH = Math.round(
    Math.min(200, window.innerHeight * 0.15, Math.max(92, band.width * 0.12)),
  );
  const thumbH = Math.round(filmH * 0.42);
  const view = useMemo(() => ({ start: 0, span: DURATION }), []);
  // The film is drawn once, so its decoder is let go as soon as it has been idle. The clip's own
  // decoder stays: it is the one the workspace takes over when the sample is opened.
  const filmExtractor = useFilmExtractor(video?.url ?? null, FILM_IDLE_MS);
  const film = useFilmstrip(
    filmExtractor,
    view,
    band.width,
    Math.round(filmH * (16 / 9) * 0.5),
    DURATION,
  );
  const times = useMemo(
    () =>
      strategies.uniform.sample(
        { duration: DURATION, budget: BUDGET },
        strategies.uniform.defaultConfig,
      ),
    [],
  );
  const getThumb = useCaptures(video?.extractor ?? null, times, 320);
  const pct = (t: number) => (t / DURATION) * 100;
  const evMid = pct((EVENT.start + EVENT.end) / 2);

  const open = () => {
    // The decoded clip can be handed over once; a second press while the workspace opens is not
    // a request for a second document.
    if (adopted.current) return;
    if (video && !loading) {
      adopted.current = true;
      onAdopt(video);
    } else onSample();
  };

  // A link ending in #sample opens straight into the sample clip, for demos and reviews.
  useEffect(() => {
    if (video && !returning && !adopted.current && window.location.hash === '#sample') {
      adopted.current = true;
      onAdopt(video);
    }
  }, [video, onAdopt, returning]);

  return (
    <main className="opening relative flex h-full min-h-0 flex-col overflow-y-auto overflow-x-hidden">
      <div className="ambient opacity-[0.12]" aria-hidden>
        {(() => {
          const c = getThumb(times[4]!);
          return c.status === 'ok' ? <img src={c.capture.url} alt="" /> : null;
        })()}
      </div>
      <div className="vignette" aria-hidden />

      <header className="relative z-10 flex h-14 shrink-0 items-center justify-between px-[clamp(20px,4vw,56px)]">
        <div className="flex items-center gap-2.5">
          <Logo />
          <span className="text-title font-semibold tracking-[-0.01em] [font-stretch:112%]">
            frameblind
          </span>
        </div>
        <span className="text-cap text-faint">
          Videos are decoded in this tab and never uploaded. Reloading closes them.
        </span>
      </header>

      <div className="relative z-10 my-auto flex flex-col px-[clamp(20px,4vw,56px)] py-8">
        <h1 className="opening-title text-display font-medium tracking-[-0.035em] [font-stretch:112%] [text-wrap:balance]">
          See what your <br />
          video model
          <span className="sr-only"> never saw.</span>
        </h1>

        <figure
          className="relative m-0 mt-[clamp(20px,4vh,44px)]"
          aria-label="Eight uniform samples across the 12 second sample clip. A 0.4 second red flash falls between two of them."
        >
          <div ref={bandRef} className="relative" style={{ height: thumbH + 14 + filmH }}>
            {/* Sampled frames, each tied to its slit. */}
            {times.map((t, i) => {
              const c = getThumb(t);
              return (
                <div
                  key={t}
                  className="opening-slit absolute top-0 -translate-x-1/2"
                  style={{ left: `${pct(t)}%`, animationDelay: `${300 + i * 55}ms` }}
                >
                  <div
                    className="relative overflow-hidden rounded-[8px] bg-raised shadow-[0_0_0_1px_rgb(255_255_255/0.12),0_10px_24px_-10px_rgb(0_0_0/0.9)]"
                    style={{ height: thumbH, width: Math.round(thumbH * (16 / 9)) }}
                  >
                    {c.status === 'ok' && (
                      <img
                        src={c.capture.url}
                        alt=""
                        className="expose h-full w-full object-cover"
                      />
                    )}
                  </div>
                  <div className="mx-auto h-[14px] w-px bg-white/35" />
                </div>
              );
            })}

            <div
              className="film absolute inset-x-0 bottom-0 overflow-hidden rounded-[14px] bg-film shadow-[0_0_0_1px_rgb(255_255_255/0.07),0_30px_60px_-30px_rgb(0_0_0/0.9)]"
              style={{ height: filmH, viewTransitionName: 'film-uniform' }}
            >
              <div className="film-veiled absolute inset-0">
                {film.tiles.map((tile) => {
                  const c = film.getCapture(tile.time);
                  return (
                    <div
                      key={tile.start}
                      className="absolute inset-y-0 overflow-hidden"
                      style={{
                        left: `${pct(tile.start)}%`,
                        width: `calc(${pct(tile.end - tile.start)}% + 1px)`,
                      }}
                    >
                      {c.status === 'ok' && (
                        <img
                          src={c.capture.url}
                          alt=""
                          className="expose h-full w-full object-cover"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="film-grain absolute inset-0" />

              {/* The flash, glowing through the veil each time the playhead crosses it. */}
              <div
                className="opening-event absolute inset-y-0 border-x border-event bg-event/25"
                style={{ left: `${pct(EVENT.start)}%`, width: `${pct(EVENT.end - EVENT.start)}%` }}
              />

              {times.map((t, i) => (
                <span
                  key={t}
                  className="opening-slit absolute inset-y-0 -ml-px w-0.5 bg-white shadow-[0_0_12px_1px_rgb(255_255_255/0.6)]"
                  style={{ left: `${pct(t)}%`, animationDelay: `${300 + i * 55}ms` }}
                />
              ))}
              <span className="opening-sweep absolute inset-y-0 -ml-px w-px bg-fg/70" />
            </div>
          </div>

          {/* The rest of the sentence hangs from the event. */}
          <div className="opening-never relative" style={{ ['--ev' as string]: `${evMid}%` }}>
            <span className="opening-leader absolute top-0 w-px bg-event" aria-hidden />
            <p
              className="opening-never-text text-display font-medium tracking-[-0.035em] text-fg [font-stretch:112%]"
              aria-hidden
            >
              <span style={{ viewTransitionName: 'never-saw' }}>never saw.</span>
            </p>
          </div>

          <figcaption className="opening-caption num text-cap text-muted">
            <span className="text-fg">Eight uniform samples</span> across a 12 s clip.{' '}
            <span className="text-event">A 0.4 s flash</span> falls between two of them.
          </figcaption>
        </figure>

        <div className="mt-[clamp(20px,4vh,40px)] flex flex-col gap-5">
          <p className="max-w-[54ch] text-title leading-relaxed text-muted [text-wrap:pretty]">
            {returning
              ? 'No videos are open. Open one or several local files, each in its own tab, or come back to the sample clip.'
              : 'When video-language models receive sampled frames, frame selection shapes the visual evidence available to them. Frameblind reveals where samples land, what falls between them, and how frames can be divided into visual patches.'}
          </p>
          <div className="flex min-h-10 flex-wrap items-center gap-3">
            {loading ? (
              <p className="pulse text-title text-muted" role="status">
                Reading the video and measuring its frame spacing…
              </p>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-primary !h-11 rounded-full !px-5 text-title"
                  onClick={open}
                  data-testid="load-sample"
                >
                  Open the sample clip
                </button>
                <button
                  type="button"
                  className="btn !h-11 rounded-full !px-5 text-title"
                  onClick={() => input.current?.click()}
                >
                  Choose a video
                </button>
                <span className="ml-1 text-muted">or drop an MP4 or WebM anywhere</span>
                {onProject && (
                  <button
                    type="button"
                    className="btn btn-quiet !h-11 rounded-full !px-4 text-title"
                    onClick={onProject}
                    data-testid="opening-project"
                  >
                    Open a project
                  </button>
                )}
              </>
            )}
            <input
              ref={input}
              type="file"
              multiple
              accept="video/mp4,video/webm,.mp4,.m4v,.webm"
              className="sr-only"
              aria-label="Choose video files"
              tabIndex={-1}
              data-testid="file-input"
              onChange={(e) => {
                for (const file of [...(e.target.files ?? [])]) onFile(file);
                e.target.value = '';
              }}
            />
          </div>
          {error && (
            <p
              role="alert"
              className="flex max-w-[70ch] items-baseline gap-2 text-title text-fault"
              data-testid="load-error"
            >
              <span className="translate-y-0.5">
                <AlertIcon size={16} />
              </span>
              {error} Choose another file, or open the sample clip.
            </p>
          )}
        </div>
      </div>
    </main>
  );
}
