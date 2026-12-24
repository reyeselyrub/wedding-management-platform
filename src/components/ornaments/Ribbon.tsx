import { useId } from 'react';

/** A silk ribbon that drapes behind paper. Decorative only. */
export function Ribbon({ className }: { className?: string }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg viewBox="0 0 400 120" preserveAspectRatio="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`r${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#d9b8b2" />
          <stop offset="45%" stopColor="#cfa9a5" />
          <stop offset="55%" stopColor="#bf918d" />
          <stop offset="100%" stopColor="#d6b3ae" />
        </linearGradient>
      </defs>
      <path d="M0 52C80 30 150 78 210 60S330 22 400 44v22C330 44 270 92 210 82S80 52 0 74Z" fill={`url(#r${id})`} opacity="0.92" />
      <path d="M0 56C80 34 150 82 210 64S330 26 400 48" stroke="rgba(255,255,255,0.45)" strokeWidth="1" fill="none" />
    </svg>
  );
}
