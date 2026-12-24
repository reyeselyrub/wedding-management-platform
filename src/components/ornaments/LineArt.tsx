import type { ReactNode } from 'react';
import { useInView } from '@/hooks/useInView';
import { cx } from '@/utils/cx';

/**
 * Fine-line engraved illustrations (original artwork).
 * Every stroke uses pathLength=1 so it can "draw in" when `draw` is set
 * (motion.css handles the animation and the reduced-motion fallback).
 */
interface LineArtProps {
  className?: string;
  draw?: boolean;
  title?: string;
}

const stroke = { pathLength: 1, vectorEffect: 'non-scaling-stroke' as const };

function LineSvg({ viewBox, className, draw, title, strokeWidth = 1, children }: LineArtProps & { viewBox: string; strokeWidth?: number; children: ReactNode }) {
  const [ref, inView] = useInView<SVGSVGElement>();
  return (
    <svg
      ref={ref}
      viewBox={viewBox}
      className={cx(draw && 'draw-in', draw && inView && 'is-visible', className)}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      {children}
    </svg>
  );
}

/** A long-stemmed garden rose with a second bloom and leaves. */
export function RoseLineArt(props: LineArtProps) {
  return (
    <LineSvg viewBox="0 0 160 250" {...props}>
      {/* main bloom */}
      <g transform="translate(92 46) rotate(-8)">
        <path {...stroke} d="M-24 2C-26-14-12-26 2-25 16-24 26-13 24 2 22 16 10 24-4 23-17 22-24 13-24 2" />
        <path {...stroke} d="M-3-4C-8-11 1-17 8-11 15-5 7 6-3 5-12 4-14-8-6-15 2-21 14-18 17-8" />
        <path {...stroke} d="M-24 2C-15 3-9 10-4 23M24 2C15 1 9 9 8 21M2-25C0-17 4-11 13-12M-19-13C-12-12-8-6-9 2" />
        <path {...stroke} d="M-12 22C-8 30 6 32 12 22M-6 24C-4 34 2 36 4 40" />
      </g>
      {/* second, half-open bloom */}
      <g transform="translate(44 104) rotate(14)">
        <path {...stroke} d="M-18 4C-20-8-10-18 1-18 12-17 19-8 17 4 15 14 6 19-3 18-12 17-18 12-18 4" />
        <path {...stroke} d="M-2-2C-6-8 2-12 7-7 11-2 5 6-3 4-9 2-9-8-2-12" />
        <path {...stroke} d="M-18 4C-10 4-6 10-3 18M17 4C10 4 6 10 6 16M1-18C0-12 3-8 9-9" />
        <path {...stroke} d="M-10 16C-6 22 4 24 9 16" />
      </g>
      {/* stems */}
      <path {...stroke} d="M90 84C88 120 76 150 74 184S78 232 80 246" />
      <path {...stroke} d="M48 124C56 142 66 156 76 170" />
      {/* leaves */}
      <path {...stroke} d="M84 132C98 118 116 116 128 122 116 134 98 138 84 132ZM86 132C100 128 112 124 126 122" />
      <path {...stroke} d="M78 160C92 152 106 156 114 166 100 170 88 168 78 160ZM80 160C92 160 102 162 112 166" />
      <path {...stroke} d="M76 196C62 184 46 184 36 192 48 202 64 204 76 196ZM74 196C62 194 50 192 38 192" />
      <path {...stroke} d="M60 150C50 142 38 144 32 152 42 158 52 158 60 150Z" />
      {/* thorns */}
      <path {...stroke} d="M86 104l5-3M80 144l-5-2M76 214l5-3" />
    </LineSvg>
  );
}

/** Two interlocking wedding bands, a small solitaire on top. */
export function WeddingRings(props: LineArtProps) {
  return (
    <LineSvg viewBox="0 0 96 64" {...props}>
      <ellipse {...stroke} cx="38" cy="38" rx="17" ry="17" />
      <ellipse {...stroke} cx="38" cy="38" rx="13.5" ry="13.5" />
      <ellipse {...stroke} cx="58" cy="38" rx="17" ry="17" />
      <ellipse {...stroke} cx="58" cy="38" rx="13.5" ry="13.5" />
      <path {...stroke} d="M33 21l5-7 5 7-5 3ZM33 21h10M38 14v10" />
      <path {...stroke} d="M30 10l-3-3M38 7V3M46 10l3-3" />
    </LineSvg>
  );
}

