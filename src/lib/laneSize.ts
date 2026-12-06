/**
 * Heights of a timeline lane. They depend on the window and on the picture's shape only, never
 * on how many samples there are, so the stage above keeps its size when the budget changes.
 */

/** A lane that is not being compared: the film and its slits, without frames. */
export const COLLAPSED_FILM = 22;
/** Film left showing above and below an exposed frame, where its slit stays visible. */
export const FRAME_INSET = 4;

const filmLimit = (viewportHeight: number) =>
  viewportHeight < 740
    ? 36
    : viewportHeight < 820
      ? 42
      : viewportHeight < 1000
        ? 54
        : viewportHeight < 1300
          ? 64
          : 76;

/**
 * Height of a lane's film: the veiled clip with the sampled frames exposed on it. A portrait
 * picture gets a slightly taller film, so its frames stay wide enough to recognise, but not so
 * tall that the lanes take the height a portrait picture needs on the stage.
 */
export const filmHeight = (viewportHeight: number, aspect: number) =>
  Math.round(filmLimit(viewportHeight) * (aspect < 1 ? Math.min(1.2, 0.8 / aspect) : 1));

/** What a lane gives up when it is collapsed; the lane still on show takes it. */
export const collapsedSaving = (viewportHeight: number, aspect: number) =>
  filmHeight(viewportHeight, aspect) - COLLAPSED_FILM;

/** Width of a whole frame exposed on a film of this height. Very wide pictures are cropped. */
export const frameWidth = (film: number, aspect: number) =>
  Math.max(4, Math.round((film - 2 * FRAME_INSET) * Math.min(aspect, 2.4)));
