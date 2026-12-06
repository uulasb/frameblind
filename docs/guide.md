# Using Frameblind

This guide walks through the interface. The definitions behind every number are in
[Methodology](methodology.md), and what the browser can and cannot guarantee is in
[Limitations](limitations.md).

## Opening videos

Drop a local MP4 or WebM file on the page, choose one or several with **Choose a video**, or start
with **Open the sample clip**. Each video opens in its own document tab with its own sampling,
events, layout and Token X-Ray settings. Background tabs pause, ignore the keyboard and, after a
while, release their video decoders; they restore them, with the playhead, when brought forward.
Videos are decoded in the tab and never uploaded, so reloading the page closes them. The page
asks before a reload would discard changed settings, events, moved samples or a finished Picture
change scan.

The sample clip is a generated 12 s test pattern with a red flash from 7.30 s to 7.70 s, which
opens already marked as a preset event. With 8 uniform samples (segment midpoints) no timestamp
lands inside it; with seeded random sampling (seed 42) one does (#6 at 7.497 s).

## Lanes

The default view. The source picture plays on the stage; under it, the timeline has one lane per
sampling strategy.

- **Lanes.** Every video opens with Uniform and Seeded random. **+ Lane** adds Fixed rate,
  Custom timestamps or the Picture change lane, and puts back a lane that was removed. Each lane
  draws a tick at every exact timestamp, dimensions the gaps between them, and runs the clip's own
  film underneath. Thumbnails are centred on their exact timestamp; where
  samples crowd, thumbnails narrow into slits rather than move. Lanes can be folded to their tick
  strip, one at a time or all together.
- **Frame budget.** **Frames** sets the budget from 2 to 32 for every algorithmic lane at once.
- **Custom timestamps.** Paste a list or import CSV or JSON from your own pipeline. Every entry
  that is left out is listed with its line and the reason.
- **Held frames.** Beside the transport, each strategy shows its held frame: the last sampled
  frame at or before the playhead, with its age. Choosing one shows it on the stage. It shows what
  was sampled, not what a model perceives.
- **Frame well.** The frame you select, point at, focus or drag appears in a fixed preview above
  Findings, with its number and timestamp. Below 1024 px it becomes a compact strip that stays at
  the top of the screen while the lanes scroll under it.
- **Timeline zoom.** `Ctrl`/`⌘` + scroll (or a trackpad pinch) zooms at the pointer; the overview
  bar shows the whole clip with a lens over the visible part; **Fit clip** and **Zoom to event**
  jump to the two views used most. The axis stays linear at every zoom level, and zooming never
  changes a timestamp, an event or a calculation.
- **Layout.** The divider between the footage and the timeline can be dragged (or moved with the
  arrow keys), and Findings can be collapsed. The layout is saved with the project.

## Events and Findings

Mark short named events in the event lane, with **New event**, or with `I` and `O` at the
playhead. Events may overlap or nest; overlapping events stack in rows, and each is judged on its
own. One event is active at a time: the event lane edits it, and Findings, Between, Measurements
and Coverage across budgets refer to it.

- **Findings** state, per lane, how many sampled timestamps fall inside the active event, and how
  far away the nearest one is. **Copy finding** copies them as plain text with the setup.
- **Coverage across budgets** samples every budget from 2 to 32 with each strategy's current
  settings and marks where a timestamp falls inside the event. Choosing a cell sets the budget.
  A larger budget places its own timestamps, so it can miss what a smaller one caught.

## Manual replacement

Drag a sample along its lane, nudge it with `Alt` + arrow keys, or move the selected sample to the
playhead with `R`, to test "what if this frame had been picked instead". While dragging, the sample
shows a frame extracted for the timestamp it would land on. Moved samples are marked as moved in
Findings and in every export.

## Between

**Between** (or `B`) opens, in place of the timeline, the stretch between two neighbouring samples
of one strategy, or the stretch around the active event. It decodes a few context frames inside the
stretch (**Fewer** or **More**), steps gap by gap, and keeps the frame budget within reach. Context
frames are labelled as context: no strategy chose them, and a model given that strategy's samples
would not receive them. **Save sampled frame** or **Save context frame** saves the frame at the
playhead at source resolution.

## Picture change

An optional, read-only lane that measures how much the picture changes from one decoded frame to
the next. The scan starts only when the lane is added, plays the clip on its own decoder at 4× (or
1×), and waits while sample frames are being extracted. Intervals above the clip's own threshold
list the lanes with a timestamp inside them, and can be opened in Between or marked as events.
Parts not scanned yet, and comparisons too coarse to place a change, are drawn apart. See
[Methodology](methodology.md#picture-change).

## Token X-Ray (experimental)

A patch geometry simulation for one sampled frame, in three linked views: the source frame, the
patch grid cut from the resized frame, and the patches as one sequence in reading order. Choose the
target size, patch size and resize mode (stretch, crop to fill or pad to fit). Select a region in
any view and the same patches are marked in the other two, with their positions and source pixels.
The sequence zooms and pans like the timeline. **Unfold the grid** moves the rows into reading order
one at a time; it can be scrubbed and closed, and steps without animation under reduced motion.
**Time to sequence** shows where every sampled frame's positions fall in one sequence.

Patch counts are not token counts: real models tile, crop, pool and merge patches in their own ways,
and Frameblind implements no model-specific preprocessing.

## Measurements

A side drawer with the video metadata, the measured frame rate, the exact formulas and every
requested, reported and presented timestamp, per lane.

## Saving and exporting

**Save and export** holds everything that leaves the tab:

- **Save project** (`Ctrl`/`⌘` + `S`) saves settings, events, layout and measurements, never the
  video. Reopening asks for the video and checks it is the same file before applying anything.
- **Report (JSON)** is a complete record of the sampling, events, coverage and X-Ray geometry.
- **\<Lane\> frames (ZIP)** and **\<Lane\> contact sheet** export the active lane's sampled frames
  at source resolution.

Formats are documented in [File formats](file-formats.md).

## Keyboard

Press `?` anywhere to see these in the app.

| Keys                       | Action                                                                   |
| -------------------------- | ------------------------------------------------------------------------ |
| `Space`                    | Play or pause                                                            |
| `,` `.`                    | Step back or forward about one frame                                     |
| `←` `→` on the ruler       | Move the playhead; `Shift` for larger steps                              |
| `[` `]`                    | Previous or next sample of the active strategy                           |
| `R`                        | Move the selected sample to the playhead                                 |
| `Alt` + `←` `→`            | Nudge the focused sample by one frame; add `Shift` for half a second     |
| `Esc`                      | Cancel a sample drag; close a dialog, the Measurements drawer or Between |
| `I` `O`                    | Set the active event's start or end at the playhead                      |
| `+` `−` `0`                | Zoom the timeline in or out, or fit the clip                             |
| `E`                        | Zoom to the active event                                                 |
| `B`                        | Open or close Between                                                    |
| Arrow keys in Token X-Ray  | Move between patches; `Shift` extends the selection                      |
| `+` `−` `0` in Token X-Ray | Zoom the sequence, or fit it                                             |
| `Ctrl`/`⌘` + `S`           | Save the project                                                         |
| `?`                        | Show the shortcuts                                                       |

Arrow keys also move between samples in a focused lane, between event handles, and between
patches in the X-Ray grid.
