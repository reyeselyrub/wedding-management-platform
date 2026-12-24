import { useId } from 'react';

interface IllustratedStampProps {
  className?: string;
  /** Denomination in the corner, e.g. "2027". */
  value?: string;
  /** Caption along the bottom, e.g. "Montalcino". */
  caption?: string;
  tone?: 'wine' | 'sage';
  /** Overlay a circular postmark with this text (repeated around the ring). */
  postmark?: string;
  /** Cancellation ink; use a pale ink on dark stationery. */
  postmarkInk?: string;
}

/**
 * A perforated postage stamp with an engraved Tuscan vignette (cypresses,
 * hills and a villa) and an optional cancellation mark. Original artwork,
 * transparent background, decorative only.
 */
export function IllustratedStamp({ className, value = '', caption = '', tone = 'wine', postmark, postmarkInk = '#3a2c29' }: IllustratedStampProps) {
  const id = useId().replace(/:/g, '');
  const ink = tone === 'wine' ? '#6f3138' : '#56603f';
  const wash = tone === 'wine' ? '#e9d3cd' : '#dfe2d1';
  const perf: Array<[number, number]> = [];
  for (let x = 0; x <= 100; x += 100 / 14) perf.push([x, 0], [x, 124]);
  for (let y = 124 / 17; y < 124; y += 124 / 17) perf.push([0, y], [100, y]);

  return (
    <svg viewBox="-4 -4 168 132" className={className} aria-hidden="true" overflow="visible">
      <defs>
        <mask id={`m${id}`} maskUnits="userSpaceOnUse">
          <rect x="-2" y="-2" width="104" height="128" fill="#fff" />
          {perf.map(([x, y], i) => (
            <circle key={i} cx={x} cy={y} r="2.7" fill="#000" />
          ))}
        </mask>
        <filter id={`f${id}`} x="-10%" y="-10%" width="120%" height="120%">
          <feDropShadow dx="0" dy="1.5" stdDeviation="1.6" floodColor="#2b1a16" floodOpacity="0.28" />
        </filter>
        <path id={`ring${id}`} d="M118 74a26 26 0 1 1 0.01 0" />
      </defs>

      <g filter={`url(#f${id})`}>
        <rect x="0" y="0" width="100" height="124" fill="#fbf7ef" mask={`url(#m${id})`} />
      </g>
      <rect x="8" y="8" width="84" height="108" fill={wash} />
      <g fill="none" stroke={ink} strokeWidth="0.8" strokeLinecap="round">
        <rect x="8" y="8" width="84" height="108" strokeWidth="1.4" />
        <rect x="11" y="11" width="78" height="102" strokeWidth="0.5" />
        {/* sun & sky hatching */}
        <circle cx="66" cy="34" r="8" />
        {Array.from({ length: 6 }).map((_, i) => (
          <path key={i} d={`M14 ${22 + i * 5}h${20 - i * 2}`} strokeWidth="0.4" opacity="0.6" />
        ))}
        {/* hills */}
        <path d="M11 70c14-8 26-10 40-4s26 2 38-6" />
        <path d="M11 84c18-8 34-6 48 0s20 2 30-4" />
        {Array.from({ length: 7 }).map((_, i) => (
          <path key={i} d={`M${14 + i * 11} ${94 - (i % 2) * 2}q4-5 8 0`} strokeWidth="0.5" />
        ))}
        {/* villa */}
        <path d="M40 66v-10h18v10M38 56l11-6 11 6M44 60h2M52 60h2M48 66v-4h2v4" />
        {/* cypresses */}
        {(
          [
            [26, 72, 30],
            [32, 70, 24],
            [70, 68, 28],
            [77, 70, 22],
          ] as const
        ).map(([x, y, h]) => (
          <path key={`${x}`} d={`M${x} ${y}c-3-${h * 0.4}-2-${h * 0.8} 0-${h}c2 ${h * 0.2} 3 ${h * 0.6} 0 ${h}Z`} fill={ink} fillOpacity="0.85" />
        ))}
      </g>
      <text x="14" y="21" fill={ink} fontFamily="var(--font-display)" fontStyle="italic" fontSize="11" fontWeight="600">
        {value}
      </text>
      <text x="50" y="108" textAnchor="middle" fill={ink} fontFamily="var(--font-ui)" fontSize="6.4" fontWeight="700" letterSpacing="1.6">
        {caption.toUpperCase()}
      </text>

      {postmark && (
        <g fill="none" stroke={postmarkInk} strokeOpacity="0.7" strokeWidth="1.1">
          <circle cx="92" cy="74" r="32" />
          <circle cx="92" cy="74" r="20" strokeWidth="0.8" />
          <text fill={postmarkInk} fillOpacity="0.75" stroke="none" fontFamily="var(--font-ui)" fontSize="6.6" fontWeight="700" letterSpacing="1.4">
            <textPath href={`#ring${id}`}>{postmark}</textPath>
          </text>
          <text x="92" y="77" textAnchor="middle" fill={postmarkInk} fillOpacity="0.75" stroke="none" fontFamily="var(--font-display)" fontSize="9" fontStyle="italic" fontWeight="600">
            {value}
          </text>
          {[0, 1, 2, 3].map((i) => (
            <path key={i} d={`M126 ${62 + i * 8}c6-4 10 4 16 0s10 4 16 0`} strokeWidth="1" />
          ))}
        </g>
      )}
    </svg>
  );
}
