import type { Permission, Role } from '@/types';

/**
 * Role → permission matrix.
 *
 * ⚠️  The frontend uses this ONLY to decide what to show. Every permission must be
 * enforced again by the server on each request (Phase 2). Hiding a button is a
 * UX courtesy, not a security control.
 */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: ['guests.manage', 'rsvps.manage', 'seating.manage', 'website.edit', 'communications.send', 'data.export', 'users.manage', 'settings.manage'],
  partner: ['guests.manage', 'rsvps.manage', 'seating.manage', 'website.edit', 'communications.send', 'data.export', 'users.manage'],
  planner: ['guests.manage', 'rsvps.manage', 'seating.manage', 'website.edit', 'communications.send', 'data.export'],
  coordinator: ['rsvps.manage', 'seating.manage', 'data.export'],
  viewer: [],
};

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  partner: 'Partner',
  planner: 'Wedding Planner',
  coordinator: 'Coordinator',
  viewer: 'Viewer',
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner: 'Full control, including team members and account settings.',
  partner: 'Everything except account-level settings.',
  planner: 'Runs the guest list, seating, website and communications.',
  coordinator: 'Day-of logistics: RSVPs, seating and exports.',
  viewer: 'Read-only access to the dashboard.',
};

export const PERMISSION_LABELS: Record<Permission, string> = {
  'guests.manage': 'Manage guests',
  'rsvps.manage': 'Manage RSVPs',
  'seating.manage': 'Manage seating',
  'website.edit': 'Edit website',
  'communications.send': 'Send communication',
  'data.export': 'Export data',
  'users.manage': 'Manage users',
  'settings.manage': 'Manage settings',
};

export const ALL_PERMISSIONS = Object.keys(PERMISSION_LABELS) as Permission[];

export const permissionsForRole = (role: Role): Permission[] => [...ROLE_PERMISSIONS[role]];
