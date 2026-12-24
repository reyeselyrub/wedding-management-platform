import type { IconName } from '@/components/ui/Icon';

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  end?: boolean;
}

export const NAV_GROUPS: Array<{ label: string; items: NavItem[] }> = [
  { label: '', items: [{ to: '/dashboard', label: 'Overview', icon: 'home', end: true }] },
  {
    label: 'Guests',
    items: [
      { to: '/dashboard/guests', label: 'Guest list', icon: 'users', end: true },
      { to: '/dashboard/invitations', label: 'Invitations', icon: 'envelope' },
      { to: '/dashboard/rsvps', label: 'RSVP tracking', icon: 'check' },
      { to: '/dashboard/plus-ones', label: 'Plus-ones', icon: 'plus' },
      { to: '/dashboard/guests/import', label: 'Import guests', icon: 'upload' },
    ],
  },
  {
    label: 'Planning',
    items: [
      { to: '/dashboard/meals', label: 'Meals', icon: 'utensils' },
      { to: '/dashboard/seating', label: 'Seating', icon: 'table' },
      { to: '/dashboard/songs', label: 'Song requests', icon: 'music' },
      { to: '/dashboard/messages', label: 'Guest messages', icon: 'message' },
    ],
  },
  {
    label: 'Communicate & publish',
    items: [
      { to: '/dashboard/communications', label: 'Email reminders', icon: 'mail' },
      { to: '/dashboard/website', label: 'Website editor', icon: 'edit' },
    ],
  },
  {
    label: 'Admin',
    items: [
      { to: '/dashboard/exports', label: 'Export data', icon: 'export' },
      { to: '/dashboard/team', label: 'Team & roles', icon: 'shield' },
    ],
  },
];
