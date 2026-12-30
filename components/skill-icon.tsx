import { type CSSProperties, type ReactNode, useId } from "react";
import type { CatalogIcon } from "@/lib/ai/system-skill-catalog";
import { cn } from "@/lib/utils";

/**
 * Skill icon tile shared by the admin skill pages and the chat skills page.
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
 *
 * The key set (`CatalogIcon`) is owned by `lib/ai/system-skill-catalog.ts`;
 * both pages resolve a skill to the same key, so a skill looks the same
 * wherever it is listed.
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

export const SKILL_ICON_PALETTES: Record<CatalogIcon, SkillIconPalette> = {
  chart: { base: "#0ea5e9", deep: "#0369a1", light: "#7dd3fc" },
  code: { base: "#475569", deep: "#1e293b", light: "#94a3b8" },
  diagram: { base: "#0d9488", deep: "#115e59", light: "#2dd4bf" },
  document: { base: "#d97706", deep: "#92400e", light: "#fbbf24" },
  image: { base: "#0891b2", deep: "#0e7490", light: "#22d3ee" },
  layers: { base: "#4f46e5", deep: "#3730a3", light: "#818cf8" },
  mail: { base: "#2563eb", deep: "#1e40af", light: "#60a5fa" },
  notes: { base: "#ea580c", deep: "#9a3412", light: "#fb923c" },
  palette: { base: "#c026d3", deep: "#86198f", light: "#e879f9" },
  presentation: { base: "#e11d48", deep: "#9f1239", light: "#fb7185" },
  puzzle: { base: "#65a30d", deep: "#3f6212", light: "#a3e635" },
  report: { base: "#7c3aed", deep: "#5b21b6", light: "#a78bfa" },
  route: { base: "#0284c7", deep: "#075985", light: "#38bdf8" },
  sheet: { base: "#059669", deep: "#065f46", light: "#34d399" },
  sparkles: { base: "#2b2b2b", deep: "#0a0a0a", light: "#8a8a8a" },
};

/* Speech bubble with a tail: the bubble body, the tail hangs from the bottom-left. */
const NOTES_BUBBLE =
  "M5.5 6H14.5A3.5 3.5 0 0 1 18 9.5V15.5A3.5 3.5 0 0 1 14.5 19H9.5L6.9 21.95A0.9 0.9 0 0 1 5.5 21.3V19A3.5 3.5 0 0 1 2 15.5V9.5A3.5 3.5 0 0 1 5.5 6Z";

/* Envelope: the V where the flap meets the body; drawn as a gap in a mask. */
const MAIL_FOLD = "M2 8.6L11.2 14.1A1.5 1.5 0 0 0 12.8 14.1L22 8.6";

/* Presentation stand: a centre pole on a rounded foot. */
const PRESENTATION_STAND =
  "M11 17.5H13V20H16A1 1 0 0 1 17 21A1 1 0 0 1 16 22H8A1 1 0 0 1 7 21A1 1 0 0 1 8 20H11Z";

/* Page with a folded top-right corner, shared by the document and report glyphs. */
const DOCUMENT_PAGE =
  "M6 2.5H14L19.5 8V19A2.5 2.5 0 0 1 17 21.5H6A2.5 2.5 0 0 1 3.5 19V5A2.5 2.5 0 0 1 6 2.5Z";
const DOCUMENT_FOLD = "M14 2.5V5.5A2.5 2.5 0 0 0 16.5 8H19.5Z";

/* Painter's palette: a disc whose lower-right edge dips into a thumb notch. */
const PALETTE_BODY =
  "M12 3C7.03 3 3 7.03 3 12C3 16.97 7.03 21 12 21C12.83 21 13.5 20.33 13.5 19.5C13.5 19.1 13.35 18.75 13.1 18.5C12.85 18.25 12.7 17.9 12.7 17.5C12.7 16.67 13.37 16 14.2 16H16C18.76 16 21 13.76 21 11C21 6.58 16.97 3 12 3Z";

/* Jigsaw piece: a knob on top and on the right, a socket along the bottom. */
const PUZZLE_PIECE =
  "M8 6.5A3 3 0 0 1 14 6.5H16A2 2 0 0 1 18 8.5V10.5A3 3 0 0 1 18 16.5V18.5A2 2 0 0 1 16 20.5H14A3 3 0 0 0 8 20.5H6A2 2 0 0 1 4 18.5V8.5A2 2 0 0 1 6 6.5Z";

/* Four-point sparkles: a large star with a smaller companion at the lower right. */
const SPARKLE_LARGE =
  "M11 3C11.8 7.2 13.8 9.2 18 10C13.8 10.8 11.8 12.8 11 17C10.2 12.8 8.2 10.8 4 10C8.2 9.2 10.2 7.2 11 3Z";
