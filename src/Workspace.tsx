import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Inspector } from './components/Inspector';
import { NumberField } from './components/ui';
import {
  clampStageShare,
  DEFAULT_LAYOUT,
  foldAll,
  toggleFold,
  type WorkspaceLayout,
} from './lib/workspaceLayout';
import { MAX_BUDGET, MIN_BUDGET, STRATEGY_IDS } from './lib/sampling';
import { Measurements } from './components/Measurements';
import {
  AlertIcon,
  DownloadIcon,
  MeasureIcon,
  MinusIcon,
  PlusIcon,
  StrategyGlyph,
} from './components/icons';
import { activatesOnSpace, closeMenu, isTyping } from './components/pointer';
import { StageCanvas, type Channel } from './components/Stage';
import { STRATEGY_META } from './components/strategyMeta';
import { Timeline } from './components/Timeline';
import { XRay } from './components/XRay';
import { useCaptures } from './hooks/useCaptures';
import { usePreviewCapture } from './hooks/usePreviewCapture';
import { BetweenView } from './components/BetweenView';
import { CustomTimestampsDialog } from './components/CustomTimestamps';
import { lastVideoFrame, openingTarget, type BetweenTarget } from './lib/between';
import { useFilmExtractor } from './hooks/useFilmExtractor';
import { FramePool, PRIORITY } from './lib/video/pool';
import { FrameWell, type OnPeek, type Peek, type WellFrame } from './components/FrameWell';
import { useMedia } from './hooks/useMedia';
import { usePlayer } from './hooks/usePlayer';
import { hasDuration, isInsideEvent, normalizeEvent, type EventInterval } from './lib/coverage';
import { buildReport, downloadJson, reportFileName, type ExtractionRecord } from './lib/report';
import { algorithmTimes, type StrategyId } from './lib/sampling';
import { laneIds, laneOf, type LaneSamples } from './lib/sampling/lanes';
import { resolveSamples, type Sample } from './lib/sampling/overrides';
import { formatTime, roundTime } from './lib/time';
import type { LoadedVideo } from './lib/video/loadVideo';
import { activeEventOf, hasUnsavedWork, openingState, reducer, type State } from './state/store';
import { transition } from './transition';
import { usePictureChange } from './hooks/usePictureChange';
import type { ScanHold } from './lib/change/scanner';
import { summarizeChange, type FoundInterval } from './lib/change/summary';
import { ChangeLane } from './components/ChangeLane';
import {
  mediaFromMeta,
  projectFileName,
  scanFromProject,
  serializeProject,
  stateFromProject,
  type ProjectFile,
} from './lib/project/format';
import { contactSheet, downloadBlob, framesZip, stillAt } from './lib/export/frames';
import { configLine, singleFrameName } from './lib/export/manifest';

/** A project a document was reopened from; `measurements` is false for a different video. */
export interface OpenedProject {
  file: ProjectFile;
  measurements: boolean;
}

type Exporting = { what: string; done: number; total: number; ctl: AbortController };

const THUMB_SIZE = 480;
const INSPECT_SIZE = 1024;

export type View = 'sampling' | 'xray';

interface Props {
  /** Stable id of the document, used to keep element ids unique across open documents. */
  id: string;
  video: LoadedVideo;
  /** Only the active document listens to the keyboard, plays, and fills the title bar. */
  active: boolean;
  initialEvent: EventInterval | null;
  project?: OpenedProject | null;
  /** Names the film and its label for the arrival from the opening. */
  arrived: boolean;
  /** Where the active document puts its view switch and tools. */
  toolbar: HTMLElement | null;
  /** Reports whether this document holds work a reload would lose. */
  onDirty: (dirty: boolean) => void;
}

/** How long a document stays in the background before it releases its video decoders. */
const REST_AFTER_MS = 8000;
/** How long the film's decoder may sit unused before it is released. */
const FILM_IDLE_MS = 5000;

/**
 * One open video and everything about it: sampling settings, annotation, timeline zoom,
 * X-Ray state. It stays mounted while its tab is open, hidden when another tab is in front.
 */

