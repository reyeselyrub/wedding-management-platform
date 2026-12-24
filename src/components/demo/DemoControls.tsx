import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Icon } from '@/components/ui/Icon';
import { useMotion } from '@/context/MotionContext';
import { useToast } from '@/context/ToastContext';
import { useWedding, useWeddingActions } from '@/context/WeddingContext';
import { useStore } from '@/hooks/useExternalStore';
import { clearDemoSession, demoPersonas, demoSettings, resetDemoDatabase } from '@/services/demo';
import { clock } from '@/utils/clock';
import { clearEnvelopeFlags } from '@/utils/envelope';
import styles from './DemoControls.module.css';

/**
 * Floating presenter panel — DEMO MODE ONLY (VITE_DEMO_MODE).
 * Switch guest personas, time-travel, toggle reduced motion, simulate a
 * failing network and reset the demo data. Never shipped to a real couple.
 */
export function DemoControls() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const [confirmReset, setConfirmReset] = useState(false);
  const toast = useToast();
  const w = useWedding();
  const { refresh } = useWeddingActions();
  const { reduced, override, setOverride } = useMotion();
  const settings = useStore(demoSettings.subscribe, demoSettings.get);
  const overridden = useStore(clock.subscribe, clock.isOverridden);

  const timeOptions = [
    { id: 'real', label: 'Real time', at: null },
    { id: 'week', label: 'Wedding week', at: new Date(w.ceremony.start).getTime() - 5 * 86_400_000 },
    { id: 'day', label: 'Wedding day (morning)', at: new Date(w.ceremony.start).getTime() - 6 * 3_600_000 },
    { id: 'after', label: 'After the wedding', at: new Date(w.reception.end).getTime() + 3 * 86_400_000 - 1 },
    { id: 'deadline', label: 'After RSVP deadline', at: new Date(w.rsvp.deadline).getTime() + 86_400_000 },
  ];

  const openPersona = (alias: string) => {
    clearEnvelopeFlags();
    navigate(`/invite/${alias}`);
    setOpen(false);
  };


  return (
    <div className={styles.root} data-open={open || undefined}>
      <button type="button" className={styles.toggle} onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="demo-panel">
        <Icon name="sparkle" size={16} />
        <span>Demo</span>
        {(overridden || settings.simulateNetworkFailure || settings.slowNetwork) && <span className={styles.dot} aria-label="Demo overrides active" />}
      </button>
      {open && (
        <div id="demo-panel" className={styles.panel} role="region" aria-label="Demo controls">
          <p className={styles.note}>Portfolio demo controls. Data is fictional and stored only in this browser.</p>

          <h2 className={styles.heading}>Open as a guest</h2>
          <ul className={styles.personas} role="list">
            {demoPersonas.map((p) => (
              <li key={p.alias}>
                <button type="button" onClick={() => openPersona(p.alias)}>
                  <strong>{p.label}</strong>
                  <span>{p.description}</span>
                </button>
              </li>
            ))}
            <li>
              <button type="button" onClick={() => openPersona('demo-expired')}>
                <strong>Expired link</strong>
                <span>Error state</span>
              </button>
            </li>
            <li>
              <button type="button" onClick={() => openPersona('not-a-real-token')}>
                <strong>Unknown link</strong>
                <span>Error state</span>
              </button>
            </li>
          </ul>

          <div className={styles.row}>
            <Link to="/dashboard" onClick={() => setOpen(false)} className={styles.link}>
              <Icon name="home" size={16} /> Couple dashboard
            </Link>
            <Link to="/demo" onClick={() => setOpen(false)} className={styles.link}>
              <Icon name="info" size={16} /> Demo guide
            </Link>
          </div>

          <h2 className={styles.heading}>Simulate</h2>
          <label className={styles.field}>
            <span>Date &amp; time</span>
            <select
              defaultValue={overridden ? 'custom' : 'real'}
              onChange={(e) => {
                const opt = timeOptions.find((o) => o.id === e.target.value);
                if (opt) clock.setOverride(opt.at);
              }}
            >
              {overridden && <option value="custom">Time travel active</option>}
              {timeOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.check}>
            <input type="checkbox" checked={reduced} onChange={(e) => setOverride(e.target.checked ? 'reduced' : override === 'reduced' ? null : 'full')} />
            <span>Reduced motion</span>
          </label>
          <label className={styles.check}>
            <input type="checkbox" checked={settings.slowNetwork} onChange={(e) => demoSettings.set({ slowNetwork: e.target.checked })} />
            <span>Slow network</span>
          </label>
          <label className={styles.check}>
            <input type="checkbox" checked={settings.simulateNetworkFailure} onChange={(e) => demoSettings.set({ simulateNetworkFailure: e.target.checked })} />
            <span>Network failure (requests fail)</span>
          </label>

          <button
            type="button"
            className={styles.reset}
            onClick={() => setConfirmReset(true)}
          >
            <Icon name="refresh" size={16} /> Reset demo data
          </button>
        </div>
      )}
      <ConfirmDialog
        open={confirmReset}
        title="Reset demo data?"
        confirmLabel="Reset data"
        onClose={() => setConfirmReset(false)}
        onConfirm={async () => {
          resetDemoDatabase();
          clearDemoSession();
          clearEnvelopeFlags();
          clock.setOverride(null);
          demoSettings.set({ simulateNetworkFailure: false, slowNetwork: false });
          await refresh();
          toast('Demo data and session have been reset.');
          window.location.reload();
        }}
      >
        RSVPs, website edits and seating changes made in this browser will be replaced with the original fictional guest list.
      </ConfirmDialog>
    </div>
  );
}
