import { FrameExtractor, VideoLoadError, type FrameRateEstimate } from './extractor';
import { measureFrameRate } from './frameRate';
import { fingerprint } from '../project/fingerprint';

export interface VideoMeta {
  fileName: string;
  sizeBytes: number;
  /** MIME type reported by the browser for the file; may be empty. */
  mimeType: string;
  duration: number;
  width: number;
  height: number;
  frameRate: FrameRateEstimate;
}

export interface LoadedVideo {
  meta: VideoMeta;
  /** Object URL for the local file. Never leaves the browser. */
  url: string;
  extractor: FrameExtractor;
  /**
   * The frame-rate measurement, which plays the clip for about a second. It runs after the
   * video is handed over so that nothing waits for it; until it resolves, `meta.frameRate`
   * says the measurement is pending. It always resolves: with no estimate if it cannot be made.
   */
  frameRate: Promise<FrameRateEstimate>;
  /** Lets go of the measurement's own decoder if it is still playing. */
  stopMeasuring: () => void;
  /** Identifies the file's contents for projects; see `FINGERPRINT_METHOD`. */
  fingerprint: Promise<string>;
}

const UNMEASURED: FrameRateEstimate = {
  fps: null,
  framePeriod: null,
  framesObserved: 0,
  method: 'unavailable',
  presentedTime: 'unchecked',
};
const PENDING: FrameRateEstimate = { ...UNMEASURED, method: 'pending', presentedTime: 'pending' };
/** A measurement that has not come back by now is given up, so nothing waits on it for ever. */
const MEASURE_TIMEOUT_MS = 20_000;
/** The longest a retry waits for extraction to quiet before measuring again anyway. */
const QUIET_CAP_MS = 4_000;

const ACCEPTED = /\.(mp4|m4v|webm|mov)$/i;

export async function loadVideo(file: File): Promise<LoadedVideo> {
  if (!file.type.startsWith('video/') && !ACCEPTED.test(file.name)) {
    throw new VideoLoadError(
      `"${file.name}" does not look like a video file. Frameblind accepts MP4 and WebM.`,
      'unsupported',
    );
  }
  const url = URL.createObjectURL(file);
  try {
    const extractor = await FrameExtractor.open(url);
    // The measurement plays the clip on a decoder of its own, so it never queues behind the
    // document's frames nor holds them up, and the decoder is let go when it is done. A first
    // attempt can still come out thin while the browser is busy extracting: then it is taken
    // again once the extraction quiets, but never waits long for that, or a long extraction
    // would postpone the estimate past any use.
    let probe: FrameExtractor | null = null;
    let stopped = false;
    const stopMeasuring = () => {
      stopped = true;
      probe?.dispose();
    };
    const measuring = FrameExtractor.open(url)
      .then((opened) => {
        probe = opened;
        if (stopped) {
          opened.dispose();
          return UNMEASURED;
        }
        const source = {
          estimateFrameRate: () => opened.estimateFrameRate(),
          whenQuiet: (ms: number) =>
            Promise.race([
              extractor.whenQuiet(ms),
              new Promise<void>((r) => setTimeout(r, QUIET_CAP_MS)),
            ]).then(() => undefined),
        };
        return measureFrameRate(source).finally(() => opened.dispose());
      })
      .catch(() => UNMEASURED);
    const frameRate = Promise.race([
      measuring,
      new Promise<FrameRateEstimate>((r) =>
        setTimeout(() => {
          stopMeasuring();
          r(UNMEASURED);
        }, MEASURE_TIMEOUT_MS),
      ),
    ]);
    return {
      url,
      extractor,
      frameRate,
      stopMeasuring,
      fingerprint: fingerprint(file),
      meta: {
        fileName: file.name,
        sizeBytes: file.size,
        mimeType: file.type,
        duration: extractor.duration,
        width: extractor.width,
        height: extractor.height,
        frameRate: PENDING,
      },
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

export function disposeVideo(video: LoadedVideo): void {
  video.stopMeasuring();
  video.extractor.dispose();
  URL.revokeObjectURL(video.url);
}
