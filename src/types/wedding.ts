import type { ID, ISODate, ISODateTime, Url } from './common';

export interface Person {
  firstName: string;
  lastName: string;
}

export interface Couple {
  partnerOne: Person;
  partnerTwo: Person;
  /** Two initials shown in the wax seal & monogram, e.g. "A·I". */
  monogram: [string, string];
}

export interface MapLinks {
  google: Url;
  apple: Url;
}

export interface Venue {
  id: ID;
  name: string;
  /** Optional sub-location inside the venue (garden, terrace, chapel…). */
  space?: string;
  street: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  mapLinks: MapLinks;
}

export interface ScheduleMoment {
  label: string;
  time: ISODateTime;
}

export type WeddingEventKind = 'ceremony' | 'reception';

export interface WeddingEvent {
  id: ID;
  kind: WeddingEventKind;
  title: string;
  description: string;
  venueId: ID;
  /** When guests should arrive (ceremony) — optional. */
  arrivalTime?: ISODateTime;
  start: ISODateTime;
  end: ISODateTime;
  /** Reception only: cocktail hour, dinner, dancing… */
  moments: ScheduleMoment[];
  notes: string[];
  /** Unplugged ceremony / photography rule. */
  photographyNote?: string;
}

export type TimelineIcon = 'arrival' | 'rings' | 'glass' | 'dinner' | 'dance' | 'music' | 'cake' | 'sparkler';

export interface WeddingTimelineItem {
  id: ID;
  time: ISODateTime;
  title: string;
  description?: string;
  icon: TimelineIcon;
}

export interface ColorSwatch {
  name: string;
  hex: string;
}

export interface OutfitInspiration {
  id: ID;
  title: string;
  description: string;
  /** Key into the media manifest, or undefined to render a labelled placeholder. */
  imageKey?: string;
}

export interface DressCode {
  name: string;
  summary: string;
  details: string[];
  palette: ColorSwatch[];
  paletteNote: string;
  inspiration: OutfitInspiration[];
}

export interface Accommodation {
  id: ID;
  name: string;
  description: string;
  address: string;
  distanceKm: number;
  travelMinutes: number;
  travelMode: 'car' | 'walk' | 'shuttle';
  blockName?: string;
  blockRate?: string;
  bookingCode?: string;
  bookingDeadline: ISODate;
  bookingUrl: Url;
  phone?: string;
  featured?: boolean;
}

export interface ShuttleRun {
  id: ID;
  pickupLocation: string;
  pickupTime: ISODateTime;
  returnTime: ISODateTime;
  note?: string;
}

export interface Transportation {
  parking: string;
  valet?: string;
  shuttles: ShuttleRun[];
  rideshare: string;
  accessibility?: string;
}

export type RegistryKind = 'store' | 'honeymoon' | 'charity';

export interface Registry {
  id: ID;
  kind: RegistryKind;
  name: string;
  description: string;
  url: Url;
}

export type WeddingPartyRole =
  | 'Maid of Honor'
  | 'Best Man'
  | 'Bridesmaid'
  | 'Groomsman'
  | 'Parent of the Bride'
  | 'Parent of the Groom'
  | 'Parents of the Bride'
  | 'Parents of the Groom'
  | 'Officiant'
  | 'Flower Girl'
  | 'Ring Bearer';

export interface WeddingPartyMember {
  id: ID;
  name: string;
  role: WeddingPartyRole;
  group: 'honor' | 'bridesmaids' | 'groomsmen' | 'parents' | 'special';
  description?: string;
  portraitKey?: string;
  /** For a card naming two people (e.g. a pair of parents): one portrait each, in name order. */
  portraitKeys?: string[];
}

export interface FaqItem {
  id: ID;
  question: string;
  answer: string;
}

export interface ContactPerson {
  name: string;
  role: string;
  email: string;
  phone?: string;
  availability?: string;
}

export interface MusicConfig {
  title: string;
  artist: string;
  /** Album-style sleeve label. */
  label: string;
  /** Root-relative URL of an audio file the couple holds a licence for. `null` → "music unavailable" state. */
  src: Url | null;
  /** Where the licence/permission for this recording comes from (shown in credits). */
  licenseNote: string;
}

export type MealCategory = 'chicken' | 'beef' | 'fish' | 'vegetarian' | 'vegan' | 'kids' | 'other';

export interface MealOption {
  id: ID;
  label: string;
  description: string;
  category: MealCategory;
  /** Only offered for guests whose ageGroup is `child`. */
  childrenOnly?: boolean;
  /**
   * `false` = deactivated from the dashboard: hidden from the RSVP form for new
   * choices, but guests who already chose it keep their selection and it still
   * counts in the meal statistics. Missing (older data) means active.
   */
  active?: boolean;
  /** Optimistic concurrency version incremented on every menu edit. */
  version?: number;
  /** Server timestamp when deactivated/hidden from new RSVPs. */
  archivedAt?: ISODateTime | null;
}

export interface RsvpPolicy {
  /** Last moment a new response is accepted. */
  deadline: ISODateTime;
  /** Last moment an existing response may be edited (often = deadline). */
  editableUntil: ISODateTime;
  limits: {
    dietary: number;
    song: number;
    artist: number;
    message: number;
    plusOneName: number;
  };
}

export interface StoryChapter {
  id: ID;
  title: string;
  dateLabel: string;
  body: string;
  imageKey?: string;
  stamp: string;
}

export interface InvitationLetterCopy {
  opening: string[];
  hostLine: string;
}

export interface HeroCopy {
  kicker: string;
  statement: string;
}

export interface WeddingSettings {
  isPublic: boolean;
  guestCapacity: number | null;
  replyToEmail: string | null;
  replyToVerifiedAt?: string | null;
  retentionDaysAfterWedding: number;
  version: number;
  updatedAt?: string;
}

/**
 * The single source of truth for wedding content.
 * Countdown, calendar files, RSVP deadline, venues, copy… all read from this object.
 */
export interface Wedding {
  id: ID;
  slug?: string;
  couple: Couple;
  /** IANA zone used to display every time, e.g. `Europe/Rome`. */
  timeZone: string;
  timeZoneLabel: string;
  location: { city: string; region: string; country: string };
  hero: HeroCopy;
  letter: InvitationLetterCopy;
  story: StoryChapter[];
  venues: Venue[];
  ceremony: WeddingEvent;
  reception: WeddingEvent;
  timeline: WeddingTimelineItem[];
  dressCode: DressCode;
  accommodations: Accommodation[];
  transportation: Transportation;
  registry: Registry[];
  registryNote: string;
  weddingParty: WeddingPartyMember[];
  faq: FaqItem[];
  contact: ContactPerson;
  music: MusicConfig;
  meals: MealOption[];
  rsvp: RsvpPolicy;
  /** Authenticated management settings (never exposed on public guest routes). */
  settings?: WeddingSettings;
}

/** Sections of the wedding that the couple may edit from the website editor. */
export type EditableWeddingContent = Omit<Wedding, 'id' | 'slug'>;
