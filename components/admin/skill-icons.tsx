import { type CSSProperties, type ReactNode, useId } from "react";
import type { SkillIconKey } from "@/lib/ai/skill-catalog";
import { cn } from "@/lib/utils";

/**
 * Redesigned system skill icons.
 *
 * Every skill is drawn as an "app icon": a rounded tile with a soft vertical
 * gradient in the skill's hue, a light sheen from the top and a glass-like
 * inner edge, carrying a white duotone glyph (body in solid white, secondary
 * parts in 60% white, printed details in the hue's deep shade).
 *
 * Glyphs share one 24-unit grid and a few rules so they read as a family:
 * - one everyday object per skill, drawn from the front with simple shapes;
 * - details are at least 1.5 units thick so they survive a 36px tile;
 * - separated parts keep a 1-unit gap of tile colour between them.
 */

type SkillIconPalette = {
  base: string;
  deep: string;
  light: string;
};

type SkillGlyphProps = {
  deep: string;
  id: string;
};

const TILE_RADIUS = 12;
const TILE_SIZE = 44;
const GLYPH_SIZE = 24;
const GLYPH_INSET = (TILE_SIZE - GLYPH_SIZE) / 2;

export const SKILL_ICON_PALETTES: Record<SkillIconKey, SkillIconPalette> = {
  code: { base: "#475569", deep: "#1e293b", light: "#94a3b8" },
  diagram: { base: "#0d9488", deep: "#115e59", light: "#2dd4bf" },
  mail: { base: "#2563eb", deep: "#1e40af", light: "#60a5fa" },
  notes: { base: "#ea580c", deep: "#9a3412", light: "#fb923c" },
  presentation: { base: "#e11d48", deep: "#9f1239", light: "#fb7185" },
  reading: { base: "#d97706", deep: "#92400e", light: "#fbbf24" },
  report: { base: "#7c3aed", deep: "#5b21b6", light: "#a78bfa" },
  sparkles: { base: "#2b2b2b", deep: "#0a0a0a", light: "#8a8a8a" },
  spreadsheet: { base: "#059669", deep: "#065f46", light: "#34d399" },
};

/* Speech bubble with a tail: the bubble body, the tail hangs from the bottom-left. */
const NOTES_BUBBLE =
  "M5.5 6H14.5A3.5 3.5 0 0 1 18 9.5V15.5A3.5 3.5 0 0 1 14.5 19H9.5L6.9 21.95A0.9 0.9 0 0 1 5.5 21.3V19A3.5 3.5 0 0 1 2 15.5V9.5A3.5 3.5 0 0 1 5.5 6Z";

/* Envelope: the V where the flap meets the body; drawn as a gap in a mask. */
const MAIL_FOLD = "M2 8.6L11.2 14.1A1.5 1.5 0 0 0 12.8 14.1L22 8.6";

/* Presentation stand: a centre pole on a rounded foot. */
const PRESENTATION_STAND =
  "M11 17.5H13V20H16A1 1 0 0 1 17 21A1 1 0 0 1 16 22H8A1 1 0 0 1 7 21A1 1 0 0 1 8 20H11Z";

/* Open book: two pages that dip into the spine at the top and bottom. */
const READING_BOOK =
  "M2.5 6A2 2 0 0 1 4.5 4C7.5 4.2 10.5 5.2 12 7.3C13.5 5.2 16.5 4.2 19.5 4A2 2 0 0 1 21.5 6V17.4A2 2 0 0 1 19.5 19.4C16.5 19.2 13.5 20.2 12 22.3C10.5 20.2 7.5 19.2 4.5 19.4A2 2 0 0 1 2.5 17.4Z";

/* Four-point sparkles: a large star with a smaller companion at the lower right. */
const SPARKLE_LARGE =
  "M11 3C11.8 7.2 13.8 9.2 18 10C13.8 10.8 11.8 12.8 11 17C10.2 12.8 8.2 10.8 4 10C8.2 9.2 10.2 7.2 11 3Z";
const SPARKLE_SMALL =
  "M17.5 13C17.85 15.05 18.95 16.15 21 16.5C18.95 16.85 17.85 17.95 17.5 20C17.15 17.95 16.05 16.85 14 16.5C16.05 16.15 17.15 15.05 17.5 13Z";

