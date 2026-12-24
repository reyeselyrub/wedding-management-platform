import { useId } from 'react';
import { useWedding } from '@/context/WeddingContext';

interface WaxSealProps {
  size?: number;
  className?: string;
  tone?: 'wine' | 'ivory';
}

/** Wax seal with an irregular poured edge and embossed initials. */
export function WaxSeal({ size = 96, className, tone = 'wine' }: WaxSealProps) {
  const { couple } = useWedding();
  const id = useId().replace(/:/g, '');
  const base = tone === 'wine' ? ['#8a3c45', '#6f3138', '#4a1c22'] : ['#fbf6ec', '#efe5d4', '#d9c9b0'];
  const ink = tone === 'wine' ? 'rgba(255,235,230,0.55)' : 'rgba(120,96,70,0.6)';
  const shade = tone === 'wine' ? 'rgba(30,8,10,0.45)' : 'rgba(110,86,60,0.35)';
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} className={className} aria-hidden="true">
      <defs>
        <radialGradient id={`g${id}`} cx="40%" cy="35%" r="70%">
          <stop offset="0%" stopColor={base[0]} />
          <stop offset="60%" stopColor={base[1]} />
          <stop offset="100%" stopColor={base[2]} />
        </radialGradient>
        <filter id={`s${id}`} x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="2.5" stdDeviation="2.5" floodColor="#2b1a16" floodOpacity="0.35" />
        </filter>
      </defs>
      <path
        filter={`url(#s${id})`}
        fill={`url(#g${id})`}
        d="M60 6c8 0 11 4 18 6s13 1 17 7 2 11 6 17 9 9 9 17-6 10-7 17 3 13-2 19-11 5-17 9-8 10-16 11-12-4-19-4-13 5-20 1-6-10-11-15-12-6-14-13 3-12 1-19-7-11-4-18 9-8 13-13 4-12 11-15 11 1 17-2 7-5 13-5Z"
      />
      <circle cx="60" cy="60" r="36" fill="none" stroke={shade} strokeWidth="2.5" />
      <circle cx="60" cy="60" r="34" fill="none" stroke={ink} strokeWidth="1" />
      <circle cx="60" cy="60" r="29" fill="none" stroke={ink} strokeWidth="0.6" strokeDasharray="1 2.4" />
      <text x="47" y="66" textAnchor="middle" fill={shade} fontFamily="var(--font-display)" fontStyle="italic" fontSize="26" dy="1">
        {couple.monogram[0]}
      </text>
      <text x="47" y="66" textAnchor="middle" fill={ink} fontFamily="var(--font-display)" fontStyle="italic" fontSize="26">
        {couple.monogram[0]}
      </text>
      <text x="73" y="72" textAnchor="middle" fill={shade} fontFamily="var(--font-display)" fontStyle="italic" fontSize="26" dy="1">
        {couple.monogram[1]}
      </text>
      <text x="73" y="72" textAnchor="middle" fill={ink} fontFamily="var(--font-display)" fontStyle="italic" fontSize="26">
        {couple.monogram[1]}
      </text>
      <path d="M44 84c5 3 11 4 16 4s11-1 16-4" fill="none" stroke={ink} strokeWidth="0.8" />
    </svg>
  );
}
