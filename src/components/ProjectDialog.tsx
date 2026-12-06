import { useEffect, useRef } from 'react';
import type { ProjectFile } from '../lib/project/format';
import { formatTime } from '../lib/time';
import { CloseIcon, FileIcon } from './icons';

export type Relink =
  | { step: 'choose'; project: ProjectFile; notes: string[]; name: string }
  | { step: 'checking'; project: ProjectFile; notes: string[]; name: string; video: string }
  | {
      step: 'different';
      project: ProjectFile;
      notes: string[];
      name: string;
      video: string;
      differences: string[];
    };

const ACCEPT = 'video/mp4,video/webm,.mp4,.m4v,.webm';

/**
 * Reopening a project: it asks for the source video, which projects never contain, and says so
 * when the chosen file is not the one the project was saved with.
 */
export function ProjectDialog(props: {
  relink: Relink | null;
  onVideo: (file: File) => void;
  /** Opens the different video with the project's settings but none of its measurements. */
  onSettingsOnly: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const { relink } = props;
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (relink && !d.open) d.showModal();
    if (!relink && d.open) d.close();
  }, [relink]);
  const p = relink?.project;
  const m = p?.media;
  return (
    <dialog
      ref={ref}
      className="sheet w-[min(560px,calc(100vw-32px))]"
      aria-labelledby="project-title"
      onClose={props.onClose}
      data-testid="project-dialog"
    >
      {relink && p && m && (
        <div className="flex flex-col gap-4 px-6 pb-6 pt-5">
          <div className="flex items-center justify-between">
            <h2 id="project-title" className="text-title font-medium">
              Open project {relink.name}
            </h2>
            <button
              type="button"
              className="btn btn-quiet btn-icon -mr-2"
              aria-label="Cancel opening the project"
              onClick={props.onClose}
            >
              <CloseIcon />
            </button>
          </div>
          <p className="text-muted">
            Projects keep settings and measurements, not the video. Choose the source video from
            this computer; it is checked against the one the project was saved with.
          </p>
          <dl
            className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-ui"
            data-testid="project-media"
          >
            <dt className="text-muted">Video</dt>
            <dd className="truncate">{m.fileName}</dd>
            <dt className="text-muted">Size</dt>
            <dd className="num">{m.sizeBytes.toLocaleString('en-US')} bytes</dd>
            <dt className="text-muted">Length</dt>
            <dd className="num">
              {formatTime(m.durationSec)} · {m.width}×{m.height}
            </dd>
            <dt className="text-muted">Saved</dt>
            <dd className="num">{p.savedAt ? new Date(p.savedAt).toLocaleString() : 'unknown'}</dd>
          </dl>
          {relink.notes.length > 0 && (
            <ul className="text-cap text-muted" data-testid="project-notes">
              {relink.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          {relink.step === 'different' && (
            <div
              role="alert"
              className="flex flex-col gap-1 text-fault"
              data-testid="project-mismatch"
            >
              <p>
                {relink.video} is not the video this project was saved with, so its measurements are
                not applied.
              </p>
              <ul className="num text-cap">
                {relink.differences.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {relink.step === 'checking' ? (
              <p className="pulse text-muted" role="status">
                Checking {relink.video}…
              </p>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => input.current?.click()}
                  data-testid="project-choose-video"
                >
                  <FileIcon />{' '}
                  {relink.step === 'different' ? 'Choose another video…' : `Choose ${m.fileName}…`}
                </button>
                {relink.step === 'different' && (
                  <button
                    type="button"
                    className="btn"
                    onClick={props.onSettingsOnly}
                    data-testid="project-settings-only"
                    title="Lanes, custom timestamps, events and X-Ray settings, without moved samples or Picture change measurements"
                  >
                    Use settings only
                  </button>
                )}
              </>
            )}
            <input
              ref={input}
              type="file"
              accept={ACCEPT}
              className="sr-only"
              tabIndex={-1}
              aria-label="Choose the project's source video"
              data-testid="project-video-input"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) props.onVideo(f);
                e.target.value = '';
              }}
            />
          </div>
        </div>
      )}
    </dialog>
  );
}
