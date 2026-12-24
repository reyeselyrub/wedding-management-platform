import { useCallback, useEffect, useRef, useState } from 'react';
import { ApprovedArt } from '@/components/ornaments/ApprovedArt';
import { Flourish } from '@/components/ornaments/LineArt';
import { WaxSealImage } from '@/components/ornaments/WaxSealImage';
import { Button } from '@/components/ui/Button';
import { envelopeVideo } from '@/config/media';
import { useMotion } from '@/context/MotionContext';
import { useWedding } from '@/context/WeddingContext';
import { coupleNames } from '@/utils/format';
import styles from './EnvelopeIntro.module.css';

type Stage = 'closed' | 'playing' | 'opened';

interface EnvelopeIntroProps {
  /**
   * e.g. "Sophia & Daniel Bennett"; null while the invitation is resolving.
   * No longer written on the envelope face (the couple asked for a clean
   * envelope); the personal greeting appears in the letter instead.
   */
  guestName?: string | null;
  ready: boolean;
  onOpened: () => void;
  /** Optional callback fired when the guest signals intent to open (hover/focus/tap). */
  onIntent?: () => void;
}

const STALL_TIMEOUT_MS = 3500;

/**
 * Where the seal sits in the envelope video, frame by frame, measured from the
 * source animation: [source seconds, centre x, centre y, width, height] in the
 * 1000 × 900 video frame. The couple's own seal (PNG) is laid over the seal
 * that was filmed and follows it as the flap lifts and folds back, so guests
 * only ever see their real seal.
 */
const SEAL_TRACK: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [0, 500, 541, 201, 245],
  [0.958, 500, 532, 203, 248],
  [1.0, 500, 528, 204, 247],
  [1.042, 500, 522, 206, 244],
  [1.083, 500, 513, 207, 239],
  [1.125, 500, 501, 209, 231],
  [1.167, 500, 488, 209, 225],
  [1.208, 500, 475, 211, 218],
  [1.25, 500, 461, 211, 209],
  [1.292, 499, 446, 212, 199],
  [1.333, 499, 427, 213, 188],
  [1.375, 499, 404, 213, 175],
  [1.417, 499, 379, 213, 158],
  [1.458, 500, 356, 214, 146],
  [1.5, 500, 320, 218, 120],
  [1.542, 500, 296, 218, 100],
  [1.583, 500, 274, 216, 80],
  [1.625, 500, 244, 216, 60],
  [1.667, 500, 208, 214, 40],
  [1.708, 500, 180, 210, 12],
];
/** Seal box at rest, as a share of the video frame (see .seal in the CSS). */
const SEAL_W = 0.208;
const SEAL_ASPECT = 1312 / 1588;
const TIME_SCALE = envelopeVideo.durationSeconds / envelopeVideo.sourceDurationSeconds;

type SealPose = readonly [number, number, number, number, number];
const SEAL_REST: SealPose = SEAL_TRACK[0]!;
const SEAL_GONE: SealPose = SEAL_TRACK[SEAL_TRACK.length - 1]!;

