import type { GuestRsvpStatus, InvitationStatus } from '@/types';
import { Icon, type IconName } from './Icon';
import styles from './StatusBadge.module.css';

type Tone = 'success' | 'danger' | 'warning' | 'neutral' | 'info' | 'accent';

interface BadgeProps {
  label: string;
  tone?: Tone;
  icon?: IconName;
}

/** Status pill — always shows text + icon so meaning never relies on colour alone. */
export function Badge({ label, tone = 'neutral', icon }: BadgeProps) {
  return (
    <span className={styles.badge} data-tone={tone}>
      {icon && <Icon name={icon} size={13} strokeWidth={2} />}
      {label}
    </span>
  );
}

const RSVP: Record<GuestRsvpStatus, BadgeProps> = {
  attending: { label: 'Attending', tone: 'success', icon: 'check' },
  declined: { label: 'Declined', tone: 'danger', icon: 'close' },
  pending: { label: 'Pending', tone: 'warning', icon: 'clock' },
};

export const RsvpBadge = ({ status }: { status: GuestRsvpStatus }) => <Badge {...RSVP[status]} />;

export const INVITATION_STATUS_META: Record<InvitationStatus, BadgeProps> = {
  not_sent: { label: 'Not sent', tone: 'neutral', icon: 'minus' },
  sent: { label: 'Sent', tone: 'info', icon: 'send' },
  opened: { label: 'Opened', tone: 'accent', icon: 'eye' },
  rsvp_complete: { label: 'RSVP complete', tone: 'success', icon: 'check' },
  declined: { label: 'Declined', tone: 'danger', icon: 'close' },
  delivery_failed: { label: 'Delivery failed', tone: 'danger', icon: 'alert' },
  revoked: { label: 'Revoked', tone: 'danger', icon: 'close' },
  replaced: { label: 'Replaced', tone: 'neutral', icon: 'refresh' },
};

export const InvitationBadge = ({ status }: { status: InvitationStatus }) => <Badge {...INVITATION_STATUS_META[status]} />;
