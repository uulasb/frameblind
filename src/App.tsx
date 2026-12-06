import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertIcon,
  ChevronDownIcon,
  FileIcon,
  KeyboardIcon,
  Logo,
  PlusIcon,
  SmallCloseIcon,
} from './components/icons';
import { Opening } from './components/Opening';
import { closeMenu, isTyping } from './components/pointer';
import { ShortcutsDialog } from './components/Shortcuts';
import { documentId, inOpenOrder } from './lib/openOrder';
import type { EventInterval } from './lib/coverage';
import type { FrameRateEstimate } from './lib/video/extractor';
import { disposeVideo, loadVideo, type LoadedVideo } from './lib/video/loadVideo';
import { ProjectDialog, type Relink } from './components/ProjectDialog';
import {
  compareMedia,
  mediaFromMeta,
  parseProject,
  PROJECT_EXTENSION,
  settingsOnly,
} from './lib/project/format';
import { initialState } from './state/store';
import type { OpenedProject } from './Workspace';
import { transition } from './transition';
import { Workspace } from './Workspace';

const SAMPLE_CLIP = 'sample/flash-12s.webm';
/** The sample clip's red flash. The opening shows it falling between samples, so the workspace opens with it marked as a preset. */
const SAMPLE_EVENT: EventInterval = { start: 7.3, end: 7.7, label: 'Red flash' };
/** How long a closed document can be reopened before its video is released. */
const UNDO_MS = 7000;
const ACCEPT = 'video/mp4,video/webm,.mp4,.m4v,.webm';

interface Doc {
  id: string;
  video: LoadedVideo;
  event: EventInterval | null;
  /** A small frame for the tab, decoded once when the document opens. */
  poster: string | null;
  /** Closed, but still mounted until its undo window runs out. */
  closing: boolean;
  dirty: boolean;
  arrived: boolean;
  /** The project this document was reopened from. */
  project: OpenedProject | null;
}

interface Pending {
  id: string;
  name: string;
}

let nextId = 1;
const newId = () => documentId(nextId++);