function poseSeal(el: HTMLElement, videoSeconds: number) {
  const t = videoSeconds / TIME_SCALE;
  if (t >= SEAL_GONE[0]) {
    el.style.opacity = '0';
    return;
  }
  let i = 0;
  while (i < SEAL_TRACK.length - 2 && SEAL_TRACK[i + 1]![0] <= t) i++;
  const a = SEAL_TRACK[i]!;
  const b = SEAL_TRACK[i + 1]!;
  const k = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0])));
  const lerp = (n: 1 | 2 | 3 | 4) => a[n] + (b[n] - a[n]) * k;
  // Translate in % of the seal's own box, so no measuring is needed.
  const dx = ((lerp(1) - SEAL_REST[1]) / 1000 / SEAL_W) * 100;
  const dy = ((lerp(2) - SEAL_REST[2]) / 1000 / (SEAL_W / SEAL_ASPECT)) * 100;
  const sx = lerp(3) / SEAL_REST[3];
  const sy = lerp(4) / SEAL_REST[4];
  el.style.transform = `translate(${dx.toFixed(2)}%, ${dy.toFixed(2)}%) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
  // Fade out over the last few frames, as the seal turns edge-on.
  el.style.opacity = String(Math.min(1, Math.max(0, (SEAL_GONE[0] - t) / 0.12)));
}

/**
 * Cinematic envelope opening.
 *
 *  closed  → poster frame of the video (identical to frame 0) + guest name
 *  playing → muted video plays the real opening animation
 *  opened  → hands over to the letter
 *
 * Fallbacks: reduced motion, autoplay refusal, decode errors or a stalled
 * network all skip straight to the letter. No sound is ever played.
 */
export function EnvelopeIntro({ ready, onOpened, onIntent }: EnvelopeIntroProps) {
  const wedding = useWedding();
  const { reduced } = useMotion();
  const [stage, setStage] = useState<Stage>('closed');
  const [videoFailed, setVideoFailed] = useState(false);
  const [warm, setWarm] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const sealRef = useRef<HTMLDivElement>(null);
  const finished = useRef(false);
  const stallTimerRef = useRef<number | null>(null);

  const clearStallTimer = useCallback(() => {
    if (stallTimerRef.current !== null) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearStallTimer(), [clearStallTimer]);

  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    clearStallTimer();
    setStage('opened');
    onOpened();
  }, [clearStallTimer, onOpened]);

  // Warm the opening video only when the guest expresses intent (hover, focus, or touch),
  // preventing the 1 MB MP4 from competing with initial mobile LCP / poster decoding.
  const warmUp = useCallback(() => {
    if (!reduced) setWarm(true);
    onIntent?.();
  }, [reduced, onIntent]);

  // While the video plays, keep the couple's seal on the filmed seal.
  useEffect(() => {
    if (stage !== 'playing') return;
    const video = videoRef.current;
    const seal = sealRef.current;
    if (!video || !seal) return;
    let raf = 0;
    let vfc = 0;
    let alive = true;
    const hasVfc = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
    const onFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
      if (!alive) return;
      poseSeal(seal, meta.mediaTime);
      vfc = video.requestVideoFrameCallback(onFrame);
    };
    const onRaf = () => {
      if (!alive) return;
      poseSeal(seal, video.currentTime);
      raf = requestAnimationFrame(onRaf);
    };
    if (hasVfc) vfc = video.requestVideoFrameCallback(onFrame);
    else raf = requestAnimationFrame(onRaf);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      if (hasVfc) video.cancelVideoFrameCallback(vfc);
    };
  }, [stage]);

  const open = async () => {
    if (!ready || stage !== 'closed') return;
    warmUp();
    const video = videoRef.current;
    if (reduced || videoFailed || !video) {
      finish();
      return;
    }
    setStage('playing');
    clearStallTimer();
    stallTimerRef.current = window.setTimeout(() => {
      if (video.paused || video.readyState < 3) finish();
    }, STALL_TIMEOUT_MS);
    try {
      video.muted = true;
      await video.play();
    } catch {
      clearStallTimer();
      finish();
    }
    video.addEventListener('ended', clearStallTimer, { once: true });
  };

  const names = coupleNames(wedding.couple);

  return (
    <div className={styles.stage} data-stage={stage} style={{ ['--backdrop' as string]: envelopeVideo.backdrop }}>
      <header className={styles.top}>
        <p className="eyebrow">A love letter from</p>
        <p className={styles.names}>{names}</p>
        <Flourish className={styles.flourish} draw />
      </header>

      {/* Desk-top stationery around the envelope (wide screens only; lazy, so
          phones, where the desk is hidden, never download it) */}
      <div className={styles.desk} aria-hidden="true">
        <ApprovedArt name="postalComposition" className={styles.deskPostal} />
        <ApprovedArt name="tulipStemCurved" className={styles.deskStem} />
        <ApprovedArt name="tulipBud" className={styles.deskBud} />
      </div>

      <div className={styles.frame}>
        <picture className={styles.poster}>
          <source type="image/webp" srcSet={envelopeVideo.posterStart.webp} />
          <img src={envelopeVideo.posterStart.jpg} alt="" width={1000} height={900} fetchPriority="high" decoding="sync" />
        </picture>
        {!reduced && !videoFailed && (
          <video
            ref={videoRef}
            className={styles.video}
            muted
            playsInline
            preload={warm ? 'auto' : 'none'}
            poster={envelopeVideo.posterStart.jpg}
            onEnded={finish}
            onError={() => {
              setVideoFailed(true);
              if (stage === 'playing') finish();
            }}
            aria-hidden="true"
            tabIndex={-1}
            disablePictureInPicture
            disableRemotePlayback
          >
            <source src={envelopeVideo.mp4} type="video/mp4" />
          </video>
        )}

        {/* The couple's own ivory wax seal, laid exactly over the filmed seal */}
        <div ref={sealRef} className={styles.seal} aria-hidden="true">
          <WaxSealImage width={200} sizes="(min-width: 46rem) 10rem, 21vw" className={styles.sealImage} priority />
        </div>

        {/* The whole envelope is a large pointer target; keyboard/SR users use the primary Open Invitation button below */}
        <button
          type="button"
          className={styles.hit}
          onClick={open}
          onPointerEnter={warmUp}
          onTouchStart={warmUp}
          disabled={!ready || stage !== 'closed'}
          aria-hidden="true"
          tabIndex={-1}
        />
      </div>

      <div className={styles.actions}>
        {stage === 'closed' ? (
          <>
            <Button size="lg" onClick={open} onPointerEnter={warmUp} onFocus={warmUp} onTouchStart={warmUp} disabled={!ready} loading={!ready} icon="envelope">
              {ready ? 'Open Invitation' : 'Preparing your invitation'}
            </Button>
            <p className={styles.hint}>{reduced ? 'Animations are reduced — the letter will appear directly.' : 'Tap the envelope to break the seal'}</p>
          </>
        ) : (
          stage === 'playing' && (
            <button type="button" className={styles.skip} onClick={finish}>
              Skip animation
            </button>
          )
        )}
      </div>
    </div>
  );
}
