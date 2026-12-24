import { useInView } from '@/hooks/useInView';
import { cx } from '@/utils/cx';

interface BotanicalProps {
  className?: string;
  /** Draws its strokes in when an ancestor gets `.is-visible` (see motion.css). */
  draw?: boolean;
  variant?: 'olive' | 'cypress' | 'fern';
  title?: string;
}

/** Fine-line botanical engravings. Strokes use pathLength=1 so they can "draw in". */
export function Botanical({ className, draw = false, variant = 'olive', title }: BotanicalProps) {
  const common = { pathLength: 1, vectorEffect: 'non-scaling-stroke' as const };
  const [ref, inView] = useInView<SVGSVGElement>();
  return (
    <svg
      ref={ref}
      viewBox="0 0 200 120"
      className={cx(draw && 'draw-in', draw && inView && 'is-visible', className)}
      fill="none"
      stroke="currentColor"
      strokeWidth="1"
      strokeLinecap="round"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      {variant === 'olive' && (
        <g>
          <path {...common} d="M8 104C52 92 98 66 192 14" />
          {[
            [36, 95, -32], [52, 88, 30], [66, 80, -38], [82, 72, 26], [96, 62, -40], [112, 54, 22], [126, 44, -42], [142, 36, 18], [156, 28, -44], [172, 20, 14],
          ].map(([x, y, r], i) => (
            <path
              key={i}
              {...common}
              d={`M${x} ${y}c6-8 16-12 26-12-6 8-16 12-26 12Z`}
              transform={`rotate(${r} ${x} ${y})`}
            />
          ))}
          <circle {...common} cx="104" cy="70" r="3.2" />
          <circle {...common} cx="150" cy="40" r="2.8" />
        </g>
      )}
      {variant === 'cypress' && (
        <g>
          <path {...common} d="M100 116V8" />
          {Array.from({ length: 11 }).map((_, i) => {
            const y = 16 + i * 9;
            const w = 6 + Math.sin((i / 10) * Math.PI) * 14;
            return <path key={i} {...common} d={`M100 ${y}c-${w} 4-${w} 8-${w * 0.4} 10M100 ${y}c${w} 4 ${w} 8 ${w * 0.4} 10`} />;
          })}
        </g>
      )}
      {variant === 'fern' && (
        <g>
          <path {...common} d="M20 110C70 90 120 60 180 10" />
          {Array.from({ length: 14 }).map((_, i) => {
            const t = i / 13;
            const x = 20 + t * 160;
            const y = 110 - t * 100 - Math.sin(t * Math.PI) * 6;
            const l = 16 - t * 9;
            return <path key={i} {...common} d={`M${x} ${y}q-${l * 0.2} -${l} -${l * 0.9} -${l * 1.2}M${x} ${y}q${l} ${l * 0.1} ${l * 1.3} ${l * 0.6}`} />;
          })}
        </g>
      )}
    </svg>
  );
}