const GLYPHS: Record<SkillIconKey, (props: SkillGlyphProps) => ReactNode> = {
  // Code diagnostics: a window with a title bar and markup brackets.
  code: ({ deep }) => (
    <>
      <rect fill="#fff" height={16} rx={3} width={18} x={3} y={4} />
      <path
        d="M6 4H18A3 3 0 0 1 21 7V8.5H3V7A3 3 0 0 1 6 4Z"
        fill="#fff"
        fillOpacity={0.6}
      />
      <path
        d="M9.25 11.75L6.75 14.25L9.25 16.75M14.75 11.75L17.25 14.25L14.75 16.75M13 11L11 17.5"
        fill="none"
        stroke={deep}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={1.75}
      />
    </>
  ),
  // Diagram: a root node branching into two child nodes.
  diagram: () => (
    <>
      <rect fill="#fff" height={6} rx={1.75} width={7} x={8.5} y={3} />
      <rect
        fill="#fff"
        fillOpacity={0.6}
        height={6}
        rx={1.75}
        width={7}
        x={2.5}
        y={15}
      />
      <rect
        fill="#fff"
        fillOpacity={0.6}
        height={6}
        rx={1.75}
        width={7}
        x={14.5}
        y={15}
      />
      <path
        d="M12 9V12M6 15V12H18V15"
        fill="none"
        stroke="#fff"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeOpacity={0.85}
        strokeWidth={1.5}
      />
    </>
  ),
  // Business email: an envelope whose flap is cut free from the body.
  mail: ({ id }) => (
    <>
      <clipPath id={`${id}-body`}>
        <rect height={14} rx={3} width={18} x={3} y={5.5} />
      </clipPath>
      <mask id={`${id}-fold`}>
        <rect fill="#fff" height={24} width={24} />
        <path d={MAIL_FOLD} fill="none" stroke="#000" strokeWidth={1.3} />
      </mask>
      <g clipPath={`url(#${id}-body)`} mask={`url(#${id}-fold)`}>
        <rect fill="#fff" height={14} width={18} x={3} y={5.5} />
        <path d={`${MAIL_FOLD}V4H2Z`} fill="#fff" fillOpacity={0.6} />
      </g>
    </>
  ),
  // Meeting notes: a speech bubble with a second speaker peeking out behind.
  notes: ({ deep, id }) => (
    <>
      <mask id={`${id}-halo`}>
        <rect fill="#fff" height={24} width={24} />
        <path d={NOTES_BUBBLE} fill="#000" stroke="#000" strokeWidth={2} />
      </mask>
      <rect
        fill="#fff"
        fillOpacity={0.6}
        height={7}
        mask={`url(#${id}-halo)`}
        rx={3}
        width={7}
        x={15}
        y={2}
      />
      <path d={NOTES_BUBBLE} fill="#fff" />
      <rect fill={deep} height={1.6} rx={0.8} width={9} x={5.5} y={9.7} />
      <rect fill={deep} height={1.6} rx={0.8} width={6} x={5.5} y={13.7} />
    </>
  ),
  // Presentation: a board with a trend line on a stand.
  presentation: ({ deep }) => (
    <>
      <rect fill="#fff" height={13.5} rx={3} width={18} x={3} y={3} />
      <path
        d="M6.5 12.5L10.25 9L13 11L17.5 6.75"
        fill="none"
        stroke={deep}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={1.75}
      />
      <path d={PRESENTATION_STAND} fill="#fff" fillOpacity={0.6} />
    </>
  ),
  // Deep reading: an open book with text lines on both pages.
  reading: ({ deep }) => (
    <>
      <path d={READING_BOOK} fill="#fff" />
      <path
        d="M12 7.6V22"
        stroke={deep}
        strokeLinecap="round"
        strokeWidth={1.5}
      />
      <rect fill={deep} height={1.5} rx={0.75} width={4.4} x={5.2} y={9.8} />
      <rect fill={deep} height={1.5} rx={0.75} width={3.2} x={5.2} y={12.8} />
      <rect fill={deep} height={1.5} rx={0.75} width={4.4} x={14.4} y={9.8} />
      <rect fill={deep} height={1.5} rx={0.75} width={3.2} x={14.4} y={12.8} />
    </>
  ),
  // Weekly report: a document with a folded corner, a title line and rising bars.
  report: ({ deep }) => (
    <>
      <path
        d="M6 2.5H14L19.5 8V19A2.5 2.5 0 0 1 17 21.5H6A2.5 2.5 0 0 1 3.5 19V5A2.5 2.5 0 0 1 6 2.5Z"
        fill="#fff"
      />
      <path
        d="M14 2.5V5.5A2.5 2.5 0 0 0 16.5 8H19.5Z"
        fill="#fff"
        fillOpacity={0.6}
      />
      <rect fill={deep} height={1.5} rx={0.75} width={5} x={6.5} y={5.25} />
      <rect fill={deep} height={4} rx={0.75} width={2.5} x={6.5} y={14} />
      <rect fill={deep} height={6.5} rx={0.75} width={2.5} x={10.75} y={11.5} />
      <rect fill={deep} height={9} rx={0.75} width={2.5} x={15} y={9} />
    </>
  ),
  // Fallback for uploaded or unknown skills.
  sparkles: () => (
    <>
      <path d={SPARKLE_LARGE} fill="#fff" />
      <path d={SPARKLE_SMALL} fill="#fff" fillOpacity={0.6} />
    </>
  ),
  // Spreadsheet: a sheet with a deep header row and a 3×2 grid.
  spreadsheet: ({ deep, id }) => (
    <>
      <clipPath id={`${id}-sheet`}>
        <rect height={18} rx={3} width={18} x={3} y={3} />
      </clipPath>
      <g clipPath={`url(#${id}-sheet)`}>
        <rect fill="#fff" height={18} width={18} x={3} y={3} />
        <rect fill={deep} height={6} width={18} x={3} y={3} />
        <rect fill={deep} height={18} width={1.5} x={8} y={3} />
        <rect fill={deep} height={18} width={1.5} x={14.5} y={3} />
        <rect fill={deep} height={1.5} width={18} x={3} y={14.25} />
      </g>
    </>
  ),
};

