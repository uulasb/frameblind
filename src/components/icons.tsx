import type { StrategyId } from '../lib/sampling';
import symbolGold from '../assets/frameblind-symbol-gold.svg';
import type { ReactNode } from 'react';

function Icon({ children, size = 16 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}

/** Something went wrong. Paired with the fault colour so the state never rests on colour alone. */
export function AlertIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden
      className="shrink-0"
    >
      <path
        d="M8 2.2 14.3 13.4H1.7L8 2.2Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M8 6.6v3.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="8" cy="11.6" r="0.8" fill="currentColor" />
    </svg>
  );
}

export const PlayIcon = () => (
  <Icon>
    <path d="M5 3.2v9.6L12.6 8 5 3.2Z" fill="currentColor" />
  </Icon>
);
export const PauseIcon = () => (
  <Icon>
    <path d="M5.2 3.5v9M10.8 3.5v9" strokeWidth="2.2" />
  </Icon>
);
export const StepBackIcon = () => (
  <Icon>
    <path d="M10.5 4 6 8l4.5 4M4 4v8" />
  </Icon>
);
export const StepForwardIcon = () => (
  <Icon>
    <path d="M5.5 4 10 8l-4.5 4M12 4v8" />
  </Icon>
);
export const RerollIcon = () => (
  <Icon>
    <path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v2.6h-2.6" />
  </Icon>
);
export const PlusIcon = () => (
  <Icon>
    <path d="M8 3.5v9M3.5 8h9" />
  </Icon>
);
export const MinusIcon = () => (
  <Icon>
    <path d="M3.5 8h9" />
  </Icon>
);
export const CloseIcon = () => (
  <Icon>
    <path d="m4 4 8 8M12 4l-8 8" />
  </Icon>
);
export const SmallCloseIcon = () => (
  <Icon size={12}>
    <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" strokeWidth="1.75" />
  </Icon>
);
/** A ruler: the figures behind the picture. */
export const MeasureIcon = () => (
  <Icon>
    <rect x="1.75" y="5" width="12.5" height="6" rx="1.25" />
    <path d="M4.5 5v2.2M7 5v1.4M9.5 5v2.2M12 5v1.4" />
  </Icon>
);
export const DownloadIcon = () => (
  <Icon>
    <path d="M8 2.5v7.5M4.75 7 8 10.25 11.25 7M3 13h10" />
  </Icon>
);
export const KeyboardIcon = () => (
  <Icon>
    <rect x="1.5" y="3.75" width="13" height="8.5" rx="1.75" />
    <path d="M4.25 6.5h.01M6.75 6.5h.01M9.25 6.5h.01M11.75 6.5h.01M5 9.5h6" strokeWidth="1.6" />
  </Icon>
);
export const ChevronDownIcon = () => (
  <Icon size={12}>
    <path d="m4 6 4 4 4-4" strokeWidth="1.75" />
  </Icon>
);
export const FileIcon = () => (
  <Icon>
    <path d="M4 1.75h5.25L12.5 5v9.25H4z" />
    <path d="M9 1.75V5.25h3.5" />
  </Icon>
);

/** Three sampled instants and the one that was never sampled. */
/** The Frameblind symbol: the supplied artwork, unmodified, at its own proportions. */
export function Logo({ size = 20 }: { size?: number }) {
  return (
    <img
      src={symbolGold}
      alt=""
      aria-hidden
      draggable={false}
      height={size}
      width={Math.round((size * 1320) / 855)}
      className="shrink-0 select-none"
    />
  );
}

/**
 * How a strategy places its instants, drawn as four bars: evenly for uniform, scattered for
 * random. Identity comes from shape first, so the two never depend on colour alone.
 */
/** Where each strategy's glyph puts its ticks: even, clustered, from 0 at a steady step, hand-placed. */
const GLYPH_TICKS: Record<StrategyId, number[]> = {
  uniform: [1.5, 5.5, 9.5, 13.5],
  random: [1.5, 3.4, 9.2, 11.4],
  rate: [1.5, 4, 6.5, 9],
  custom: [2.6, 4.4, 10.6, 13.5],
};

export function StrategyGlyph({
  id,
  color,
  dim = false,
  size = 14,
}: {
  id: StrategyId;
  color: string;
  dim?: boolean;
  size?: number;
}) {
  const xs = GLYPH_TICKS[id];
  return (
    <svg width={size} height={size} viewBox="0 0 15 15" aria-hidden className="shrink-0">
      <rect x="0" y="6.75" width="15" height="1.5" rx="0.75" fill={color} opacity={0.25} />
      {xs.map((x) => (
        <rect
          key={x}
          x={x - 0.75}
          y="2"
          width="1.5"
          height="11"
          rx="0.75"
          fill={color}
          opacity={dim ? 0.55 : 1}
        />
      ))}
    </svg>
  );
}
