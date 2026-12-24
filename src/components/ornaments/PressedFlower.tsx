interface PressedFlowerProps {
  className?: string;
  variant?: 'rose' | 'gypsophila';
}

/** A flattened, slightly translucent pressed flower — decorative only. */
export function PressedFlower({ className, variant = 'rose' }: PressedFlowerProps) {
  if (variant === 'gypsophila') {
    return (
      <svg viewBox="0 0 120 160" className={className} aria-hidden="true">
        <g stroke="#9a8f6e" strokeWidth="0.9" fill="none" strokeLinecap="round">
          <path d="M60 158C58 120 56 90 52 60M56 100c-10-12-20-20-30-24M54 80c10-10 22-16 34-18M53 64c-8-10-12-20-14-30M52 60c6-12 14-20 24-26M60 130c8-8 18-12 28-12" />
        </g>
        {[[26, 76], [22, 70], [30, 70], [88, 62], [94, 58], [84, 56], [39, 34], [35, 28], [44, 30], [76, 34], [82, 30], [72, 28], [88, 118], [94, 114], [52, 58], [48, 52]].map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r={2.6 + (i % 3) * 0.6} fill="#f4ecdf" stroke="#cdbfa6" strokeWidth="0.6" />
        ))}
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 140 180" className={className} aria-hidden="true">
      <defs>
        <radialGradient id="pf-petal" cx="50%" cy="45%" r="60%">
          <stop offset="0%" stopColor="#b7787a" stopOpacity="0.9" />
          <stop offset="70%" stopColor="#cfa9a5" stopOpacity="0.8" />
          <stop offset="100%" stopColor="#e6cfca" stopOpacity="0.55" />
        </radialGradient>
      </defs>
      <path d="M70 176C72 140 70 110 68 82" stroke="#7d8766" strokeWidth="1.6" fill="none" strokeLinecap="round" />
      <path d="M70 140c-14-6-26-4-34 4 12 6 24 4 34-4ZM69 118c12-8 24-8 32-2-10 8-22 8-32 2Z" fill="#8d987b" opacity="0.75" />
      <g transform="translate(68 58)" opacity="0.92">
        {[0, 72, 144, 216, 288].map((r) => (
          <ellipse key={r} rx="16" ry="24" cy="-16" fill="url(#pf-petal)" transform={`rotate(${r})`} />
        ))}
        {[36, 108, 180, 252, 324].map((r) => (
          <ellipse key={r} rx="11" ry="16" cy="-10" fill="#b36f74" opacity="0.55" transform={`rotate(${r})`} />
        ))}
        <circle r="6" fill="#7a3f45" opacity="0.7" />
      </g>
    </svg>
  );
}
