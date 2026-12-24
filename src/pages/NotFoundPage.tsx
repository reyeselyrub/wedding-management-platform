import { ButtonLink } from '@/components/ui/Button';
import { Monogram } from '@/components/ornaments/Monogram';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import styles from '@/sections/site/InvitationErrorView.module.css';

export default function NotFoundPage() {
  useDocumentTitle('Page not found');
  return (
    <main id="main" className={styles.page}>
      <div className={styles.card}>
        <Monogram size={64} />
        <h1 className={styles.title}>This page has wandered off</h1>
        <p className={styles.body}>The address may be mistyped, or the page may have moved.</p>
        <div className={styles.actions}>
          <ButtonLink to="/" variant="secondary">
            Go to the wedding website
          </ButtonLink>
        </div>
      </div>
    </main>
  );
}
