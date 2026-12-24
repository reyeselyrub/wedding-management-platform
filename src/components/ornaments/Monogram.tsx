import { useOptionalWedding } from '@/context/WeddingContext';

interface MonogramProps {
  size?: number;
  className?: string;
  tone?: 'wine' | 'ivory' | 'gold';
  title?: string;
}

/*
 * The couple's monogram: "A & I" inside a double engraved ring, with a closed
 * tulip bud between two leaves beneath (a miniature of the approved tulip-leaf
 * divider). Letters are outlines of the site's own faces (Cormorant Garamond
 * for the initials, Pinyon Script for the ampersand), so the mark renders
 * identically everywhere, including the favicon (public/favicon.svg).
 * Below 40 px the leaf ornament is left out so the initials stay crisp.
 */
const INITIALS = 'M31.55 40.19Q31.68 40.19 31.68 40.34Q31.68 40.5 31.55 40.5Q30.8 40.5 30 40.45Q29.21 40.4 28.46 40.4Q27.63 40.4 27.01 40.45Q26.4 40.5 25.65 40.5Q25.55 40.5 25.55 40.34Q25.55 40.19 25.65 40.19Q26.92 40.19 27.21 39.78Q27.5 39.38 26.92 38.19L24.77 33.71H18.55L17.1 37.07Q16.42 38.65 17.02 39.42Q17.62 40.19 19.25 40.19Q19.38 40.19 19.38 40.34Q19.38 40.5 19.25 40.5Q18.47 40.5 17.82 40.45Q17.17 40.4 16.19 40.4Q15.22 40.4 14.64 40.45Q14.05 40.5 13.22 40.5Q13.12 40.5 13.12 40.34Q13.12 40.19 13.22 40.19Q13.92 40.19 14.44 39.92Q14.96 39.64 15.44 38.91Q15.93 38.19 16.5 36.83L22.04 24.07Q22.06 23.99 22.22 23.98Q22.37 23.96 22.4 24.07L28.64 36.94Q29.26 38.21 29.72 38.93Q30.17 39.64 30.62 39.92Q31.06 40.19 31.55 40.19ZM24.51 33.14 21.49 26.88 18.79 33.14ZM48.47 38.39Q48.47 39.15 48.61 39.54Q48.75 39.93 49.21 40.06Q49.66 40.19 50.57 40.19Q50.62 40.19 50.62 40.34Q50.62 40.5 50.57 40.5Q49.92 40.5 49.13 40.47Q48.34 40.45 47.4 40.45Q46.49 40.45 45.68 40.47Q44.88 40.5 44.23 40.5Q44.18 40.5 44.18 40.34Q44.18 40.19 44.23 40.19Q45.14 40.19 45.61 40.06Q46.07 39.93 46.23 39.54Q46.39 39.15 46.39 38.39V26.36Q46.39 25.6 46.23 25.23Q46.07 24.85 45.61 24.7Q45.14 24.56 44.23 24.56Q44.18 24.56 44.18 24.41Q44.18 24.25 44.23 24.25Q44.88 24.25 45.68 24.29Q46.49 24.33 47.4 24.33Q48.34 24.33 49.14 24.29Q49.95 24.25 50.57 24.25Q50.62 24.25 50.62 24.41Q50.62 24.56 50.57 24.56Q49.66 24.56 49.22 24.72Q48.78 24.87 48.62 25.26Q48.47 25.65 48.47 26.41Z';
const AMPERSAND = 'M34.21 40.4Q33.16 40.4 32.34 40Q31.52 39.59 30.98 38.88Q30.44 38.18 30.24 37.29Q30.04 36.41 30.23 35.47Q30.44 34.54 31.01 33.83Q31.59 33.11 32.39 32.7Q33.19 32.3 34.02 32.3Q34.45 32.3 34.86 32.41Q35.18 32.52 35.43 32.72Q35.76 32.35 35.99 31.97Q36.39 31.38 36.39 30.83Q36.39 30.49 36.28 30.31Q36.16 30.14 36.01 30.03Q35.86 29.93 35.74 29.8Q35.62 29.68 35.62 29.41Q35.62 29.12 35.8 28.94Q35.98 28.76 36.27 28.76Q36.69 28.76 36.93 29.12Q37.17 29.47 37.17 30.05Q37.17 30.8 36.76 31.54Q36.35 32.28 35.69 32.98Q35.03 33.69 34.21 34.36Q33.39 35.03 32.54 35.66Q31.91 36.14 31.37 36.58Q31.39 36.72 31.42 36.85Q31.64 37.72 32.14 38.34Q32.65 38.96 33.33 39.3Q34.02 39.64 34.79 39.64Q35.82 39.64 36.66 39.1Q37.49 38.57 38.02 37.51Q38.43 36.7 38.54 35.58Q38.36 35.49 38.15 35.37Q37.64 35.1 37.16 34.89Q36.67 34.68 36.25 34.68Q35.98 34.68 35.84 34.79Q35.71 34.9 35.71 35.03Q35.71 35.2 35.79 35.34L35.96 35.63Q36.05 35.78 36.05 35.95Q36.05 36.1 35.94 36.25Q35.84 36.39 35.57 36.39Q35.38 36.39 35.23 36.27Q35.08 36.15 35.08 35.81Q35.08 35.36 35.37 34.93Q35.67 34.51 36.16 34.23Q36.64 33.96 37.13 33.96Q37.59 33.96 38.08 34.16Q38.56 34.35 39.05 34.62Q39.53 34.88 39.98 35.07Q40.43 35.27 40.81 35.27Q41.03 35.27 41.16 35.18Q41.3 35.08 41.3 34.95Q41.3 34.79 41.2 34.67Q41.09 34.54 40.98 34.4Q40.87 34.27 40.87 34.06Q40.87 33.86 41 33.75Q41.13 33.64 41.37 33.64Q41.57 33.64 41.72 33.75Q41.86 33.86 41.86 34.22Q41.86 34.64 41.6 35.07Q41.35 35.51 40.94 35.79Q40.53 36.07 40.04 36.07Q39.62 36.07 39.14 35.85Q38.99 35.8 38.85 35.73Q38.68 37.07 38.15 38.02Q37.51 39.21 36.49 39.81Q35.47 40.4 34.21 40.4ZM34.45 33.71Q34.19 33.16 33.85 32.98Q33.46 32.77 33.14 32.77Q32.7 32.77 32.34 33.07Q31.98 33.37 31.74 33.85Q31.51 34.34 31.37 34.93Q31.25 35.63 31.32 36.26Q31.68 35.97 32.08 35.64Q32.82 35.08 33.58 34.45Q34.02 34.1 34.45 33.71Z';
const ORNAMENT = 'M32 48.2C31.1 47.6 30.9 46.2 31.4 45.1C31.6 45.6 31.8 45.9 32 46C32.2 45.9 32.4 45.6 32.6 45.1C33.1 46.2 32.9 47.6 32 48.2ZM32 48.6C29.6 49.9 26.6 50.2 23.6 49.2C26.4 48.1 29.5 48 32 48.6ZM32 48.6C34.4 49.9 37.4 50.2 40.4 49.2C37.6 48.1 34.5 48 32 48.6Z';

