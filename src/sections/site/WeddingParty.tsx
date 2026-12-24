import { ImagePlaceholder } from '@/components/media/ImagePlaceholder';
import { ResponsiveImage } from '@/components/media/ResponsiveImage';
import { Reveal } from '@/components/ui/Reveal';
import { isMediaKey } from '@/config/media';
import { useWedding } from '@/context/WeddingContext';
import type { WeddingPartyMember } from '@/types';
import { SectionHeading } from './SectionHeading';
import styles from './WeddingParty.module.css';

const GROUPS: Array<{ key: WeddingPartyMember['group']; title: string }> = [
  { key: 'honor', title: 'Maid of Honor & Best Man' },
  { key: 'bridesmaids', title: 'Bridesmaids' },
  { key: 'groomsmen', title: 'Groomsmen' },
  { key: 'parents', title: 'Our Parents' },
  { key: 'special', title: 'Special Roles' },
];

const initials = (name: string) =>
  name
    .split(/[\s&]+/)
    .filter(Boolean)
    .map((n) => n[0])
    .slice(0, 2)
    .join('');

/** The individual names on a shared card ("Lucia & Mateo Castellano" → Lucia Castellano, Mateo Castellano). */
const pairNames = (name: string): string[] => {
  const [first = '', rest = ''] = name.split(/\s*&\s*/);
  const surname = rest.trim().split(/\s+/).slice(1).join(' ');
  return [surname && !first.includes(' ') ? `${first} ${surname}` : first, rest].map((n) => n.trim());
};

/** Reusable portrait card: oval frame, name, role and optional one-liner. */
export function PartyMemberCard({ member, featured }: { member: WeddingPartyMember; featured?: boolean }) {
  const pair = (member.portraitKeys ?? []).filter(isMediaKey);
  const sizes = featured ? '(min-width: 40rem) 14rem, 36vw' : '(min-width: 40rem) 11rem, 28vw';
  return (
    <li className={styles.member} data-featured={featured || undefined} data-pair={pair.length === 2 || undefined}>
      {pair.length === 2 ? (
        <div className={styles.pair}>
          {pair.map((key, i) => (
            <div key={key} className={styles.frame}>
              <ResponsiveImage mediaKey={key} sizes="(min-width: 40rem) 8rem, 21vw" className={styles.portrait} alt={`Portrait of ${pairNames(member.name)[i] ?? member.name}`} />
            </div>
          ))}
        </div>
      ) : (
        <div className={styles.frame}>
          {isMediaKey(member.portraitKey) ? (
            <ResponsiveImage mediaKey={member.portraitKey} sizes={sizes} className={styles.portrait} alt={`Portrait of ${member.name}`} />
          ) : (
            <ImagePlaceholder label="Portrait" initials={initials(member.name)} className={styles.portrait} />
          )}
        </div>
      )}
      <p className={styles.role}>{member.role}</p>
      <h4 className={styles.name}>{member.name}</h4>
      {member.description && <p className={styles.desc}>{member.description}</p>}
    </li>
  );
}

export function WeddingParty() {
  const { weddingParty } = useWedding();
  return (
    <section id="party" className={styles.section} aria-labelledby="party-title">
      <div className="container">
        <SectionHeading id="party-title" eyebrow="The people beside us" title="Wedding Party" />
        {GROUPS.map((g) => {
          const members = weddingParty.filter((m) => m.group === g.key);
          if (!members.length) return null;
          return (
            <Reveal key={g.key} className={styles.group}>
              <h3 className={styles.groupTitle}>{g.title}</h3>
              <ul className={styles.members} role="list" data-group={g.key}>
                {members.map((m) => (
                  <PartyMemberCard key={m.id} member={m} featured={g.key === 'honor'} />
                ))}
              </ul>
            </Reveal>
          );
        })}
      </div>
    </section>
  );
}
