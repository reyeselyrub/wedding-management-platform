import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Monogram } from '@/components/ornaments/Monogram';
import { ButtonLink } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Icon } from '@/components/ui/Icon';
import { useWedding } from '@/context/WeddingContext';
import { coupleNames } from '@/utils/format';
import styles from './SiteHeader.module.css';

export const NAV_ITEMS = [
  { href: '#story', label: 'Our Story' },
  { href: '#celebration', label: 'Celebration' },
  { href: '#schedule', label: 'Schedule' },
  { href: '#travel', label: 'Travel' },
  { href: '#registry', label: 'Registry' },
  { href: '#faq', label: 'FAQ' },
];

export function SiteHeader({ rsvpHref, onReplay }: { rsvpHref: string; onReplay?: () => void }) {
  const w = useWedding();
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 40);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const handleReopen = () => {
    setMenuOpen(false);
    onReplay?.();
  };

  return (
    <header className={styles.header} data-scrolled={scrolled || undefined}>
      <nav className={styles.nav} aria-label="Wedding sections">
        <a href="#top" className={styles.brand} aria-label={`${coupleNames(w.couple)} — back to top`}>
          <Monogram size={36} tone="wine" />
          <span className={styles.brandText}>{coupleNames(w.couple)}</span>
        </a>
        <ul className={styles.links} role="list">
          {NAV_ITEMS.map((item) => (
            <li key={item.href}>
              <a href={item.href}>{item.label}</a>
            </li>
          ))}
          {onReplay && (
            <li>
              <button type="button" className={styles.navAction} onClick={handleReopen}>
                Reopen Invitation
              </button>
            </li>
          )}
        </ul>
        <div className={styles.end}>
          <ButtonLink to={rsvpHref} size="sm" variant={scrolled ? 'primary' : 'secondary'} className={styles.rsvp}>
            RSVP
          </ButtonLink>
          <button type="button" className={styles.menuButton} onClick={() => setMenuOpen(true)} aria-haspopup="dialog" aria-expanded={menuOpen}>
            <Icon name="menu" size={22} />
            <span className="visually-hidden">Open menu</span>
          </button>
        </div>
      </nav>

      <Dialog open={menuOpen} onClose={() => setMenuOpen(false)} title={coupleNames(w.couple)} variant="drawer">
        <ul className={styles.drawerLinks} role="list">
          {NAV_ITEMS.map((item) => (
            <li key={item.href}>
              <a href={item.href} onClick={() => setMenuOpen(false)}>
                {item.label}
              </a>
            </li>
          ))}
          <li>
            <a href="#dress-code" onClick={() => setMenuOpen(false)}>
              Dress Code
            </a>
          </li>
          {onReplay && (
            <li>
              <button type="button" className={styles.drawerAction} onClick={handleReopen}>
                Reopen Invitation
              </button>
            </li>
          )}
          <li>
            <Link to={rsvpHref} className={styles.drawerRsvp} onClick={() => setMenuOpen(false)}>
              RSVP
            </Link>
          </li>
        </ul>
      </Dialog>
    </header>
  );
}