/** Two champagne coupes meeting in a toast, with a few rising bubbles. */
export function ChampagneCoupes(props: LineArtProps) {
  const coupe = (
    <>
      <path {...stroke} d="M-16 0C-16 11 16 11 16 0Z" />
      <path {...stroke} d="M-13 3C-8 6 8 6 13 3" />
      <path {...stroke} d="M0 8V30M-9 32C-9 29 9 29 9 32Z" />
    </>
  );
  return (
    <LineSvg viewBox="0 0 110 76" {...props}>
      <g transform="translate(36 30) rotate(-14)">{coupe}</g>
      <g transform="translate(74 30) rotate(14)">{coupe}</g>
      <path {...stroke} d="M55 16V8M49 18l-4-5M61 18l4-5" />
      <circle {...stroke} cx="30" cy="16" r="1.4" />
      <circle {...stroke} cx="36" cy="10" r="1" />
      <circle {...stroke} cx="80" cy="14" r="1.4" />
      <circle {...stroke} cx="74" cy="8" r="1" />
    </LineSvg>
  );
}

/** A calligraphic flourish with a small heart at its centre. */
export function Flourish(props: LineArtProps) {
  return (
    <LineSvg viewBox="0 0 240 30" strokeWidth={0.9} {...props}>
      <path {...stroke} d="M120 22c-6-5-12-9-12-14 0-4 6-6 12 0 6-6 12-4 12 0 0 5-6 9-12 14Z" />
      <path {...stroke} d="M104 15C88 15 80 6 66 6 54 6 50 16 58 18 66 20 66 10 56 10 40 10 30 22 4 16" />
      <path {...stroke} d="M136 15C152 15 160 6 174 6 186 6 190 16 182 18 174 20 174 10 184 10 200 10 210 22 236 16" />
      <circle cx="4" cy="16" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="236" cy="16" r="1.2" fill="currentColor" stroke="none" />
    </LineSvg>
  );
}

/** A small hand-drawn heart, slightly uneven. */
export function HandDrawnHeart(props: LineArtProps) {
  return (
    <LineSvg viewBox="0 0 40 36" strokeWidth={1.2} {...props}>
      <path {...stroke} d="M20 33C12 26 3 19 3 11 3 5 8 2 12 2c4 0 7 3 8 6 1-3 4-6 8-6 5 0 9 3 9 9 0 8-9 15-17 22" />
      <path {...stroke} d="M21 31C14 25 6 18 6 11" opacity="0.5" />
    </LineSvg>
  );
}

/** Embossed lace garland: a central rosette with scrolling leaves. */
export function LaceGarland({ className }: { className?: string }) {
  const half = (
    <>
      <path d="M86 18C74 8 62 26 50 16S28 10 20 18 6 22 2 16" />
      <path d="M74 12c-2-6 2-10 8-10-1 6-4 9-8 10ZM60 22c0 6 4 9 9 9 0-6-4-9-9-9ZM44 14c-3-5-1-10 5-11 0 5-2 9-5 11ZM30 20c1 6 5 8 10 7-1-5-5-8-10-7ZM16 15c-3-4-2-8 3-9 0 4-1 7-3 9Z" />
      {[[66, 14], [38, 18], [24, 12], [10, 20]].map(([x, y]) => (
        <circle key={`${x}`} cx={x} cy={y} r="1.6" />
      ))}
    </>
  );
  return (
    <svg viewBox="0 0 200 40" className={className} fill="none" stroke="currentColor" strokeWidth="0.9" strokeLinecap="round" aria-hidden="true">
      <g>{half}</g>
      <g transform="translate(200 0) scale(-1 1)">{half}</g>
      <circle cx="100" cy="18" r="11" />
      <circle cx="100" cy="18" r="6.5" />
      <path d="M100 11.5c3 2 3 6 0 7-3-1-3-5 0-7ZM93.5 18c2-3 6-3 7 0-1 3-5 3-7 0ZM106.5 18c-2 3-6 3-7 0 1-3 5-3 7 0Z" />
      {Array.from({ length: 12 }).map((_, i) => {
        const a = (i / 12) * Math.PI * 2;
        return <circle key={i} cx={100 + Math.cos(a) * 14} cy={18 + Math.sin(a) * 14} r="1.1" />;
      })}
    </svg>
  );
}
