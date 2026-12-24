import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { Flourish } from '@/components/ornaments/LineArt';
import { Reveal } from '@/components/ui/Reveal';
import { useWedding } from '@/context/WeddingContext';
import { coupleNames } from '@/utils/format';
import styles from './MusicPlayer.module.css';

type Status = 'idle' | 'loading' | 'playing' | 'paused' | 'unavailable';

/**
 * Vintage record player. Audio is created lazily on first press — nothing is
 * downloaded or played until the guest asks. Source is configured in
 * `wedding.music.src` and must be a recording the couple is licensed to use.
 */
export function MusicPlayer() {
  const w = useWedding();
  const { music } = w;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [status, setStatus] = useState<Status>(music.src ? 'idle' : 'unavailable');
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(0.7);
  const volumeId = useId();

  useEffect(
    () => () => {
      audioRef.current?.pause();
      audioRef.current = null;
    },
    [],
  );

  const ensureAudio = () => {
    if (audioRef.current || !music.src) return audioRef.current;
    const audio = new Audio();
    audio.preload = 'auto';
    audio.loop = true;
    audio.volume = volume;
    audio.addEventListener('playing', () => setStatus('playing'));
    audio.addEventListener('pause', () => setStatus((s) => (s === 'unavailable' ? s : 'paused')));
    audio.addEventListener('waiting', () => setStatus('loading'));
    audio.addEventListener('error', () => setStatus('unavailable'));
    audio.src = music.src;
    audioRef.current = audio;
    return audio;
  };

  const toggle = async () => {
    if (status === 'unavailable') return;
    const audio = ensureAudio();
    if (!audio) return;
    if (status === 'playing' || status === 'loading') {
      audio.pause();
      return;
    }
    setStatus('loading');
    try {
      await audio.play();
    } catch {
      // Autoplay policy or decode failure.
      setStatus(audio.error ? 'unavailable' : 'paused');
    }
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (audioRef.current) audioRef.current.muted = next;
  };

  const changeVolume = (v: number) => {
    setVolume(v);
    if (audioRef.current) audioRef.current.volume = v;
    if (v > 0 && muted) toggleMute();
  };

  const playing = status === 'playing';
  const statusText =
    status === 'unavailable'
      ? 'Our song isn’t available right now.'
      : status === 'loading'
        ? 'Placing the needle…'
        : playing
          ? `Now playing: ${music.title}`
          : status === 'paused'
            ? 'Paused'
            : 'Press play to listen';

  return (
    <section className={styles.section} aria-labelledby="music-title">
      <div className={styles.layout}>
        <Reveal variant="rise" className={styles.player}>
          <div className={styles.deck} data-status={status}>
            {/* Record sleeve tucked behind the turntable; slides out a little while the record plays. */}
            <div className={styles.sleeve} aria-hidden="true">
              <span className={styles.sleeveSide}>Side A</span>
              <span className={styles.sleeveNames}>{coupleNames(w.couple)}</span>
              <span className={styles.sleeveYear}>{new Date(w.ceremony.start).getFullYear()}</span>
            </div>
            <div className={styles.mat}>
              <div className={styles.plinth} data-status={status}>
                <button type="button" className={styles.record} onClick={toggle} disabled={status === 'unavailable'} aria-label={playing ? `Pause ${music.title}` : `Play ${music.title}`}>
                  <span className={styles.vinyl} aria-hidden="true">
                    <span className={styles.label}>
                      <span className={styles.labelTitle}>{music.label}</span>
                      <span className={styles.labelNames}>{coupleNames(w.couple, '+')}</span>
                    </span>
                  </span>
                </button>
                <span className={styles.tonearm} aria-hidden="true" />
              </div>
            </div>
          </div>
        </Reveal>

        <Reveal delay={120} className={styles.copy}>
          <Flourish className={styles.flourish} />
          <p className="eyebrow">Side A</p>
          <h2 id="music-title" className={styles.title}>
            Our Song
          </h2>
          <p className={styles.track}>
            <span className={styles.trackTitle}>{music.title}</span>
            <span className={styles.artist}>{music.artist}</span>
          </p>

          <div className={styles.controls} role="group" aria-label="Music controls">
            <button type="button" className={styles.play} onClick={toggle} disabled={status === 'unavailable'} aria-pressed={playing}>
              <Icon name={playing ? 'pause' : 'play'} size={20} />
              <span>{playing ? 'Pause' : 'Play'}</span>
            </button>
            <button type="button" className={styles.iconButton} onClick={toggleMute} disabled={status === 'unavailable'} aria-pressed={muted} aria-label={muted ? 'Unmute' : 'Mute'}>
              <Icon name={muted ? 'mute' : 'volume'} size={20} />
            </button>
            <label htmlFor={volumeId} className="visually-hidden">
              Volume
            </label>
            <input
              id={volumeId}
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => changeVolume(Number(e.target.value))}
              className={styles.volume}
              disabled={status === 'unavailable'}
              aria-valuetext={`${Math.round((muted ? 0 : volume) * 100)}%`}
            />
          </div>
          <p className={styles.status} role="status" aria-live="polite">
            {statusText}
          </p>
          <p className={styles.license}>Music never plays on its own — only when you press play.</p>
        </Reveal>
      </div>
    </section>
  );
}
