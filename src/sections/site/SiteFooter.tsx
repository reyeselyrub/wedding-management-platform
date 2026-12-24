import { Link } from 'react-router-dom';
import { Monogram } from '@/components/ornaments/Monogram';
import { appConfig } from '@/config/app.config';
import { isDemoRuntime } from '@/demo/runtime';
import { useWedding } from '@/context/WeddingContext';
import { coupleNames, formatStationeryDate } from '@/utils/format';
import styles from './SiteFooter.module.css';

export function SiteFooter({ onReplay }: { onReplay: () => void }) {
  const w = useWedding();
  return (
    <footer className={styles.footer}>
      <Monogram size={56} tone="gold" />
      <p className={styles.names}>{coupleNames(w.couple)}</p>
      <p className={styles.date}>{formatStationeryDate(w.ceremony.start, w.timeZone)}</p>
      <div className={styles.links}>
        <button type="button" onClick={onReplay} className={styles.replay}>
          Open the invitation again
        </button>
        <span aria-hidden="true">·</span>
        <a href="#top">Back to top</a>
      </div>
      <p className={styles.privacy}>
        This is a private invitation — please don’t share your personal link. “{w.music.title}”, {w.music.artist}.
      </p>
      <p className={styles.credit}>
        Designed &amp; built by {appConfig.studio.name}
        {isDemoRuntime && appConfig.demoMode && (
          <>
            {' '}
            · <Link to="/demo">Portfolio demo</Link>
          </>
        )}
      </p>
    </footer>
  );
}