export function Monogram({ size = 72, className, tone = 'wine', title }: MonogramProps) {
  const wedding = useOptionalWedding();
  const couple = wedding?.couple;
  const color = tone === 'ivory' ? 'var(--ivory)' : tone === 'gold' ? 'var(--gold)' : 'var(--wine)';
  const first = couple ? (couple.monogram[0] || couple.partnerOne.firstName.charAt(0) || 'A').toUpperCase() : null;
  const second = couple ? (couple.monogram[1] || couple.partnerTwo.firstName.charAt(0) || 'I').toUpperCase() : null;
  const useEngravedAI = first === 'A' && second === 'I';
  const label = title ?? (first && second ? `${first} & ${second}` : 'Wedding Portal');
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={className}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title ? label : undefined}
      focusable="false"
    >
      <circle cx="32" cy="32" r="30.5" fill="none" stroke={color} strokeWidth={size < 40 ? 1.3 : 0.95} />
      <circle cx="32" cy="32" r="27.7" fill="none" stroke={color} strokeWidth={size < 40 ? 0.6 : 0.45} />
      {first && second ? (
        useEngravedAI ? (
          <path d={INITIALS} fill={color} />
        ) : (
          <>
            <text x="21.5" y="40" textAnchor="middle" fill={color} fontFamily="var(--font-display)" fontSize="22" fontWeight="400">
              {first}
            </text>
            <text x="47.5" y="40" textAnchor="middle" fill={color} fontFamily="var(--font-display)" fontSize="22" fontWeight="400">
              {second}
            </text>
          </>
        )
      ) : null}
      {first && second && <path d={AMPERSAND} fill={color} />}
      {size >= 40 && <path d={ORNAMENT} fill={color} />}
    </svg>
  );
}