const SPARKLE_SMALL =
  "M17.5 13C17.85 15.05 18.95 16.15 21 16.5C18.95 16.85 17.85 17.95 17.5 20C17.15 17.95 16.05 16.85 14 16.5C16.05 16.15 17.15 15.05 17.5 13Z";

const GLYPHS: Record<CatalogIcon, (props: SkillGlyphProps) => ReactNode> = {
  // Chart: three rising bars, the tallest in the lead.
  chart: () => (
    <>
      <rect
        fill="#fff"
        fillOpacity={0.6}
        height={7}
        rx={1.25}
        width={4}
        x={3.5}
        y={13.5}
      />
      <rect
        fill="#fff"
        fillOpacity={0.6}
        height={11}
        rx={1.25}
        width={4}
        x={10}
        y={9.5}
      />
      <rect fill="#fff" height={15} rx={1.25} width={4} x={16.5} y={5.5} />
    </>
  ),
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
  // Document: a page with a folded corner, a heading and two text lines.
  document: ({ deep }) => (
    <>
      <path d={DOCUMENT_PAGE} fill="#fff" />
      <path d={DOCUMENT_FOLD} fill="#fff" fillOpacity={0.6} />
      <rect fill={deep} height={1.6} rx={0.8} width={6} x={6.5} y={10.5} />
      <rect fill={deep} height={1.6} rx={0.8} width={11} x={6.5} y={14} />
      <rect fill={deep} height={1.6} rx={0.8} width={11} x={6.5} y={17.5} />
    </>
  ),
  // Image: a photo frame holding a sun and a mountain range.
  image: ({ deep, id }) => (
    <>
      <clipPath id={`${id}-frame`}>
        <rect height={18} rx={3} width={18} x={3} y={3} />
      </clipPath>
      <g clipPath={`url(#${id}-frame)`}>
        <rect fill="#fff" height={18} width={18} x={3} y={3} />
        <path d="M3 21L9 13L13 17L16.5 13.5L21 18V21Z" fill={deep} />
        <circle cx={8.5} cy={8.5} fill={deep} r={2} />
      </g>
    </>
  ),
  // Layers: a top sheet with two more sheets fanning out below it.
  layers: () => (
    <>
      <path d="M12 3L21 8L12 13L3 8Z" fill="#fff" />
      <path
        d="M3 12.5L12 17.5L21 12.5M3 17L12 22L21 17"
        fill="none"
        stroke="#fff"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeOpacity={0.6}
        strokeWidth={1.75}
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
  // Brand design: a painter's palette with four paint dots.
  palette: ({ deep }) => (
    <>
      <path d={PALETTE_BODY} fill="#fff" />
      <circle cx={6.5} cy={10.5} fill={deep} r={1.5} />
      <circle cx={9.5} cy={6.5} fill={deep} r={1.5} />
      <circle cx={14.5} cy={6.5} fill={deep} r={1.5} />
      <circle cx={17.5} cy={10.5} fill={deep} r={1.5} />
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
  // Skill creator: a jigsaw piece.
  puzzle: () => <path d={PUZZLE_PIECE} fill="#fff" />,
  // Weekly report: a document with a folded corner, a title line and rising bars.
  report: ({ deep }) => (
    <>
      <path d={DOCUMENT_PAGE} fill="#fff" />
      <path d={DOCUMENT_FOLD} fill="#fff" fillOpacity={0.6} />
      <rect fill={deep} height={1.5} rx={0.75} width={5} x={6.5} y={5.25} />
      <rect fill={deep} height={4} rx={0.75} width={2.5} x={6.5} y={14} />
      <rect fill={deep} height={6.5} rx={0.75} width={2.5} x={10.75} y={11.5} />
      <rect fill={deep} height={9} rx={0.75} width={2.5} x={15} y={9} />
    </>
  ),
  // Office routing: two stops joined by a path that bends twice.
  route: () => (
    <>
      <circle cx={6} cy={6} fill="#fff" r={2.5} />
      <circle cx={18} cy={18} fill="#fff" r={2.5} />
      <path
        d="M6 7.5V11.5A2 2 0 0 0 8 13.5H16A2 2 0 0 1 18 15.5V16.5"
        fill="none"
        stroke="#fff"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeOpacity={0.85}
        strokeWidth={1.75}
      />
    </>
  ),
  // Sheet: a spreadsheet with a deep header row and a 3×2 grid.
  sheet: ({ deep, id }) => (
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
  // Image generation, and the fallback for uploaded or unknown skills.
  sparkles: () => (
    <>
      <path d={SPARKLE_LARGE} fill="#fff" />
      <path d={SPARKLE_SMALL} fill="#fff" fillOpacity={0.6} />
    </>
  ),
};

type SkillIconProps = {
  className?: string;
  icon: CatalogIcon;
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
