import type { CSSProperties } from 'react';
import { cx } from '@/utils/cx';
import styles from './stationery.module.css';

/**
 * Builds one tile of fan lace (Chantilly-style scallops with spokes and eyelets)
 * as an SVG data URL, so the trim repeats horizontally at any width and
 * scales with the element's height. Original artwork.
 */
function laceTile(color: string) {
  const cx0 = 28;
  const cy0 = 6;
  const R = 21;
  const scallops = 7;
  const pt = (r: number, a: number) => [cx0 + r * Math.cos(a), cy0 + r * Math.sin(a)] as const;
  const f = (n: number) => n.toFixed(2);

  // Outer scalloped rim (a chain of small outward arcs).
  let rim = `M${f(cx0 + R)} ${cy0}`;
  for (let i = 0; i < scallops; i++) {
    const a1 = (Math.PI * (i + 1)) / scallops;
    const am = (Math.PI * (i + 0.5)) / scallops;
    const [qx, qy] = pt(R + 6, am);
    const [x1, y1] = pt(R, a1);
    rim += `Q${f(qx)} ${f(qy)} ${f(x1)} ${f(y1)}`;
  }
  // Spokes and eyelets.
  let spokes = '';
  let eyelets = '';
  for (let i = 1; i < 8; i++) {
    const a = (Math.PI * i) / 8;
    const [x0, y0] = pt(7.5, a);
    const [x1, y1] = pt(19.5, a);
    spokes += `M${f(x0)} ${f(y0)}L${f(x1)} ${f(y1)}`;
  }
  for (let i = 0; i < 8; i++) {
    const a = (Math.PI * (i + 0.5)) / 8;
    const [x, y] = pt(15.5, a);
    eyelets += `<circle cx='${f(x)}' cy='${f(y)}' r='1.25'/>`;
  }
  // Picot loops along the rim.
  let picots = '';
  for (let i = 0; i < scallops; i++) {
    const [x, y] = pt(R + 6.6, (Math.PI * (i + 0.5)) / scallops);
    picots += `<circle cx='${f(x)}' cy='${f(y)}' r='0.9' fill='none'/>`;
  }
  // Header tape with a row of holes.
  let holes = '';
  for (let x = 2; x < 56; x += 4) holes += `<circle cx='${x}' cy='3' r='0.8' fill='none'/>`;

  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='56' height='34' viewBox='0 0 56 34'>
<g fill='${color}' stroke='${color}' stroke-width='0.7' stroke-linecap='round'>
<path d='M0 0.5H56M0 5.5H56' fill='none'/>${holes}
<path d='${rim}Z' fill-opacity='0.16'/>
<path d='M${cx0 + 7.5} ${cy0}A7.5 7.5 0 0 1 ${cx0 - 7.5} ${cy0}Z'/>
<path d='M${cx0 + 12} ${cy0}A12 12 0 0 1 ${cx0 - 12} ${cy0}' fill='none' stroke-dasharray='0.6 1.6'/>
<path d='${spokes}' fill='none'/>${eyelets}${picots}
<path d='M0 6c1.6 3 1.6 7 0 10-1.6-3-1.6-7 0-10ZM56 6c1.6 3 1.6 7 0 10-1.6-3-1.6-7 0-10Z' fill-opacity='0.5'/>
<circle cx='0' cy='19.5' r='1.1'/><circle cx='56' cy='19.5' r='1.1'/>
</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg.replace(/\n/g, ''))}")`;
}

const cache = new Map<string, string>();
const DEFAULT_LACE = '#2f2422';

interface LaceTrimProps {
  className?: string;
  /** Any CSS colour literal (data-URL SVGs cannot read CSS variables). */
  color?: string;
  /** 'down' hangs the scallops downward (a top border); 'up' mirrors it (a bottom border). */
  direction?: 'down' | 'up';
  style?: CSSProperties;
}

/** A horizontal band of fan lace. Decorative. */
export function LaceTrim({ className, color = DEFAULT_LACE, direction = 'down', style }: LaceTrimProps) {
  if (!cache.has(color)) cache.set(color, laceTile(color));
  return <div className={cx(styles.laceTrim, className)} data-direction={direction} style={{ ...style, backgroundImage: cache.get(color) }} aria-hidden="true" />;
}

/**
 * Lace along the top or bottom edge of a (darker) section, reaching out over
 * the neighbouring section. Same fan lace, colour and scale as the venue band.
 */
export function LaceEdge({ edge, className }: { edge: 'top' | 'bottom'; className?: string }) {
  if (!cache.has(DEFAULT_LACE)) cache.set(DEFAULT_LACE, laceTile(DEFAULT_LACE));
  return <div className={cx(styles.laceTrim, styles.laceEdge, className)} data-edge={edge} style={{ backgroundImage: cache.get(DEFAULT_LACE) }} aria-hidden="true" />;
}
