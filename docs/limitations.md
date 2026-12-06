# Limitations

Read these before quoting numbers from Frameblind. What each measurement means is defined in
[Methodology](methodology.md).

- **Extraction is approximate.** Frames are captured by seeking an HTML
  `<video>` element and drawing it to a canvas. Browsers do not guarantee
  frame-accurate seeking. Each capture therefore records three separate values:
  the _requested_ timestamp, the browser's _seek position_ (`currentTime`), and
  the _presented frame time_ (`mediaTime` from `requestVideoFrameCallback`) when
  the browser reports it. A thumbnail is never a verified decode of an exact
  source frame.
- **Presented frame times are checked, not assumed.** Browsers fill `mediaTime`
  differently: Chromium reports the presented frame's own timestamp, while
  Firefox and WebKit tend to report the requested time back, or a time that
  matches neither the request nor a played frame. After
  measuring the frame rate, Frameblind seeks midway between two frames it saw
  play and compares the answer with both. Only when every probe reports the
  frame's timestamp are presented times and _Presented − requested_ shown;
  otherwise Measurements say the presented frame is _not observable_ or _not
  verified_, and the export gives `presentedFrameSec: null`. Browsers can disagree within about a millisecond of a frame boundary.
  In the sample clip, Playwright's Linux WebKit draws the frame before the
  flash for a seek to exactly 7.300 s and the last red frame for exactly
  7.700 s; Chromium and Firefox draw the first frame after the flash at
  7.700 s. Coverage is unaffected: it is computed from timestamps.
- **Timestamps, not frame indices.** Timestamps are seconds rounded to 6
  decimal places. Frameblind does not know the true frame count.
- **Frame rate is measured, not read.** Browsers do not expose container frame
  rate. The estimate comes from the timestamps of frames presented during a short
  muted playback (see [Methodology](methodology.md#frame-rate)). For
  variable-frame-rate video it is the average spacing where frame durations vary
  a little, and there is none where no single period fits. It is unavailable in
  browsers without `requestVideoFrameCallback`, and when the frames presented
  within 20 s do not determine a period. The video stays fully usable without
  it: no rate is shown, and one-frame nudges step by 1/30 s.
- **Audio can outlast the video.** A file's duration is its longest stream, so
  past the end of a shorter video track the browser keeps showing the last
  video frame. When Between opens, Frameblind seeks to the clip's end twice
  and, if the browser reports the same frame both times more than a period and
  a half before the end, takes that as the last video frame: no context frame
  is decoded after it, so the held frame is not shown again as context.
  Chromium and Firefox report it; Linux WebKit reports no frame there. The
  frame is only judged against a frame period, so until the frame rate is
  measured (and in WebKit, or wherever it cannot be) the end counts as not
  observed, and a context frame past the video's end can repeat the last
  frame. It is still labelled context. Selected samples past the end are kept as samples:
  the strategy did pick them, and they show the held frame.
- **Codecs depend on the browser.** MP4 (H.264) and WebM (VP8/VP9/AV1) work
  where the browser can play them. Chromium builds without proprietary codecs
  cannot open H.264. Unsupported files produce an error message.
- **Patch counts are not token counts.** The X-Ray is arithmetic for a generic
  square grid. Real models tile, crop, pool and merge patches in their own ways.
  v0.1 implements no model-specific preprocessing, and shows no embeddings,
  attention or other model internals.
- **Browser coverage.** The automated tests run in Chromium, Firefox and
  WebKit on Linux. Safari on macOS is not tested. WebKit on Linux decodes video
  slowly and presents frames irregularly while thumbnails are being extracted
  (about 4 to 6 s for 16 thumbnails of the 12 s sample on the test machine), so
  there the frame rate usually appears only after extraction has finished. With
  six WebKit instances at once on that 8-core machine the frame-rate tests time
  out; with the default four they pass.
