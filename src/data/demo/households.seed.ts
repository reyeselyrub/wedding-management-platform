import type { InvitationStatus } from '@/types';

/**
 * FICTIONAL demo guest list — every name, email and phone number is invented.
 * Emails use the reserved example.com domain; phone numbers use ranges reserved
 * for fiction (+1 555-01xx, +44 7700 900xxx).
 *
 * `day` values are offsets in days from the invitation send date (Nov 2, 2026).
 */
export interface SeedMember {
  first: string;
  last: string;
  child?: boolean;
  email?: string;
  phone?: string;
  attending?: boolean;
  meal?: 'chicken' | 'beef' | 'vegetarian' | 'vegan' | 'kids';
  dietary?: string;
  notes?: string;
}

export interface SeedHousehold {
  key: string;
  name: string;
  salutation: string;
  tags: string[];
  /** Readable demo URL alias, e.g. /invite/demo-sophia */
  alias?: string;
  members: SeedMember[];
  plusOne?: { allowed: true; name?: string; meal?: SeedMember['meal']; dietary?: string };
  invitation: { status: InvitationStatus; sentDay?: number; openedDay?: number; failedDay?: number };
  rsvp?: { day: number; updatedDay?: number; song?: [string, string]; message?: string };
  table?: string;
  /** Demo persona description shown in the demo switcher. */
  persona?: string;
}

export const SEND_DATE = '2026-11-02T10:00:00+01:00';