export function App() {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState<{ id: string; name: string } | null>(null);
  const [shortcuts, setShortcuts] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // The title bar wraps on narrow windows; panels that open below it follow its real height.
  const measureHeader = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() =>
      root.style.setProperty('--header-h', `${el.offsetHeight}px`),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const docsRef = useRef(docs);
  docsRef.current = docs;
  // The tab strip fades at whichever end has more tabs out of sight, and keeps the open
  // document's tab fully in view.
  const stripRef = useRef<HTMLUListElement>(null);
  const fadeStrip = useCallback(() => {
    const el = stripRef.current;
    if (!el) return;
    const rest = el.scrollWidth - el.clientWidth - el.scrollLeft;
    el.style.setProperty('--fade-start', el.scrollLeft > 1 ? '24px' : '0px');
    el.style.setProperty('--fade-end', rest > 1 ? '24px' : '0px');
  }, []);
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    document.getElementById(`doc-${activeId}`)?.parentElement?.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
    });
    fadeStrip();
    const observer = new ResizeObserver(fadeStrip);
    observer.observe(el);
    return () => observer.disconnect();
  }, [activeId, docs.length, fadeStrip]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const open = docs.filter((d) => !d.closing);
  const active = docs.find((d) => d.id === activeId && !d.closing) ?? null;

  const release = useCallback((doc: Doc) => {
    disposeVideo(doc.video);
    if (doc.poster) URL.revokeObjectURL(doc.poster);
  }, []);

  // Release every video when the app goes away.
  useEffect(
    () => () => {
      for (const d of docsRef.current) release(d);
      for (const t of timers.current.values()) clearTimeout(t);
    },
    [release],
  );

  const addDoc = useCallback(
    (
      video: LoadedVideo,
      event: EventInterval | null,
      arrived = false,
      id = newId(),
      project: OpenedProject | null = null,
    ) => {
      const doc: Doc = {
        id,
        video,
        event,
        poster: null,
        closing: false,
        dirty: false,
        arrived,
        project,
      };
      // The frame rate arrives about a second after the document does. For a video that was
      // loaded ahead of time it can be known before the document is in the list.
      const withRate = (d: Doc, frameRate: FrameRateEstimate): Doc => ({
        ...d,
        video: { ...d.video, meta: { ...d.video.meta, frameRate } },
      });
      let measured: FrameRateEstimate | null = null;
      void video.frameRate.then((frameRate) => {
        measured = frameRate;
        setDocs((all) => all.map((d) => (d.id === id ? withRate(d, frameRate) : d)));
      });
      transition(() => {
        setDocs((all) => [...all, measured ? withRate(doc, measured) : doc]);
        // In the same step as the document arriving: a moment with neither would show the
        // opening again, which starts decoding its sample clip.
        setPending((p) => p.filter((x) => x.id !== id));
        setActiveId(id);
        setError(null);
      });
      if (arrived) {
        setTimeout(
          () => setDocs((all) => all.map((d) => (d.id === id ? { ...d, arrived: false } : d))),
          900,
        );
      }
      // A small frame for the tab, a tenth of the way in.
      const at = Math.min(video.meta.duration * 0.1, Math.max(0, video.meta.duration - 0.05));
      video.extractor
        .capture(at, 96)
        .then((c) => {
          if (!docsRef.current.some((d) => d.id === id)) {
            URL.revokeObjectURL(c.url);
            return;
          }
          setDocs((all) => all.map((d) => (d.id === id ? { ...d, poster: c.url } : d)));
        })
        .catch(() => undefined);
    },
    [],
  );

  const openFile = useCallback(
    async (file: File, event: EventInterval | null = null) => {
      const id = newId();
      setPending((p) => [...p, { id, name: file.name }]);
      setActiveId(id);
      setError(null);
      try {
        const video = await loadVideo(file);
        addDoc(video, event, false, id);
      } catch (e) {
        setError(
          `${file.name}: ${e instanceof Error ? e.message : 'The video could not be loaded.'}`,
        );
        setActiveId((cur) =>
          cur === id ? (docsRef.current.find((d) => !d.closing)?.id ?? null) : cur,
        );
        setPending((p) => p.filter((x) => x.id !== id));
      }
    },
    [addDoc],
  );

  // One sample load at a time: a second press while the first is still fetching or decoding
  // would open the clip twice. Once it is open, asking again opens another copy on purpose.
  const sampleBusy = useRef(false);
  const [sampleLoading, setSampleLoading] = useState(false);
  const openSample = useCallback(async () => {
    if (sampleBusy.current) return;
    sampleBusy.current = true;
    setSampleLoading(true);
    try {
      const res = await fetch(import.meta.env.BASE_URL + SAMPLE_CLIP);
      if (!res.ok) throw new Error(`Sample clip unavailable (${res.status}).`);
      const blob = await res.blob();
      await openFile(new File([blob], 'flash-12s.webm', { type: 'video/webm' }), SAMPLE_EVENT);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sample clip unavailable.');
    } finally {
      sampleBusy.current = false;
      setSampleLoading(false);
    }
  }, [openFile]);

  const close = useCallback(
    (id: string) => {
      const all = docsRef.current;
      const doc = all.find((d) => d.id === id);
      if (!doc) return;
      const visible = all.filter((d) => !d.closing);
      const at = visible.findIndex((d) => d.id === id);
      const neighbour = visible[at + 1] ?? visible[at - 1] ?? null;
      setDocs((list) => list.map((d) => (d.id === id ? { ...d, closing: true } : d)));
      setActiveId((cur) => (cur === id ? (neighbour?.id ?? null) : cur));
      setClosed({ id, name: doc.video.meta.fileName });
      clearTimeout(timers.current.get(id));
      timers.current.set(
        id,
        setTimeout(() => {
          timers.current.delete(id);
          const gone = docsRef.current.find((d) => d.id === id);
          if (!gone?.closing) return;
          release(gone);
          setDocs((list) => list.filter((d) => d.id !== id));
          setClosed((c) => (c?.id === id ? null : c));
        }, UNDO_MS),
      );
    },
    [release],
  );

  const reopen = useCallback((id: string) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setDocs((list) => list.map((d) => (d.id === id ? { ...d, closing: false } : d)));
    setActiveId(id);
    setClosed(null);
  }, []);

  const setDirty = useCallback((id: string, dirty: boolean) => {
    setDocs((list) =>
      list.some((d) => d.id === id && d.dirty !== dirty)
        ? list.map((d) => (d.id === id ? { ...d, dirty } : d))
        : list,
    );
  }, []);

  // Open videos live in this browser tab only. Warn before a reload throws away annotations.
  const unsaved = open.some((d) => d.dirty);
  useEffect(() => {
    if (!unsaved) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [unsaved]);

  useEffect(() => {
    document.title = active ? `${active.video.meta.fileName} – Frameblind` : 'Frameblind';
  }, [active]);

  // ? opens the shortcuts from anywhere outside a text field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.metaKey || e.ctrlKey || isTyping(e.target)) return;
      e.preventDefault();
      setShortcuts(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Menus close on a press outside them, or on Escape.
  useEffect(() => {
    const shut = (except?: EventTarget | null) =>
      document.querySelectorAll('details.menu[open]').forEach((m) => {
        if (!(except instanceof Node && m.contains(except))) m.removeAttribute('open');
      });
    const onDown = (e: PointerEvent) => shut(e.target);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && shut();
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  // Reopening a project: read it, then ask for its video and check it is the same one.
  const [relink, setRelink] = useState<Relink | null>(null);
  const held = useRef<LoadedVideo | null>(null);
  const projectInput = useRef<HTMLInputElement>(null);
  // Bumped by every new check and by closing the dialog, so a check that was abandoned is ignored.
  const attempt = useRef(0);
  const dropHeld = useCallback(() => {
    attempt.current++;
    if (held.current) disposeVideo(held.current);
    held.current = null;
  }, []);
  const openProject = useCallback(async (file: File) => {
    try {
      const { project, notes } = parseProject(await file.text(), initialState);
      setError(null);
      setRelink({ step: 'choose', project, notes, name: file.name });
    } catch (e) {
      setError(
        `${file.name}: ${e instanceof Error ? e.message : 'The project could not be read.'}`,
      );
    }
  }, []);
  const relinkWith = useCallback(
    async (file: File) => {
      const r = relink;
      if (!r) return;
      dropHeld();
      const mine = attempt.current;
      setRelink({ ...r, step: 'checking', video: file.name });
      let video: LoadedVideo | null = null;
      try {
        video = await loadVideo(file);
        const match = compareMedia(
          r.project.media,
          mediaFromMeta(video.meta, await video.fingerprint),
        );
        if (attempt.current !== mine) {
          disposeVideo(video);
          return;
        }
        if (match.kind === 'same') {
          setRelink(null);
          addDoc(video, null, false, newId(), { file: r.project, measurements: true });
        } else {
          held.current = video;
          setRelink({ ...r, step: 'different', video: file.name, differences: match.differences });
        }
      } catch (e) {
        if (video) disposeVideo(video);
        if (attempt.current !== mine) return;
        setRelink({ ...r, step: 'choose' });
        setError(
          `${file.name}: ${e instanceof Error ? e.message : 'The video could not be loaded.'}`,
        );
      }
    },
    [relink, addDoc, dropHeld],
  );
  const useSettingsOnly = useCallback(() => {
    const video = held.current;
    if (!video || !relink) return;
    held.current = null;
    setRelink(null);
    addDoc(video, null, false, newId(), {
      file: settingsOnly(relink.project, video.meta.duration),
      measurements: false,
    });
  }, [relink, addDoc]);
  const openAny = useCallback(
    (file: File) =>
      void (file.name.endsWith('.json') || file.type === 'application/json'
        ? openProject(file)
        : openFile(file)),
    [openFile, openProject],
  );

  // Accept drops anywhere in the window. Each dropped video opens in its own tab.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDragging(true);
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const over = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      depth = 0;
      setDragging(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!files.length) return;
      e.preventDefault();
      for (const f of files) openAny(f);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [openAny]);

  const fileField = (
    <input
      ref={fileInput}
      type="file"
      multiple
      accept={ACCEPT}
      hidden
      aria-label="Open video files"
      data-testid="open-input"
      onChange={(e) => {
        for (const f of [...(e.target.files ?? [])]) void openFile(f);
        e.target.value = '';
      }}
    />
  );
  const projectField = (
    <>
      <input
        ref={projectInput}
        type="file"
        accept={`${PROJECT_EXTENSION},.json,application/json`}
        hidden
        aria-label="Open a project file"
        data-testid="project-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void openProject(f);
          e.target.value = '';
        }}
      />
      <ProjectDialog
        relink={relink}
        onVideo={(f) => void relinkWith(f)}
        onSettingsOnly={useSettingsOnly}
        onClose={() => {
          dropHeld();
          setRelink(null);
        }}
      />
    </>
  );

  const dropHint = dragging && (
    <div className="pointer-events-none fixed inset-0 z-[80] flex items-center justify-center bg-ground/80 backdrop-blur-sm">
      <div className="panel px-10 py-8 text-title font-medium">
        {open.length ? 'Drop to open in a new tab' : 'Drop to open this video'}
      </div>
    </div>
  );

  const toast = closed && (
    <div
      className="toast glass flex items-center gap-3 rounded-full py-1.5 pl-4 pr-1.5"
      role="status"
    >
      <span className="text-ui text-fg/85">
        Closed <span className="font-medium text-fg">{closed.name}</span>
      </span>
      <button
        type="button"
        className="btn h-8 rounded-full px-3.5"
        onClick={() => reopen(closed.id)}
        data-testid="reopen"
      >
        Reopen
      </button>
    </div>
  );

  const errorBar = error && (
    <div
      role="alert"
      className="toast glass flex max-w-[min(640px,calc(100vw-32px))] items-center gap-3 rounded-[14px] py-2 pl-4 pr-2 text-fault"
      data-testid="load-error"
    >
      <AlertIcon />
      <span className="text-ui">{error}</span>
      <button type="button" className="btn btn-quiet !h-7" onClick={() => setError(null)}>
        Dismiss
      </button>
    </div>
  );

  // The opening is also the empty state: nothing is open and nothing is loading.
  const empty = open.length === 0 && pending.length === 0;

  // Tabs keep the order the files were chosen in, however long each takes to load.
  const listed: { id: string; name: string; doc: Doc | null }[] = inOpenOrder([
    ...open.map((d) => ({ id: d.id, name: d.video.meta.fileName, doc: d })),
    ...pending.map((p) => ({ id: p.id, name: p.name, doc: null })),
  ]);
  // The same file opened twice is two documents; the second and later copies carry a number.
  const tabs = listed.map((t, i) => ({
    ...t,
    copy: listed.slice(0, i + 1).filter((x) => x.name === t.name).length,
  }));
  const label = (t: (typeof tabs)[number]) => (t.copy > 1 ? `${t.name} (${t.copy})` : t.name);
  const activePending = pending.find((p) => p.id === activeId);

  const workspaces = (
    // One stable parent: a document keeps its state through tab switches and the undo window.
    <div key="workspaces" className={empty ? 'hidden' : 'contents'}>
      {docs.map((d) => (
        <Workspace
          key={d.id}
          id={d.id}
          video={d.video}
          active={!empty && d.id === activeId && !d.closing}
          initialEvent={d.event}
          project={d.project}
          arrived={d.arrived}
          toolbar={toolbar}
          onDirty={(v) => setDirty(d.id, v)}
        />
      ))}
    </div>
  );

  if (empty) {
    return (
      <div className="relative flex h-full flex-col">
        <Opening
          onFile={openAny}
          onProject={() => projectInput.current?.click()}
          onSample={() => void openSample()}
          onAdopt={(video) => addDoc(video, SAMPLE_EVENT, true)}
          loading={sampleLoading}
          error={error}
          returning={docs.length > 0}
        />
        {workspaces}
        {fileField}
        {projectField}
        <ShortcutsDialog open={shortcuts} onClose={() => setShortcuts(false)} />
        {toast}
        {dropHint}
      </div>
    );
  }

  return (
    <div className="relative flex min-h-full flex-col gap-2.5 p-2.5 lg:h-full">
      <div className="vignette" aria-hidden />
      <header
        ref={measureHeader}
        className="relative z-20 flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 pl-1.5 max-md:pt-1"
      >
        <div className="mr-1 flex shrink-0 items-center gap-2.5" title="Frameblind">
          <Logo />
          <span className="text-title font-semibold tracking-[-0.01em] [font-stretch:112%] max-[1439px]:sr-only">
            frameblind
          </span>
        </div>
        <span className="mx-1 h-5 w-px shrink-0 bg-white/10 max-md:hidden" aria-hidden />

        {/* Open videos. Each is its own document with its own settings. */}
        <div className="flex min-w-0 flex-1 items-center gap-1 max-md:order-last max-md:basis-full">
          <ul
            ref={stripRef}
            aria-label="Open videos"
            onScroll={fadeStrip}
            className="doc-strip flex min-w-0 items-center gap-1 overflow-x-auto py-1"
          >
            {tabs.map((t) => {
              const on = t.id === activeId;
              const doc = t.doc;
              return (
                <li key={t.id} className="doc-tab h-8" data-active={on}>
                  <button
                    type="button"
                    id={`doc-${t.id}`}
                    aria-current={on ? 'true' : undefined}
                    title={
                      doc
                        ? `${t.name}, ${doc.video.meta.width} × ${doc.video.meta.height}, ${doc.video.meta.duration.toFixed(3)} s`
                        : `Reading ${t.name}`
                    }
                    onClick={() => setActiveId(t.id)}
                    onKeyDown={(e) => {
                      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                      e.preventDefault();
                      const i = tabs.findIndex((x) => x.id === t.id);
                      const next =
                        tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]!;
                      setActiveId(next.id);
                      document.getElementById(`doc-${next.id}`)?.focus();
                    }}
                    className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-[11px] pl-1.5 pr-1"
                  >
                    <span className="relative h-[18px] w-7 shrink-0 overflow-hidden rounded-[5px] bg-film shadow-[inset_0_0_0_1px_rgb(255_255_255/0.08)]">
                      {doc?.poster ? (
                        <img src={doc.poster} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <span className={`absolute inset-0 ${doc ? '' : 'pulse bg-line'}`} />
                      )}
                    </span>
                    <span
                      className="truncate text-ui font-medium"
                      data-testid={on ? 'file-name' : undefined}
                    >
                      {t.name}
                    </span>
                    {t.copy > 1 && (
                      <span className="num shrink-0 text-cap text-faint">{t.copy}</span>
                    )}
                    {doc?.dirty && (
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-fg/60"
                        title="Has annotations or moved samples. Reloading the page discards them."
                      >
                        <span className="sr-only">, has unsaved changes</span>
                      </span>
                    )}
                  </button>
                  {doc && (
                    <button
                      type="button"
                      className="doc-close mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] text-muted transition-colors hover:bg-white/10 hover:text-fg"
                      aria-label={`Close ${label(t)}`}
                      title="Close"
                      onClick={() => close(t.id)}
                    >
                      <SmallCloseIcon />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>

          <details className="menu relative shrink-0">
            <summary
              className="btn btn-quiet btn-icon h-8 w-8 list-none rounded-[10px]"
              aria-label="Open a video"
              title="Open a video"
            >
              <PlusIcon />
            </summary>
            <div className="menu-panel left-0">
              <button
                type="button"
                className="menu-item"
                onClick={(e) => {
                  closeMenu(e.currentTarget);
                  fileInput.current?.click();
                }}
                data-testid="open-video"
              >
                <FileIcon /> Open video…
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={(e) => {
                  closeMenu(e.currentTarget);
                  projectInput.current?.click();
                }}
                data-testid="open-project"
              >
                <FileIcon /> Open project…
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={(e) => {
                  closeMenu(e.currentTarget);
                  void openSample();
                }}
              >
                <span className="flex w-4 justify-center text-event" aria-hidden>
                  ●
                </span>
                Open the sample clip
              </button>
              <p className="menu-note">
                Videos are decoded in this browser tab and never uploaded. Reloading the page closes
                them.
              </p>
            </div>
          </details>
          {tabs.length > 3 && (
            <details className="menu relative shrink-0">
              <summary
                className="btn btn-quiet btn-icon h-8 w-8 list-none rounded-[10px]"
                aria-label="All open videos"
                title="All open videos"
              >
                <ChevronDownIcon />
              </summary>
              <div className="menu-panel left-0 max-h-[60vh] overflow-y-auto">
                {tabs.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className="menu-item"
                    aria-current={t.id === activeId}
                    onClick={(e) => {
                      closeMenu(e.currentTarget);
                      setActiveId(t.id);
                    }}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${t.id === activeId ? 'bg-fg' : 'bg-transparent'}`}
                    />
                    <span className="truncate">{label(t)}</span>
                  </button>
                ))}
              </div>
            </details>
          )}
        </div>

        {/* The document in front puts its view switch and tools here. */}
        <div ref={setToolbar} className="flex shrink-0 items-center max-md:ml-auto" />
        <button
          type="button"
          className="btn btn-quiet btn-icon h-8 w-8 shrink-0"
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts (?)"
          onClick={() => setShortcuts(true)}
        >
          <KeyboardIcon />
        </button>
      </header>

      {workspaces}

      {activePending && (
        <main className="panel relative z-10 flex flex-1 items-center justify-center">
          <div className="flex flex-col items-center gap-3 text-center" role="status">
            <span className="pulse h-1.5 w-24 rounded-full bg-fg/40" aria-hidden />
            <p className="text-title text-fg">Reading {activePending.name}</p>
            <p className="text-cap text-muted">Decoding locally and measuring its frame spacing.</p>
          </div>
        </main>
      )}

      {fileField}
      {projectField}
      <ShortcutsDialog open={shortcuts} onClose={() => setShortcuts(false)} />
      {toast}
      {errorBar}
      {dropHint}
    </div>
  );
}