type SkillIconProps = {
  className?: string;
  icon: SkillIconKey;
  /** Tile edge length in pixels. Defaults to 44 (matches `size-11`). */
  size?: number;
};

export function SkillIcon({
  className,
  icon,
  size = TILE_SIZE,
}: SkillIconProps) {
  const reactId = useId();
  const id = `skill-icon-${icon}-${reactId.replaceAll(/[^a-zA-Z0-9]/g, "")}`;
  const { base, deep, light } = SKILL_ICON_PALETTES[icon];
  const Glyph = GLYPHS[icon];
  // A soft tinted shadow lifts the tile off the card without a hard edge.
  const style = { filter: `drop-shadow(0 3px 5px ${base}55)` } as CSSProperties;

  return (
    <svg
      aria-hidden="true"
      className={cn("shrink-0", className)}
      height={size}
      style={style}
      viewBox={`0 0 ${TILE_SIZE} ${TILE_SIZE}`}
      width={size}
    >
      <defs>
        <linearGradient id={`${id}-tile`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={light} />
          <stop offset="1" stopColor={base} />
        </linearGradient>
        <radialGradient cy="0" id={`${id}-sheen`} r="0.9">
          <stop offset="0" stopColor="#fff" stopOpacity={0.32} />
          <stop offset="0.55" stopColor="#fff" stopOpacity={0} />
        </radialGradient>
        <linearGradient id={`${id}-shade`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0.55" stopColor="#000" stopOpacity={0} />
          <stop offset="1" stopColor="#000" stopOpacity={0.14} />
        </linearGradient>
        <clipPath id={`${id}-tile-clip`}>
          <rect height={TILE_SIZE} rx={TILE_RADIUS} width={TILE_SIZE} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${id}-tile-clip)`}>
        <rect fill={`url(#${id}-tile)`} height={TILE_SIZE} width={TILE_SIZE} />
        <rect fill={`url(#${id}-sheen)`} height={TILE_SIZE} width={TILE_SIZE} />
        <rect fill={`url(#${id}-shade)`} height={TILE_SIZE} width={TILE_SIZE} />
        <g transform={`translate(${GLYPH_INSET} ${GLYPH_INSET})`}>
          <Glyph deep={deep} id={id} />
        </g>
        <rect
          fill="none"
          height={TILE_SIZE - 1.5}
          rx={TILE_RADIUS - 0.75}
          stroke="#fff"
          strokeOpacity={0.25}
          strokeWidth={1.5}
          width={TILE_SIZE - 1.5}
          x={0.75}
          y={0.75}
        />
      </g>
    </svg>
  );
}