export function Workspace({
  id,
  video,
  active,
  initialEvent,
  project = null,
  arrived,
  toolbar,
  onDirty,
}: Props) {
  const [opened, setOpened] = useState<State>(() => {
    const base = openingState(initialEvent, video.meta.duration);
    return project ? stateFromProject(project.file, base) : base;
  });
  const [state, dispatch] = useReducer(reducer, opened);
  // The event preset by the opening, unchanged; a project's events are the user's own.
  const [preset] = useState(() => (project ? undefined : opened.events[0]));
  const event = activeEventOf(state);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>(() => project?.file.workspace.view ?? 'sampling');
  const [measuring, setMeasuring] = useState(false);
  // How the workspace is arranged: folded lanes, Findings beside the footage, the footage's share.
  const [layout, setLayout] = useState<WorkspaceLayout>(
    () => project?.file.workspace.layout ?? DEFAULT_LAYOUT,
  );
  const { folded, findingsOpen, stageShare } = layout;
  const setStageShare = (share: number) =>
    setLayout((l) => ({ ...l, stageShare: clampStageShare(share) }));
  const splitRef = useRef<HTMLDivElement>(null);
  const [channel, setChannel] = useState<Channel>('source');
  const [xrayPanel, setXrayPanel] = useState<HTMLElement | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const wide = useMedia('(min-width: 1024px)');

  // A document left in the background gives up its three decoders after a pause. Its frames,
  // settings and clock stay; the decoders come back when it is brought to the front.
  const [resting, setResting] = useState(false);
  useEffect(() => {
    if (active) return setResting(false);
    const timer = setTimeout(() => setResting(true), REST_AFTER_MS);
    return () => clearTimeout(timer);
  }, [active]);
  const player = usePlayer(videoRef, video.url, video.meta.duration, resting);
  // Film frames are context that is only redrawn when the view changes, so its decoder rests
  // whenever it has been idle, even in the front document.
  const filmExtractor = useFilmExtractor(video.url, resting ? 0 : FILM_IDLE_MS);
  useEffect(() => video.extractor.parkWhenIdle(resting ? 0 : null), [video.extractor, resting]);
  // Both decoders serve whatever is most urgent: sampled frames first, film frames after.
  const pool = useMemo(() => new FramePool(), []);
  useEffect(
    () => pool.setWorkers(filmExtractor ? [video.extractor, filmExtractor] : [video.extractor]),
    [pool, video.extractor, filmExtractor],
  );
  const frames = useMemo(
    () => ({
      focus: pool.at(PRIORITY.focus),
      sample: pool.at(PRIORITY.sample),
      context: pool.at(PRIORITY.context),
    }),
    [pool],
  );
  const duration = video.meta.duration;
  // The picture change scan plays only while nothing waits for a frame and the document is in front.
  const activeRef = useRef(active);
  activeRef.current = active;
  const holdScan = useCallback(
    (): ScanHold => (!activeRef.current ? 'background' : pool.pending > 0 ? 'extraction' : null),
    [pool],
  );
  const [change, changeControls] = usePictureChange(
    video.url,
    duration,
    holdScan,
    project?.measurements && project.file.pictureChange
      ? scanFromProject(project.file.pictureChange)
      : null,
  );
  const framePeriod = video.meta.frameRate.framePeriod;
  // Measured the first time Between opens: where the video ends, if before the clip does.
  const [endFrame, setEndFrame] = useState<{ of: unknown; at: number | null } | null>(null);

  // A tab that goes to the back stops playing; its playhead stays where it was.
  useEffect(() => {
    if (!active) videoRef.current?.pause();
  }, [active]);

  // A finished scan is work too: it took minutes and a reload would lose it.
  const [savedScan, setSavedScan] = useState(change);
  const dirty =
    hasUnsavedWork(state, opened) ||
    (change !== savedScan &&
      change.status !== 'scanning' &&
      (change.rows.length > 0 || savedScan.rows.length > 0));
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  const samples = useMemo<LaneSamples>(() => {
    const input = { duration, budget: state.budget };
    const { uniform, random, rate, custom } = state;
    const configs = { uniform, random, rate, custom };
    return Object.fromEntries(
      state.lanes.map((id) => [
        id,
        resolveSamples(algorithmTimes(id, input, configs), state.overrides[id]),
      ]),
    );
  }, [
    duration,
    state.budget,
    state.uniform,
    state.random,
    state.rate,
    state.custom,
    state.overrides,
    state.lanes,
  ]);

  const [customOpen, setCustomOpen] = useState(false);
  const [laneMenuAt, setLaneMenuAt] = useState<CSSProperties | null>(null);
  // Every lane can show frames; folding is a layout choice, so an older project's compare switch is moot.
  const shown = state.lanes;
  // Between samples: opened on demand in place of the timeline, so the picture keeps its size.
  const [between, setBetween] = useState<{
    open: boolean;
    strategy: StrategyId;
    target: BetweenTarget;
  } | null>(null);
  const wantsEnd = between !== null;
  useEffect(() => {
    if (!wantsEnd) return;
    let live = true;
    const source = video.extractor;
    void source.endFrame().then((at) => live && setEndFrame({ of: source, at }));
    return () => {
      live = false;
    };
  }, [wantsEnd, video.extractor]);
  const videoEnd =
    endFrame?.of === video.extractor ? lastVideoFrame(endFrame.at, duration, framePeriod) : null;
  // Between can show the strategy whose lane is hidden, so its samples are drawn too.
  const betweenStrategy = between?.open ? between.strategy : null;
  const thumbTimes = useMemo(
    () => [
      ...new Set(
        [state.active, ...shown, ...(betweenStrategy ? [betweenStrategy] : [])].flatMap((s) =>
          laneOf(samples, s).map((x) => x.time),
        ),
      ),
    ],
    [samples, shown, state.active, betweenStrategy],
  );
  const getThumb = useCaptures(frames.sample, thumbTimes, THUMB_SIZE);

  // A newly opened clip starts on its first sample, so the held frames have something to show.
  const firstSample = laneOf(samples, state.active)[0]?.time;
  useEffect(() => {
    if (firstSample !== undefined) player.seek(firstSample);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video.url]);

  const selection = state.selection;
  const selected = selection
    ? (laneOf(samples, selection.strategy).find((s) => s.baseIndex === selection.baseIndex) ?? null)
    : null;
  const inspectTimes = useMemo(() => (selected ? [selected.time] : []), [selected?.time]); // eslint-disable-line react-hooks/exhaustive-deps
  const getLarge = useCaptures(frames.focus, inspectTimes, INSPECT_SIZE);

  const select = useCallback(
    (strategy: StrategyId, sample: Sample) => {
      dispatch({ type: 'select', selection: { strategy, baseIndex: sample.baseIndex } });
      player.seek(sample.time);
    },
    [player],
  );

  // While a sample is dragged, extract the frame at the timestamp it would land on.
  const [peek, setPeek] = useState<Peek | null>(null);
  const onPeek = useCallback<OnPeek>(
    (next, owner) =>
      setPeek(
        (cur) =>
          next ??
          (cur && cur.source === owner.source && cur.strategy === owner.strategy ? null : cur),
      ),
    [],
  );
  // While a sample is dragged, the frame at the pointer's position is previewed. A drag moves
  // faster than any decoder, so this never chases it: one preview in flight, latest position next.
  const preview = usePreviewCapture(frames.focus, THUMB_SIZE);
  const getPreview = preview.get;
  const setPreviewTime = preview.setTime;

  /** Manual replacement by dragging a sample along its lane. */
  const moveSample = useCallback((strategy: StrategyId, sample: Sample, time: number) => {
    dispatch({ type: 'replace', strategy, baseIndex: sample.baseIndex, time: roundTime(time) });
    dispatch({ type: 'select', selection: { strategy, baseIndex: sample.baseIndex } });
  }, []);

  const replaceSelected = useCallback(
    (time: number) => {
      if (!selection) return;
      dispatch({ type: 'replace', ...selection, time: roundTime(time) });
    },
    [selection],
  );

  const changeSummary = useMemo(
    () =>
      change.status === 'off'
        ? null
        : summarizeChange(change.rows, duration, change.endedAt, samples),
    [change.status, change.rows, change.endedAt, duration, samples],
  );
  const exportReport = useCallback(() => {
    const extraction = (t: number): ExtractionRecord => {
      const thumb = getThumb(t);
      const c = thumb.status === 'ok' ? thumb : getLarge(t).status === 'ok' ? getLarge(t) : thumb;
      if (c.status === 'ok') {
        return {
          status: 'ok',
          reportedSec: c.capture.reported,
          mediaTimeSec: c.capture.presented,
        };
      }
      if (c.status === 'failed') {
        return { status: 'failed', reportedSec: null, mediaTimeSec: null, error: c.error };
      }
      return { status: 'not-extracted', reportedSec: null, mediaTimeSec: null };
    };
    const report = buildReport({
      video: video.meta,
      budget: state.budget,
      active: state.active,
      uniform: state.uniform,
      random: state.random,
      rate: state.rate,
      custom: state.custom,
      samples,
      events: state.events,
      activeEvent: state.activeEvent,
      xray: state.xray,
      extraction,
      pictureChange: { scan: change, summary: changeSummary },
    });
    downloadJson(report, reportFileName(video.meta.fileName));
  }, [video, state, samples, getThumb, getLarge, change, changeSummary]);

  const saveProject = useCallback(async () => {
    let media;
    try {
      media = mediaFromMeta(
        { ...video.meta, frameRate: await video.frameRate },
        await video.fingerprint,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The project could not be saved.');
      return;
    }
    const file = serializeProject({
      state,
      media,
      view,
      layout,
      pictureChange: change,
      derived: {
        unscanned: changeSummary?.unmeasured ?? [],
        coarse: changeSummary?.coarse ?? [],
      },
    });
    downloadJson(file, projectFileName(video.meta.fileName));
    setOpened(state);
    setSavedScan(change);
  }, [state, video, view, layout, change, changeSummary]);

  // Frame exports decode again at the video's own resolution on the sample decoder.
  const [exporting, setExporting] = useState<Exporting | null>(null);
  const saveStill = useCallback(
    async (kind: 'sample' | 'context', time: number, strategy?: StrategyId, number?: number) => {
      const ctl = new AbortController();
      setExporting({
        what: kind === 'sample' ? 'Sampled frame' : 'Context frame',
        done: 0,
        total: 1,
        ctl,
      });
      try {
        const { blob } = await stillAt(video.extractor, time, ctl.signal);
        if (!ctl.signal.aborted)
          downloadBlob(blob, singleFrameName(video.meta.fileName, kind, time, strategy, number));
      } catch (e) {
        if (!ctl.signal.aborted)
          setError(e instanceof Error ? e.message : 'The frame could not be saved.');
      } finally {
        setExporting((x) => (x?.ctl === ctl ? null : x));
      }
    },
    [video],
  );
  const exportLane = useCallback(
    async (as: 'zip' | 'sheet') => {
      const strategy = state.active;
      const meta = STRATEGY_META[strategy];
      const ctl = new AbortController();
      const what = as === 'zip' ? `${meta.label} frames` : `${meta.label} contact sheet`;
      setExporting({ what, done: 0, total: 0, ctl });
      try {
        const frameRate = await video.frameRate;
        const input = {
          source: video.extractor,
          strategy,
          strategyLabel: meta.label,
          config: configLine(strategy, state),
          media: mediaFromMeta({ ...video.meta, frameRate }, await video.fingerprint),
          presentedTime: frameRate.presentedTime,
          samples: laneOf(samples, strategy),
          signal: ctl.signal,
          onProgress: (done: number, total: number) =>
            setExporting((x) => (x?.ctl === ctl ? { ...x, done, total } : x)),
        };
        const base = `${video.meta.fileName.replace(/\.[^.]+$/, '') || 'video'}_${strategy}`;
        const blob =
          as === 'zip'
            ? await framesZip(input)
            : await contactSheet({
                ...input,
                color:
                  getComputedStyle(document.documentElement)
                    .getPropertyValue(`--color-${strategy}`)
                    .trim() || 'white',
              });
        if (!ctl.signal.aborted)
          downloadBlob(blob, `${base}_${as === 'zip' ? 'frames.zip' : 'contact-sheet.png'}`);
      } catch (e) {
        if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : 'The export failed.');
      } finally {
        setExporting((x) => (x?.ctl === ctl ? null : x));
      }
    },
    [state, video, samples],
  );
  const saveRef = useRef(saveProject);
  saveRef.current = saveProject;
  const exportingRef = useRef(exporting);
  exportingRef.current = exporting;
  useEffect(() => () => exportingRef.current?.ctl.abort(), []);

  // Ctrl/Cmd+S saves the project of the document in front.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        // A field being typed in commits when it loses focus; save once that has landed.
        const typing = document.activeElement;
        if (typing instanceof HTMLInputElement || typing instanceof HTMLTextAreaElement) {
          typing.blur();
          setTimeout(() => void saveRef.current());
        } else void saveProject();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, saveProject]);

  const [named, setNamed] = useState(false);
  // The view being moved to: a view transition applies it a moment after the request.
  const viewTarget = useRef(view);
  useEffect(() => {
    viewTarget.current = view;
  }, [view]);
  const goTo = useCallback((next: View) => {
    viewTarget.current = next;
    flushSync(() => setNamed(true));
    transition(() => setView(next));
    setTimeout(() => setNamed(false), 700);
  }, []);

  // Measurements closes with Escape.
  useEffect(() => {
    if (!measuring || !active) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMeasuring(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [measuring, active]);

  // Keyboard shortcuts, for the document in front only.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      const step = framePeriod ?? 1 / 30;
      const list = laneOf(samples, state.active);
      const t = videoRef.current?.currentTime ?? 0;
      const ev = event;
      // In Token X-Ray only frame stepping applies: the player and the event lane are not shown.
      if (view === 'xray' && e.key !== '[' && e.key !== ']') return;
      switch (e.key) {
        case ' ':
          if (activatesOnSpace(e.target)) return;
          player.toggle();
          break;
        case ',':
          player.seek(t - step);
          break;
        case '.':
          player.seek(t + step);
          break;
        case '[': {
          const prev = [...list].reverse().find((s) => s.time < t - 1e-4);
          if (prev) select(state.active, prev);
          break;
        }
        case ']': {
          const next = list.find((s) => s.time > t + 1e-4);
          if (next) select(state.active, next);
          break;
        }
        case 'i':
        case 'I':
          dispatch({
            type: 'event',
            event: normalizeEvent({ start: t, end: ev ? Math.max(ev.end, t) : t + 0.5 }, duration),
          });
          break;
        case 'o':
        case 'O':
          dispatch({
            type: 'event',
            event: normalizeEvent(
              { start: ev ? Math.min(ev.start, t) : t - 0.5, end: t },
              duration,
            ),
          });
          break;
        case 'r':
        case 'R':
          replaceSelected(t);
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    active,
    framePeriod,
    samples,
    state.active,
    event,
    duration,
    player,
    select,
    replaceSelected,
    view,
  ]);

  const meta = video.meta;
  const aspect = meta.width / meta.height;
  const xrayStrategy = selection?.strategy ?? state.active;
  const large = selected ? getLarge(selected.time) : ({ status: 'pending' } as const);
  const picked =
    selection && selected
      ? {
          strategy: selection.strategy,
          sample: selected,
          count: laneOf(samples, selection.strategy).length,
        }
      : null;
  const held = Object.fromEntries(
    laneIds(samples).map((s) => [
      s,
      [...laneOf(samples, s)].reverse().find((x) => x.time <= player.time + 1e-6) ?? null,
    ]),
  ) as Record<StrategyId, Sample | null>;
  // A held frame is whichever sample the playhead last passed, so it changes during playback.
  const peeked = !peek
    ? null
    : peek.source === 'held'
      ? held[peek.strategy]
      : laneOf(samples, peek.strategy).find((x) => x.baseIndex === peek.baseIndex);
  const eventNow = isInsideEvent(player.time, event);

  // The queue follows what is being looked at. While the clip plays, frames nearest the
  // playhead are the most likely to be wanted next; paused, the selection is the center
  // instead. The selected or pointed-at sample's own frame is served as focus work wherever
  // it sits in the queue. None of this reorders or cancels anything already running.
  const pointedTime = peek && peek.time === undefined && peeked ? peeked.time : null;
  useEffect(() => {
    pool.setFocusTime(player.playing ? player.time : (selected?.time ?? player.time));
  }, [pool, player.playing, player.time, selected?.time]);
  useEffect(() => {
    pool.setHotTimes(
      [selected?.time, pointedTime].filter((t): t is number => typeof t === 'number'),
    );
  }, [pool, selected?.time, pointedTime]);
  // A document in the background starts no new extractions. What is running finishes; the
  // rest of its queue waits and resumes when the document comes back to the front.
  useEffect(() => {
    pool.setPaused(!active);
  }, [pool, active]);

  // Whichever extraction of a frame is ready first: the focus-priority large one usually
  // lands before the thumbnail queued with the other samples.
  const pickCap = (t: number) => {
    const thumb = getThumb(t);
    if (thumb.status === 'ok') return thumb;
    const big = getLarge(t);
    return big.status === 'ok' ? big : thumb;
  };
  const wellFrame: WellFrame | null =
    peek && peeked
      ? {
          strategy: peek.strategy,
          index: peeked.index,
          count: laneOf(samples, peek.strategy).length,
          time: peek.time ?? peeked.time,
          cap: peek.time === undefined ? pickCap(peeked.time) : getPreview(peek.time),
          role: peek.time !== undefined ? 'moving' : peek.source === 'held' ? 'held' : 'pointed',
          age: player.time - peeked.time,
          stale: peek.source === 'held' && eventNow && peeked.time < event!.start,
          delta: peek.time === undefined ? undefined : peek.time - peeked.time,
        }
      : picked
        ? {
            strategy: picked.strategy,
            index: picked.sample.index,
            count: picked.count,
            time: picked.sample.time,
            cap: pickCap(picked.sample.time),
            role: 'selected',
          }
        : null;
  const betweenOpen = !!between?.open && view === 'sampling';
  // An event target remembers the event's middle, where it falls back to if the event goes.
  const eventMid = event && hasDuration(event) ? (event.start + event.end) / 2 : null;
  useEffect(() => {
    if (eventMid === null) return;
    setBetween((b) =>
      b && b.target.kind === 'event' && b.target.time !== eventMid
        ? { ...b, target: { kind: 'event', time: eventMid } }
        : b,
    );
  }, [eventMid]);
  const openBetweenAt = useCallback(
    (i: FoundInterval) =>
      setBetween({
        open: true,
        strategy: state.active,
        target: { kind: 'moment', time: (i.start + i.end) / 2 },
      }),
    [state.active],
  );
  const markChange = useCallback(
    (i: FoundInterval) =>
      dispatch({
        type: 'event-add',
        event: { start: roundTime(i.start), end: roundTime(i.end) },
        label: `Change at ${formatTime(i.start)}`,
      }),
    [],
  );

  // Off while the view tabs are walked with the arrow keys, so focus stays on the tabs.
  const [betweenFocus, setBetweenFocus] = useState(true);
  const openBetween = useCallback(() => {
    // Reopened, it shows what it showed when closed.
    if (between) return setBetween({ ...between, open: true });
    const strategy = selection?.strategy ?? state.active;
    setBetween({
      open: true,
      strategy,
      target: openingTarget(
        laneOf(samples, strategy),
        duration,
        event,
        selection?.strategy === strategy ? selected : null,
      ),
    });
  }, [between, selection, state.active, event, samples, duration, selected]);
  const closeBetween = useCallback(
    (refocus = true) => {
      setBetweenFocus(true);
      setBetween((b) => (b ? { ...b, open: false } : b));
      // Back to where it was opened from, once the timeline is shown again.
      if (refocus)
        requestAnimationFrame(() => document.getElementById(`tab-${id}-between`)?.focus());
    },
    [id],
  );
  const betweenKeys = useRef({ betweenOpen, openBetween, closeBetween, active, measuring });
  betweenKeys.current = { betweenOpen, openBetween, closeBetween, active, measuring };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = betweenKeys.current;
      if (!k.active || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (isTyping(e.target)) return;
      if (e.key === 'b' || e.key === 'B') (k.betweenOpen ? k.closeBetween : k.openBetween)();
      // Escape closes the topmost layer only: the Measurements drawer before Between.
      else if (e.key === 'Escape' && k.betweenOpen && !k.measuring) k.closeBetween();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // Saving acts on the selected sample, so it is offered while the well shows that sample.
  const saveSelected =
    selection &&
    picked &&
    wellFrame &&
    wellFrame.role !== 'moving' &&
    wellFrame.strategy === picked.strategy &&
    wellFrame.index === picked.sample.index
      ? () => void saveStill('sample', picked.sample.time, picked.strategy, picked.sample.index + 1)
      : undefined;
  const well =
    view === 'sampling' ? (
      <>
        <FrameWell
          frame={wellFrame}
          layout="row"
          aspect={aspect}
          onSave={saveSelected}
          saving={exporting !== null}
        />
      </>
    ) : null;
  const stageChannel: Channel =
    channel !== 'source' && !shown.includes(channel) ? 'source' : channel;
  const glowSample = view === 'xray' ? selected : held[state.active];
  const glow = glowSample ? getThumb(glowSample.time) : null;

  // The document's own controls, shown in the title bar while this document is in front.
  const laneCount = laneOf(samples, state.active).length;
  const busy = exporting !== null;
  const exportItems = (
    <>
      <button
        type="button"
        className="menu-item"
        onClick={(e) => {
          closeMenu(e.currentTarget);
          void saveProject();
        }}
        data-testid="save-project"
        title="Settings, events and measurements in a .frameblind.json file. The video is not included. (Ctrl/⌘+S)"
      >
        <DownloadIcon /> Save project
      </button>
      <button
        type="button"
        className="menu-item"
        onClick={(e) => {
          closeMenu(e.currentTarget);
          exportReport();
        }}
        data-testid="export-report"
        title="Download a JSON report of this video's sampling, event and coverage"
      >
        <DownloadIcon /> Report (JSON)
      </button>
      <button
        type="button"
        className="menu-item"
        disabled={busy || laneCount === 0}
        onClick={(e) => {
          closeMenu(e.currentTarget);
          void exportLane('zip');
        }}
        data-testid="export-frames"
        title="Every sampled frame of the active lane at source resolution, as PNGs in a ZIP with a manifest"
      >
        <DownloadIcon /> {STRATEGY_META[state.active].label} frames (ZIP)
      </button>
      <button
        type="button"
        className="menu-item"
        disabled={busy || laneCount === 0}
        onClick={(e) => {
          closeMenu(e.currentTarget);
          void exportLane('sheet');
        }}
        data-testid="export-sheet"
        title="One PNG of the active lane's sampled frames, captioned with sample numbers and timestamps"
      >
        <DownloadIcon /> {STRATEGY_META[state.active].label} contact sheet
      </button>
      <p className="menu-note">Projects keep settings and measurements, not the video.</p>
    </>
  );
  const tabs = [
    [
      'sampling',
      'Lanes',
      view === 'sampling' && !betweenOpen,
      () => (viewTarget.current !== 'sampling' && goTo('sampling'), closeBetween(false)),
    ],
    [
      'between',
      'Between',
      view === 'sampling' && betweenOpen,
      () => (viewTarget.current !== 'sampling' && goTo('sampling'), openBetween()),
    ],
    ['xray', 'Token X-Ray', view === 'xray', () => goTo('xray')],
  ] as const;
  const tools = (
    <div className="flex items-center gap-1.5">
      <div
        role="tablist"
        aria-label="Views"
        className="flex rounded-full bg-white/[0.04] p-1 shadow-[inset_0_0_0_1px_rgb(255_255_255/0.06)]"
      >
        {tabs.map(([k, label, on, go], i) => (
          <button
            key={k}
            type="button"
            role="tab"
            id={`tab-${id}-${k}`}
            aria-selected={on}
            aria-controls={`${k === 'sampling' ? 'stage' : k}-${id}`}
            tabIndex={on ? 0 : -1}
            data-testid={k === 'between' ? 'open-between' : `view-${k}`}
            onClick={() => !on && go()}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
              e.preventDefault();
              const n = (i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
              setBetweenFocus(false);
              tabs[n]![3]();
              document.getElementById(`tab-${id}-${tabs[n]![0]}`)?.focus();
            }}
            className={`h-7 whitespace-nowrap rounded-full px-3.5 font-medium transition-colors duration-150 ease-out ${
              on ? 'bg-fg text-ground' : 'text-muted hover:text-fg'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {exporting && (
        <span className="flex items-center gap-1.5" data-testid="exporting">
          <span role="status" className="num text-cap text-muted">
            {exporting.what}
            {exporting.total > 1 ? ` ${exporting.done}/${exporting.total}` : '…'}
          </span>
          <button
            type="button"
            className="btn btn-quiet !h-7 px-2"
            onClick={() => exporting.ctl.abort()}
            data-testid="exporting-cancel"
          >
            Cancel
          </button>
        </span>
      )}
      <span className="mx-1 h-5 w-px bg-white/10 max-lg:hidden" aria-hidden />
      <button
        type="button"
        className="btn btn-quiet h-8 gap-2 px-2.5 max-lg:hidden"
        aria-pressed={measuring}
        onClick={() => setMeasuring((m) => !m)}
        title="Every figure behind the timeline, in a side drawer"
      >
        <MeasureIcon />
        <span className="max-[1365px]:sr-only">Measurements</span>
      </button>
      <details className="menu relative max-lg:hidden">
        <summary
          className="btn btn-quiet h-8 list-none gap-2 px-2.5"
          data-testid="export"
          title="Save the project, or export the report and frames"
        >
          <DownloadIcon />
          <span className="max-[1365px]:sr-only">Save and export</span>
        </summary>
        <div className="menu-panel right-0">{exportItems}</div>
      </details>
      {/* Below laptop width the two tools fold into the document menu. */}
      <details className="menu relative lg:hidden">
        <summary className="btn btn-quiet btn-icon h-8 w-8 list-none" aria-label="Document tools">
          <span aria-hidden className="text-title leading-none">
            ⋯
          </span>
        </summary>
        <div className="menu-panel right-0">
          <button
            type="button"
            className="menu-item"
            onClick={(e) => {
              setMeasuring((m) => !m);
              closeMenu(e.currentTarget);
            }}
          >
            <MeasureIcon /> {measuring ? 'Hide measurements' : 'Measurements'}
          </button>
          <div className="menu-sep" />
          {exportItems}
        </div>
      </details>
    </div>
  );

  const inspector = (
    <Inspector
      state={state}
      dispatch={dispatch}
      samples={samples}
      duration={duration}
      fileName={meta.fileName}
      time={player.time}
      selected={picked}
      onReplace={replaceSelected}
      onRestore={() => selection && dispatch({ type: 'resetOverrides', ...selection })}
      onInspect={() => goTo('xray')}
      onInspectNearest={(strategy, sample) => {
        dispatch({ type: 'active', strategy });
        select(strategy, sample);
      }}
      well={wide ? well : undefined}
    />
  );
  const missing = STRATEGY_IDS.filter((lane) => !state.lanes.includes(lane));
  const allFolded = state.lanes.every((lane) => folded.includes(lane));
  const budgetControl = (
    <>
      <span className="workbar-label">Frames</span>
      <button
        type="button"
        className="btn btn-icon h-7 w-7 rounded-full"
        aria-label="One frame fewer"
        disabled={state.budget <= MIN_BUDGET}
        onClick={() => dispatch({ type: 'budget', budget: state.budget - 1 })}
      >
        <MinusIcon />
      </button>
      <NumberField
        label="Frame budget value"
        hideLabel
        className="budget-field w-[46px]"
        value={state.budget}
        min={MIN_BUDGET}
        max={MAX_BUDGET}
        onChange={(budget) => dispatch({ type: 'budget', budget })}
      />
      <button
        type="button"
        className="btn btn-icon h-7 w-7 rounded-full"
        aria-label="One frame more"
        disabled={state.budget >= MAX_BUDGET}
        onClick={() => dispatch({ type: 'budget', budget: state.budget + 1 })}
      >
        <PlusIcon />
      </button>
    </>
  );
  const workbar = (
    <div className="workbar" role="group" aria-label="Frame budget and lanes">
      {budgetControl}
      <span className="flex-1" />
      <button
        type="button"
        className="lane-fold btn btn-quiet btn-icon h-7 w-7"
        aria-label={allFolded ? 'Expand every lane' : 'Collapse every lane'}
        title={allFolded ? 'Expand every lane' : 'Collapse every lane'}
        aria-expanded={!allFolded}
        data-testid="fold-all"
        onClick={() => setLayout((l) => ({ ...l, folded: foldAll(l.folded, state.lanes) }))}
      >
        <span aria-hidden className="lane-fold-mark lane-fold-all" />
      </button>
      {(missing.length > 0 || change.status === 'off') && (
        <details
          className="menu relative"
          onToggle={(e) => {
            // The timeline scrolls and would clip the menu; it is placed on the page instead.
            const el = e.currentTarget;
            const r = el.querySelector('summary')!.getBoundingClientRect();
            setLaneMenuAt(
              el.open && wide
                ? {
                    top: r.bottom + 6,
                    left: r.left,
                    maxHeight: window.innerHeight - r.bottom - 12,
                    overflowY: 'auto',
                  }
                : null,
            );
          }}
        >
          <summary
            className="btn h-7 list-none gap-1.5 px-2.5"
            data-testid="add-lane"
            title="Add a sampling lane or the Picture change lane"
          >
            <PlusIcon /> Lane
          </summary>
          <div
            className="menu-panel left-0"
            style={laneMenuAt ? { position: 'fixed', ...laneMenuAt } : undefined}
          >
            {missing.map((lane) => (
              <button
                key={lane}
                type="button"
                className="menu-item"
                data-testid={`add-lane-${lane}`}
                onClick={(e) => {
                  closeMenu(e.currentTarget);
                  if (lane === 'custom' && !state.custom.raw.trim()) setCustomOpen(true);
                  else dispatch({ type: 'lane', strategy: lane, on: true });
                }}
              >
                <StrategyGlyph id={lane} color={STRATEGY_META[lane].color} size={12} />
                {lane === 'custom' ? 'Custom timestamps' : STRATEGY_META[lane].label}
              </button>
            ))}
            {change.status === 'off' && (
              <>
                {missing.length > 0 && <div className="menu-sep" />}
                <button
                  type="button"
                  className="menu-item"
                  data-testid="add-picture-change"
                  onClick={(e) => {
                    closeMenu(e.currentTarget);
                    changeControls.scan(4);
                  }}
                >
                  <span aria-hidden className="change-mark" />
                  Picture change (scan at 4×)
                </button>
              </>
            )}
          </div>
        </details>
      )}
    </div>
  );
  const stageSection = (
    <section
      id={`stage-${id}`}
      role="tabpanel"
      aria-labelledby={`tab-${id}-sampling`}
      className={`console-stage panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden max-lg:flex-none ${
        view === 'xray' ? 'hidden' : ''
      }`}
    >
      {/* The player stays mounted in both views so playback and its clock never restart. */}
      <StageCanvas
        videoRef={videoRef}
        src={video.url}
        player={player}
        aspect={aspect}
        duration={duration}
        frameStep={framePeriod ?? 1 / 30}
        channel={stageChannel}
        onChannel={setChannel}
        shown={shown}
        samples={samples}
        held={held}
        event={event}
        getCapture={getThumb}
        onSelect={select}
        onPeek={onPeek}
        meta={meta}
        onError={() => setError('The browser stopped decoding this video during playback.')}
      />
    </section>
  );
  return (
    <main
      className={`console relative z-10 min-h-0 flex-1 flex-col gap-2.5 ${active ? 'flex' : 'hidden'}`}
      data-testid="workspace"
      data-active={active}
    >
      {active && toolbar && createPortal(tools, toolbar)}
      <CustomTimestampsDialog
        open={customOpen}
        config={state.custom}
        duration={duration}
        onClose={() => setCustomOpen(false)}
        onApply={(config) => {
          dispatch({ type: 'custom', config });
          dispatch({ type: 'lane', strategy: 'custom', on: true });
          setCustomOpen(false);
        }}
      />
      <div className="ambient" aria-hidden>
        {glow?.status === 'ok' && <img src={glow.capture.url} alt="" />}
      </div>
      <h1 className="sr-only">Frameblind workspace: {meta.fileName}</h1>
      {error && (
        <div
          role="alert"
          className="glass relative mx-0.5 flex items-center justify-between gap-3 rounded-[12px] px-4 py-2 text-fault"
        >
          <span className="flex items-center gap-2">
            <AlertIcon />
            {error}
          </span>
          <button type="button" className="btn btn-quiet !h-7" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 gap-2.5 max-lg:flex-col">
        <div ref={splitRef} className="console-col flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
          <div
            className={`console-top flex min-h-0 flex-1 gap-2.5 max-lg:flex-none max-lg:flex-col ${view === 'xray' ? 'hidden' : ''}`}
            style={
              wide && !betweenOpen ? { flex: `0 0 calc((100% - 10px) * ${stageShare})` } : undefined
            }
          >
            {stageSection}
            {view === 'sampling' && (
              <button
                type="button"
                className="side-toggle"
                aria-expanded={findingsOpen}
                aria-label={findingsOpen ? 'Collapse findings' : 'Show findings'}
                title={findingsOpen ? 'Collapse findings' : 'Show findings'}
                data-testid="toggle-findings"
                onClick={() => setLayout((l) => ({ ...l, findingsOpen: !l.findingsOpen }))}
              >
                <span aria-hidden className="side-mark" />
                {!findingsOpen && <span className="side-label">Findings</span>}
              </button>
            )}
            {view === 'sampling' && (findingsOpen || !wide) && inspector}
          </div>
          {wide && view === 'sampling' && !betweenOpen && (
            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize the footage and the timeline"
              aria-valuemin={30}
              aria-valuemax={72}
              aria-valuenow={Math.round(stageShare * 100)}
              tabIndex={0}
              className="stage-split"
              data-testid="split"
              title="Drag to resize. Double-click to reset."
              onDoubleClick={() => setStageShare(DEFAULT_LAYOUT.stageShare)}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
                e.preventDefault();
                setStageShare(stageShare + (e.key === 'ArrowDown' ? 0.03 : -0.03));
              }}
              onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
              onPointerMove={(e) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId) || !splitRef.current) return;
                const r = splitRef.current.getBoundingClientRect();
                setStageShare((e.clientY - r.top) / r.height);
              }}
            />
          )}
          {between && (
            <section
              id={`between-${id}`}
              role="tabpanel"
              aria-labelledby={`tab-${id}-between`}
              className={`panel shrink-0 ${betweenOpen ? '' : 'hidden'}`}
            >
              <BetweenView
                open={betweenOpen}
                autoFocus={betweenFocus}
                budget={
                  betweenOpen && (
                    <span className="workbar-budget" role="group" aria-label="Frame budget">
                      {budgetControl}
                    </span>
                  )
                }
                strategy={between.strategy}
                // The target is a moment, so the other strategy opens on its gap around it.
                onStrategy={(strategy) => setBetween({ ...between, strategy })}
                strategies={state.lanes}
                samples={samples}
                target={between.target}
                onTarget={(target) => setBetween({ ...between, target })}
                event={event}
                duration={duration}
                framePeriod={framePeriod}
                videoEnd={videoEnd}
                aspect={aspect}
                time={player.time}
                getSample={getThumb}
                extractor={frames.context}
                onSelect={select}
                onSeek={player.seek}
                onClose={closeBetween}
                saving={exporting !== null}
                onSaveFrame={(item) =>
                  item.kind === 'sample'
                    ? void saveStill(
                        'sample',
                        item.sample.time,
                        between.strategy,
                        item.sample.index + 1,
                      )
                    : void saveStill('context', item.time)
                }
              />
            </section>
          )}
          {view === 'xray' && (
            <XRay
              config={state.xray}
              dispatch={dispatch}
              capture={large}
              wide={wide}
              panel={{ id: `xray-${id}`, labelledBy: `tab-${id}-xray` }}
              transitionName={named && active ? 'picked-frame' : undefined}
              subject={
                picked
                  ? `${STRATEGY_META[picked.strategy].label} #${picked.sample.index + 1}`
                  : null
              }
              sourceWidth={meta.width}
              sourceHeight={meta.height}
              budget={state.budget}
              frames={{
                strategy: xrayStrategy,
                samples: laneOf(samples, xrayStrategy),
                selected: picked?.sample ?? null,
                aspect,
                getCapture: getThumb,
                onSelect: select,
                onStrategy: (strategy) => dispatch({ type: 'active', strategy }),
                strategies: state.lanes,
                onOpenSampling: () => (goTo('sampling'), closeBetween(false)),
                duration,
                event: event,
                filmExtractor: frames.context,
              }}
              inspector={xrayPanel}
              active={active}
            />
          )}
          {/* Hidden, not unmounted, in X-Ray: the timeline keeps its zoom for when you come back. */}
          <section
            aria-label="Timeline"
            className={`panel relative shrink-0 ${view === 'xray' || betweenOpen ? 'hidden' : ''}`}
          >
            <Timeline
              minFilm={wide ? 76 : undefined}
              laneOpen={(lane) => !folded.includes(lane)}
              onToggleLane={(lane) =>
                setLayout((l) => ({ ...l, folded: toggleFold(l.folded, lane) }))
              }
              navExtra={betweenOpen ? null : workbar}
              onEditCustom={() => setCustomOpen(true)}
              active={active && view === 'sampling'}
              duration={duration}
              time={player.time}
              playing={player.playing}
              onSeek={player.seek}
              framePeriod={framePeriod}
              aspect={aspect}
              state={state}
              dispatch={dispatch}
              samples={samples}
              held={held}
              getCapture={getThumb}
              onSelect={select}
              onMove={moveSample}
              getPreview={getPreview}
              onPreview={setPreviewTime}
              onPeek={onPeek}
              well={wide && findingsOpen ? undefined : well}
              showEvent
              presetEvent={
                !!event &&
                !!preset &&
                event.id === preset.id &&
                event.start === preset.start &&
                event.end === preset.end
              }
              extractor={frames.context}
              transitionNames={active && (arrived || named)}
              changeLane={
                change.status === 'off'
                  ? undefined
                  : ({ width, view: tv, cursor }) => (
                      <ChangeLane
                        track={change}
                        controls={changeControls}
                        summary={changeSummary}
                        duration={duration}
                        width={width}
                        view={tv}
                        onOpen={openBetweenAt}
                        onMakeEvent={markChange}
                      >
                        {cursor}
                      </ChangeLane>
                    )
              }
            />
          </section>
        </div>
        {view === 'xray' && (
          <aside
            ref={setXrayPanel}
            aria-label="Patch geometry and selection"
            className="panel thin-scroll flex w-[300px] shrink-0 flex-col divide-y divide-white/[0.05] overflow-y-auto max-xl:w-[272px] max-lg:w-full max-lg:overflow-visible"
          />
        )}
      </div>
      {measuring && (
        <Measurements
          state={state}
          samples={samples}
          meta={meta}
          selected={picked}
          capture={large}
          pictureChange={change.status === 'off' ? null : { scan: change, summary: changeSummary }}
          onClose={() => setMeasuring(false)}
        />
      )}
    </main>
  );
}