export const seedHouseholds: SeedHousehold[] = [
  {
    key: 'bennett', name: 'Bennett household', salutation: 'Sophia & Daniel', tags: ['friends'], alias: 'demo-sophia',
    persona: 'Couple · RSVP pending',
    members: [
      { first: 'Sophia', last: 'Bennett', email: 'sophia.bennett@example.com', phone: '+1 555 0142' },
      { first: 'Daniel', last: 'Bennett' },
    ],
    invitation: { status: 'opened', sentDay: 0, openedDay: 1 },
  },
  {
    key: 'whitfield', name: 'Whitfield', salutation: 'Eleanor', tags: ['work'], alias: 'demo-eleanor',
    persona: 'Single guest · no plus-one · pending',
    members: [{ first: 'Eleanor', last: 'Whitfield', email: 'eleanor.w@example.com' }],
    invitation: { status: 'sent', sentDay: 0 },
  },
  {
    key: 'hale', name: 'Hale', salutation: 'Marcus', tags: ['university'], alias: 'demo-marcus',
    persona: 'Single guest · plus-one allowed · pending',
    members: [{ first: 'Marcus', last: 'Hale', email: 'marcus.hale@example.com', phone: '+44 7700 900214' }],
    plusOne: { allowed: true },
    invitation: { status: 'opened', sentDay: 0, openedDay: 4 },
  },
  {
    key: 'okafor', name: 'Okafor family', salutation: 'Adaeze, Chidi, Nneka & Tobi', tags: ['family', 'kids'], alias: 'demo-okafor',
    persona: 'Family of four with children · pending',
    members: [
      { first: 'Adaeze', last: 'Okafor', email: 'adaeze.okafor@example.com', phone: '+44 7700 900388' },
      { first: 'Chidi', last: 'Okafor' },
      { first: 'Nneka', last: 'Okafor', child: true },
      { first: 'Tobi', last: 'Okafor', child: true },
    ],
    invitation: { status: 'opened', sentDay: 0, openedDay: 2 },
  },
  {
    key: 'moreau', name: 'Moreau', salutation: 'Julien & Camille', tags: ['wedding party'], alias: 'demo-moreau',
    persona: 'Couple · already RSVP’d (attending)',
    members: [
      { first: 'Julien', last: 'Moreau', email: 'julien.moreau@example.com', attending: true, meal: 'beef' },
      { first: 'Camille', last: 'Moreau', attending: true, meal: 'vegetarian', dietary: 'No mushrooms, please' },
    ],
    invitation: { status: 'rsvp_complete', sentDay: 0, openedDay: 0 },
    rsvp: { day: 1, updatedDay: 9, song: ['September', 'Earth, Wind & Fire'], message: 'We have been waiting for this invitation since that terrible karaoke night in Lisbon. Of course we will be there!' },
    table: 'olive',
  },
  {
    key: 'lindqvist', name: 'Lindqvist', salutation: 'Harriet', tags: ['work'], alias: 'demo-harriet',
    persona: 'Single guest · declined',
    members: [{ first: 'Harriet', last: 'Lindqvist', email: 'harriet.l@example.com', attending: false }],
    invitation: { status: 'declined', sentDay: 0, openedDay: 3 },
    rsvp: { day: 5, message: 'I am so sorry to miss it — my sister is due the same week. Sending all my love, and I expect photos.' },
  },
  {
    key: 'castellano', name: 'Castellano (parents)', salutation: 'Mamma & Papà', tags: ['family'],
    members: [
      { first: 'Lucia', last: 'Castellano', email: 'lucia.castellano@example.com', attending: true, meal: 'chicken' },
      { first: 'Mateo', last: 'Castellano', attending: true, meal: 'beef' },
    ],
    invitation: { status: 'rsvp_complete', sentDay: 0, openedDay: 0 },
    rsvp: { day: 0, message: 'We are so proud of you both. Ti vogliamo bene.' },
    table: 'cypress',
  },
  {
    key: 'hartley', name: 'Hartley (parents)', salutation: 'Mum & Dad', tags: ['family'],
    members: [
      { first: 'Margaret', last: 'Hartley', email: 'margaret.hartley@example.com', attending: true, meal: 'chicken', dietary: 'Lactose intolerant' },
      { first: 'Richard', last: 'Hartley', attending: true, meal: 'beef' },
    ],
    invitation: { status: 'rsvp_complete', sentDay: 0, openedDay: 0 },
    rsvp: { day: 1, song: ['Moon River', 'Andy Williams'] },
    table: 'cypress',
  },
  {
    key: 'nakamura', name: 'Nakamura', salutation: 'Kenji', tags: ['wedding party', 'university'],
    members: [{ first: 'Kenji', last: 'Nakamura', email: 'kenji.n@example.com', attending: true, meal: 'beef' }],
    plusOne: { allowed: true, name: 'Aiko Tanaka', meal: 'vegetarian', dietary: 'Pescatarian — no meat' },
    invitation: { status: 'rsvp_complete', sentDay: 0, openedDay: 1 },
    rsvp: { day: 2, song: ['September', 'Earth, Wind & Fire'], message: 'Aiko and I have already booked the flights. Grazie in advance for the wine.' },
    table: 'olive',
  },
  {
    key: 'rossi', name: 'Rossi', salutation: 'Giulia', tags: ['wedding party'],
    members: [{ first: 'Giulia', last: 'Rossi', email: 'giulia.rossi@example.com', phone: '+44 7700 900511', attending: true, meal: 'vegan', dietary: 'Vegan' }],
    invitation: { status: 'rsvp_complete', sentDay: 0, openedDay: 0 },
    rsvp: { day: 0, song: ['Dancing Queen', 'ABBA'], message: 'Twenty years of friendship and you still let me plan the hen do. Brave. I love you!' },
    table: 'cypress',
  },
  {
    key: 'patel', name: 'Patel', salutation: 'Arjun & Meera', tags: ['wedding party', 'university'],
    members: [
      { first: 'Arjun', last: 'Patel', email: 'arjun.patel@example.com', attending: true, meal: 'vegetarian' },
      { first: 'Meera', last: 'Patel', attending: true, meal: 'vegetarian', dietary: 'No eggs' },
    ],
    invitation: { status: 'rsvp_complete', sentDay: 0, openedDay: 1 },
    rsvp: { day: 3, song: ['Kesariya', 'Arijit Singh'] },
    table: 'olive',
  },
  {
    key: 'oconnell', name: 'O’Connell', salutation: 'Fiona', tags: ['wedding party'],
    members: [{ first: 'Fiona', last: 'O’Connell', email: 'fiona.oc@example.com', attending: true, meal: 'chicken' }],
    plusOne: { allowed: true },
    invitation: { status: 'rsvp_complete', sentDay: 0, openedDay: 2 },
    rsvp: { day: 6, song: ['Dancing in the Moonlight', 'Toploader'], message: 'Coming solo and ready to dance with every single one of your relatives.' },
    table: 'olive',
  },
  {
    key: 'duarte', name: 'Duarte', salutation: 'Rafael & Inês', tags: ['wedding party', 'university'],
    members: [
      { first: 'Rafael', last: 'Duarte', email: 'rafael.duarte@example.com', attending: true, meal: 'beef' },
      { first: 'Inês', last: 'Duarte', attending: true, meal: 'chicken', dietary: 'Gluten-free' },
    ],
    invitation: { status: 'rsvp_complete', sentDay: 0, openedDay: 0 },
    rsvp: { day: 2, song: ['La Vie en rose', 'Édith Piaf'] },
    table: 'cypress',
  },
  {
    key: 'sorensen', name: 'Sørensen family', salutation: 'Freja, Mikkel & Astrid', tags: ['family', 'kids', 'wedding party'],
    members: [
      { first: 'Freja', last: 'Sørensen', email: 'freja.sorensen@example.com', attending: true, meal: 'chicken' },
      { first: 'Mikkel', last: 'Sørensen', attending: true, meal: 'beef', dietary: 'Coeliac — strictly gluten-free' },
      { first: 'Astrid', last: 'Sørensen', child: true, attending: true, meal: 'kids', dietary: 'Nut allergy' },
    ],
    invitation: { status: 'rsvp_complete', sentDay: 0, openedDay: 2 },
    rsvp: { day: 4, song: ['Dancing Queen', 'ABBA'], message: 'Astrid has been practising her flower-girl walk in the hallway every evening.' },
    table: 'lemon',
  },
  {
    key: 'brennan', name: 'Brennan', salutation: 'Thomas', tags: ['work'],
    members: [{ first: 'Thomas', last: 'Brennan', email: 'thomas.brennan@example.com', attending: false }],
    invitation: { status: 'declined', sentDay: 0, openedDay: 6 },
    rsvp: { day: 8 },
  },
  {
    key: 'achebe', name: 'Achebe', salutation: 'Ngozi', tags: ['friends'],
    members: [{ first: 'Ngozi', last: 'Achebe', email: 'ngozi.achebe@example.invalid', notes: 'Email bounced — confirm address with Isabelle.' }],
    invitation: { status: 'delivery_failed', sentDay: 0, failedDay: 0 },
  },
  {
    key: 'laurent', name: 'Laurent', salutation: 'Céline & Hugo', tags: ['friends'],
    members: [
      { first: 'Céline', last: 'Laurent', email: 'celine.laurent@example.com' },
      { first: 'Hugo', last: 'Laurent' },
    ],
    invitation: { status: 'not_sent' },
  },
  {
    key: 'whitaker', name: 'Whitaker', salutation: 'Grandma Dot', tags: ['family'],
    members: [{ first: 'Dorothy', last: 'Whitaker', phone: '+44 7700 900602', attending: true, meal: 'chicken', dietary: 'Low sodium', notes: 'Uses a wheelchair — reserve accessible parking and an aisle seat.' }],
    invitation: { status: 'rsvp_complete', sentDay: 0, openedDay: 3 },
    rsvp: { day: 7, message: 'I would not miss it for the world, my darlings. Save me a dance (a slow one).' },
    table: 'cypress',
  },
  {
    key: 'kowalski', name: 'Kowalski', salutation: 'Piotr & Anna', tags: ['work'],
    persona: undefined,
    members: [
      { first: 'Piotr', last: 'Kowalski', email: 'piotr.k@example.com', attending: true, meal: 'beef' },
      { first: 'Anna', last: 'Kowalski', attending: false },
    ],
    invitation: { status: 'rsvp_complete', sentDay: 0, openedDay: 5 },
    rsvp: { day: 10, message: 'Anna has a conference that week, so it will just be me — but she sends her love.' },
    table: 'lemon',
  },
  {
    key: 'ferreira', name: 'Ferreira', salutation: 'Beatriz', tags: ['friends'],
    members: [{ first: 'Beatriz', last: 'Ferreira', email: 'beatriz.f@example.com', attending: true, meal: 'vegetarian' }],
    plusOne: { allowed: true, name: 'Lucas Almeida', meal: 'chicken' },
    invitation: { status: 'rsvp_complete', sentDay: 0, openedDay: 8 },
    rsvp: { day: 12, song: ['Shut Up and Dance', 'Walk the Moon'] },
  },
  {
    key: 'hughes', name: 'Hughes', salutation: 'Oliver & Grace', tags: ['friends'],
    members: [
      { first: 'Oliver', last: 'Hughes', email: 'oliver.hughes@example.com' },
      { first: 'Grace', last: 'Hughes' },
    ],
    invitation: { status: 'opened', sentDay: 0, openedDay: 1 },
  },
  {
    key: 'vance', name: 'Vance', salutation: 'Eliza', tags: ['university'],
    members: [{ first: 'Eliza', last: 'Vance', email: 'eliza.vance@example.com', attending: true, meal: 'chicken', dietary: 'Shellfish allergy' }],
    invitation: { status: 'rsvp_complete', sentDay: 0, openedDay: 2 },
    rsvp: { day: 14, song: ['September', 'Earth, Wind & Fire'] },
    table: 'lemon',
  },
  {
    key: 'zhang', name: 'Zhang', salutation: 'Wei & Lin', tags: ['work'],
    members: [
      { first: 'Wei', last: 'Zhang', email: 'wei.zhang@example.com', attending: false },
      { first: 'Lin', last: 'Zhang', attending: false },
    ],
    invitation: { status: 'declined', sentDay: 0, openedDay: 4 },
    rsvp: { day: 11, message: 'We are heartbroken to miss your day. Congratulations from both of us — we will toast you from afar.' },
  },
];

export const seedTables = [
  { key: 'cypress', name: 'Cypress', capacity: 10, shape: 'long' as const, notes: 'Family & wedding party' },
  { key: 'olive', name: 'Olive', capacity: 8, shape: 'round' as const },
  { key: 'lemon', name: 'Lemon', capacity: 4, shape: 'round' as const, notes: 'Near the terrace doors' },
  { key: 'fig', name: 'Fig', capacity: 8, shape: 'round' as const },
  { key: 'rosemary', name: 'Rosemary', capacity: 8, shape: 'round' as const },
];

/** Tokens that demonstrate error states. */
export const demoErrorTokens = {
  expired: 'demo-expired',
  revoked: 'demo-revoked',
} as const;
