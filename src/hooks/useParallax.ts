import { useEffect, useRef } from 'react';
import { useMotion } from '@/context/MotionContext';

/**
 * Gentle scroll parallax using transform only (GPU-friendly, no layout).
 * `speed` is a fraction of scroll distance (0.08 = barely moves).
 * Disabled entirely under reduced motion.
 */
export function useParallax<T extends HTMLElement>(speed = 0.08, axis: 'y' | 'x' = 'y') {
  const ref = useRef<T | null>(null);
  const { reduced } = useMotion();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reduced) {
      el.style.transform = '';
      return;
    }
    let frame = 0;
    let visible = true;
    const io = new IntersectionObserver(([e]) => (visible = !!e?.isIntersecting), { rootMargin: '20% 0px' });
    io.observe(el);
    const update = () => {
      frame = 0;
      if (!visible) return;
      const rect = el.getBoundingClientRect();
      const offset = (rect.top + rect.height / 2 - window.innerHeight / 2) * -speed;
      el.style.transform = axis === 'y' ? `translate3d(0, ${offset.toFixed(1)}px, 0)` : `translate3d(${offset.toFixed(1)}px, 0, 0)`;
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      cancelAnimationFrame(frame);
      io.disconnect();
    };
  }, [speed, axis, reduced]);

  return ref;
}
