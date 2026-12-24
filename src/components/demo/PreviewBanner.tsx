import { Link, useLocation } from 'react-router-dom';
import { useWeddingActions } from '@/context/WeddingContext';
import styles from './PreviewBanner.module.css';

/** Shown on the guest site while the website editor is previewing unsaved content. */
export function PreviewBanner() {
  const { previewing, setPreview } = useWeddingActions();
  const { pathname } = useLocation();
  if (!previewing || pathname.startsWith('/dashboard')) return null;
  return (
    <div className={styles.banner} role="status">
      <p>You’re previewing unsaved changes. Guests can’t see them yet.</p>
      <div className={styles.actions}>
        <Link to="/dashboard/website" className={styles.primary}>
          Back to editor
        </Link>
        <button type="button" className={styles.secondary} onClick={() => setPreview(null)}>
          Exit preview
        </button>
      </div>
    </div>
  );
}
