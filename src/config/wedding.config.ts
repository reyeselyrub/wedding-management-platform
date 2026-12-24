import type { Wedding } from '@/types';

/**
 * ─────────────────────────────────────────────────────────────────────────────
 *  WEDDING CONFIGURATION — the single source of truth.
 * ─────────────────────────────────────────────────────────────────────────────
 * Every name, date, venue, address, deadline and link on the site comes from
 * here (or from the couple's edits made through the dashboard Website Editor,
 * which are layered on top by `weddingService`).
 *
 * The countdown, Google Calendar link, ICS download, RSVP deadline checks and
 * the dashboard all read this same object — never repeat these values in a
 * component.
 *
 * Times are ISO-8601 with an explicit offset and are displayed in `timeZone`.
 * All people, venues, hotels, phone numbers and links below are FICTIONAL.
 */
const VENUE_ID = 'venue-villa-serafina';

const mapsQuery = encodeURIComponent('Villa Serafina, Via delle Ginestre 14, 53024 Montalcino SI, Italy');

export const weddingConfig: Wedding = {
  id: 'wedding-alexander-isabelle',

  couple: {
    partnerOne: { firstName: 'Alexander', lastName: 'Hartley' },
    partnerTwo: { firstName: 'Isabelle', lastName: 'Castellano' },
    monogram: ['A', 'I'],
  },

  timeZone: 'Europe/Rome',
  timeZoneLabel: 'Central European Summer Time (CEST)',
  location: { city: 'Montalcino', region: 'Tuscany', country: 'Italy' },

  hero: {
    kicker: 'Together with their families',
    statement:
      'A long table under the cypress trees, the people we love most, and one very good reason to stay until the candles burn down.',
  },

  letter: {
    opening: [
      'Some stories begin with perfect timing.',
      'Ours began with laughter, a little awkwardness, and the unexpected moment that changed everything.',
      'We would love for you to be part of what comes next.',
    ],
    hostLine: 'Together with their families, invite you to celebrate their marriage.',
  },

  story: [
    {
      id: 'story-met',
      title: 'How We Met',
      dateLabel: 'October 2019',
      stamp: 'Lisbon',
      imageKey: 'storyKiss',
      body: "We met through mutual friends and spent most of the night pretending we weren't paying attention to each other. Alexander eventually made Isabelle laugh hard enough to ruin any chance of acting mysterious.",
    },
    {
      id: 'story-first-date',
      title: 'First Date',
      dateLabel: 'November 2019',
      stamp: 'Porto',
      imageKey: 'storyWalk',
      body: 'A bookshop, a wrong turn, and a café that closed while we were still talking. We walked the long way back on purpose and both pretended it was an accident.',
    },
    {
      id: 'story-memory',
      title: 'A Favorite Memory',
      dateLabel: 'Summer 2022',
      stamp: 'Siena',
      imageKey: 'storyVilla',
      body: 'Our car broke down outside a village neither of us could pronounce. A farmer towed us with his tractor, his wife fed us dinner, and we decided that was the best holiday we had ever had.',
    },
    {
      id: 'story-proposal',
      title: 'The Proposal',
      dateLabel: 'April 2026',
      stamp: 'Montalcino',
      imageKey: 'gardenOval',
      body: 'Alexander had a speech. He forgot most of it. Isabelle said yes before he reached the part about the ring, which was still in the wrong pocket.',
    },
  ],

  venues: [
    {
      id: VENUE_ID,
      name: 'Villa Serafina',
      space: 'The Cypress Garden & Lemon House',
      street: 'Via delle Ginestre 14',
      city: 'Montalcino',
      region: 'Siena, Tuscany',
      postalCode: '53024',
      country: 'Italy',
      mapLinks: {
        google: `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`,
        apple: `https://maps.apple.com/?q=${mapsQuery}`,
      },
    },
  ],

  ceremony: {
    id: 'event-ceremony',
    kind: 'ceremony',
    title: 'The Ceremony',
    description:
      'An outdoor ceremony in the cypress garden, looking out over the vineyards. Chairs are set on the lawn; heels may want a little care on the gravel path.',
    venueId: VENUE_ID,
    arrivalTime: '2027-06-12T15:30:00+02:00',
    start: '2027-06-12T16:00:00+02:00',
    end: '2027-06-12T16:45:00+02:00',
    moments: [],
    notes: ['Seating is unassigned — please sit wherever you like.', 'Fans and parasols will be waiting by the aisle.'],
    photographyNote:
      "We're having an unplugged ceremony. Please keep phones and cameras away until we're married — our photographer has it covered, and we'd love to see your faces rather than your screens.",
  },

  reception: {
    id: 'event-reception',
    kind: 'reception',
    title: 'The Reception',
    description:
      'Aperitivo on the terrace, dinner at long tables in the Lemon House, then dancing until the stars are properly out.',
    venueId: VENUE_ID,
    start: '2027-06-12T16:45:00+02:00',
    end: '2027-06-12T23:00:00+02:00',
    moments: [
      { label: 'Cocktail hour', time: '2027-06-12T16:45:00+02:00' },
      { label: 'Dinner', time: '2027-06-12T18:00:00+02:00' },
      { label: 'Dancing', time: '2027-06-12T20:00:00+02:00' },
      { label: 'Last dance', time: '2027-06-12T23:00:00+02:00' },
    ],
    notes: ['The terrace gets cool after sunset — bring a wrap or light jacket.', 'Your table will be shown on the seating chart at the Lemon House door.'],
  },

  timeline: [
    { id: 'tl-arrival', time: '2027-06-12T15:30:00+02:00', title: 'Guest Arrival', description: 'Iced lemon water in the garden', icon: 'arrival' },
    { id: 'tl-ceremony', time: '2027-06-12T16:00:00+02:00', title: 'Ceremony', description: 'The Cypress Garden', icon: 'rings' },
    { id: 'tl-cocktail', time: '2027-06-12T16:45:00+02:00', title: 'Cocktail Hour', description: 'Aperitivo on the terrace', icon: 'glass' },
    { id: 'tl-dinner', time: '2027-06-12T18:00:00+02:00', title: 'Dinner', description: 'Long tables in the Lemon House', icon: 'dinner' },
    { id: 'tl-first-dance', time: '2027-06-12T19:30:00+02:00', title: 'First Dance', icon: 'dance' },
    { id: 'tl-dancing', time: '2027-06-12T20:00:00+02:00', title: 'Dancing', description: 'Live trio, then the DJ', icon: 'music' },
    { id: 'tl-send-off', time: '2027-06-12T22:30:00+02:00', title: 'Send-Off', description: 'Sparklers on the cypress avenue', icon: 'sparkler' },
  ],

  dressCode: {
    name: 'Garden Formal',
    summary: 'Dress as you would for a summer evening that matters — elegant, comfortable, and ready for a garden.',
    details: [
      'Floor-length or midi dresses, or a tailored jumpsuit.',
      'Suits in linen or light wool; a tie is welcome but not required.',
      'Block heels or flats are kind to gravel paths and lawns.',
    ],
    palette: [
      { name: 'Wine', hex: '#6F3138' },
      { name: 'Dusty Rose', hex: '#CFA9A5' },
      { name: 'Sage', hex: '#8D987B' },
      { name: 'Antique Gold', hex: '#B79A67' },
      { name: 'Parchment', hex: '#E9DFD1' },
    ],
    paletteNote:
      "These are the colours of our day. You're warmly welcome to wear them, but you absolutely do not need to — please wear whatever makes you feel wonderful. (We only ask that white and ivory are left for the bride.)",
    inspiration: [
      { id: 'insp-1', imageKey: 'dressSoftFlorals', title: 'Soft florals', description: 'Muted prints, chiffon, a little movement.' },
      { id: 'insp-2', imageKey: 'dressSummerTailoring', title: 'Summer tailoring', description: 'Linen suits in stone, olive or navy.' },
      { id: 'insp-3', imageKey: 'dressEveningLayers', title: 'Evening layers', description: 'A wrap or light jacket for after sunset.' },
    ],
  },

  accommodations: [
    {
      id: 'hotel-castello',
      name: 'Albergo Il Castelletto',
      description: 'A restored stone inn inside the old town walls, with a terrace over the valley. Our wedding block hotel.',
      address: 'Piazza del Popolo 3, Montalcino',
      distanceKm: 3.2,
      travelMinutes: 8,
      travelMode: 'car',
      blockName: 'Hartley–Castellano wedding block',
      blockRate: 'From €165 per night, breakfast included',
      bookingCode: 'AI-JUNE27',
      bookingDeadline: '2027-04-15',
      bookingUrl: 'https://example.com/demo/hotel-castelletto',
      phone: '+39 0577 000 101',
      featured: true,
    },
    {
      id: 'hotel-podere',
      name: 'Podere delle Rondini',
      description: 'A quiet farmhouse agriturismo among olive groves — rooms with kitchenettes, good for families.',
      address: 'Strada Provinciale 45, km 7, Montalcino',
      distanceKm: 1.4,
      travelMinutes: 18,
      travelMode: 'walk',
      blockRate: 'From €140 per night',
      bookingCode: 'SERAFINA',
      bookingDeadline: '2027-04-01',
      bookingUrl: 'https://example.com/demo/podere-rondini',
      phone: '+39 0577 000 202',
    },
    {
      id: 'hotel-siena',
      name: 'Palazzo Verdi, Siena',
      description: 'For guests who want a city base: a boutique hotel near the Piazza del Campo. Served by our shuttle.',
      address: 'Via dei Rossi 21, Siena',
      distanceKm: 41,
      travelMinutes: 50,
      travelMode: 'shuttle',
      bookingDeadline: '2027-05-01',
      bookingUrl: 'https://example.com/demo/palazzo-verdi',
    },
  ],

  transportation: {
    parking: 'Free parking in the olive grove beside the villa gates. Follow the hand-painted signs from the main road.',
    valet: 'Valet attendants will be at the main gate from 3:00 PM — simply leave your keys with them.',
    shuttles: [
      { id: 'sh-1', pickupLocation: 'Albergo Il Castelletto', pickupTime: '2027-06-12T15:00:00+02:00', returnTime: '2027-06-12T22:45:00+02:00' },
      { id: 'sh-2', pickupLocation: 'Palazzo Verdi, Siena', pickupTime: '2027-06-12T14:30:00+02:00', returnTime: '2027-06-12T23:15:00+02:00', note: 'Last return leaves at 11:15 PM' },
    ],
    rideshare: 'Rideshare coverage is patchy in the countryside. We recommend pre-booking a local taxi; our coordinator can share trusted numbers.',
    accessibility: 'A level path and accessible parking are available beside the Lemon House — let us know in your RSVP and we will reserve a space.',
  },

  registry: [
    { id: 'reg-store', kind: 'store', name: 'Our Home Registry', description: 'A small list of things for the home we are building — mostly for the kitchen.', url: 'https://example.com/demo/registry' },
    { id: 'reg-honeymoon', kind: 'honeymoon', name: 'Honeymoon Fund', description: 'Two weeks on the Amalfi coast, with too many lemons and no alarm clocks.', url: 'https://example.com/demo/honeymoon' },
    { id: 'reg-charity', kind: 'charity', name: 'Tuscan Countryside Trust', description: 'If you would rather give elsewhere, this fictional trust protects the hedgerows and old olive groves around Montalcino.', url: 'https://example.com/demo/charity' },
  ],
  registryNote:
    'Your presence truly is the gift. If you would like to mark the occasion, we have gathered a few ideas — please never feel any pressure.',

  weddingParty: [
    { id: 'wp-1', portraitKey: 'portraitGiulia', name: 'Giulia Rossi', role: 'Maid of Honor', group: 'honor', description: "Isabelle's oldest friend and keeper of every embarrassing story." },
    { id: 'wp-2', portraitKey: 'portraitRafael', name: 'Rafael Duarte', role: 'Best Man', group: 'honor', description: 'University roommate. Has promised a short speech. We will see.' },
    { id: 'wp-3', portraitKey: 'portraitFiona', name: 'Fiona O’Connell', role: 'Bridesmaid', group: 'bridesmaids' },
    { id: 'wp-4', portraitKey: 'portraitMeera', name: 'Meera Patel', role: 'Bridesmaid', group: 'bridesmaids' },
    { id: 'wp-5', portraitKey: 'portraitFreja', name: 'Freja Sørensen', role: 'Bridesmaid', group: 'bridesmaids' },
    { id: 'wp-6', portraitKey: 'portraitKenji', name: 'Kenji Nakamura', role: 'Groomsman', group: 'groomsmen' },
    { id: 'wp-7', portraitKey: 'portraitJulien', name: 'Julien Moreau', role: 'Groomsman', group: 'groomsmen' },
    { id: 'wp-8', portraitKey: 'portraitArjun', name: 'Arjun Patel', role: 'Groomsman', group: 'groomsmen' },
    { id: 'wp-9', portraitKeys: ['portraitLucia', 'portraitMateo'], name: 'Lucia & Mateo Castellano', role: 'Parents of the Bride', group: 'parents' },
    { id: 'wp-10', portraitKeys: ['portraitMargaret', 'portraitRichard'], name: 'Margaret & Richard Hartley', role: 'Parents of the Groom', group: 'parents' },
    { id: 'wp-11', portraitKey: 'portraitClara', name: 'Clara Whitmore', role: 'Officiant', group: 'special', description: "Isabelle's aunt, who introduced half the guest list to each other." },
    { id: 'wp-12', portraitKey: 'portraitAstrid', name: 'Astrid Sørensen', role: 'Flower Girl', group: 'special' },
    { id: 'wp-13', portraitKey: 'portraitTobi', name: 'Tobi Okafor', role: 'Ring Bearer', group: 'special' },
  ],

  faq: [
    { id: 'faq-plus-one', question: 'Can I bring a plus-one?', answer: 'Your invitation shows exactly how many seats we have reserved for you. If a plus-one is included, you can add their name when you RSVP.' },
    { id: 'faq-children', question: 'Are children invited?', answer: 'We love your little ones! Children named on your invitation are very welcome, and there is a children’s menu.' },
    { id: 'faq-wear', question: 'What should I wear?', answer: 'Garden Formal — see the dress code above. Comfortable shoes for grass and gravel are a good idea.' },
    { id: 'faq-photos', question: 'Can I take photos?', answer: 'Please keep the ceremony unplugged. After that, snap away — we would love to see your photos.' },
    { id: 'faq-parking', question: 'Where should I park?', answer: 'Free parking is available in the olive grove beside the villa, and valet attendants will be at the gate.' },
    { id: 'faq-rsvp', question: 'When should I RSVP?', answer: 'Please reply using your personal invitation link before the RSVP deadline shown on this page.' },
    { id: 'faq-transport', question: 'Will transportation be provided?', answer: 'Yes — shuttles run from our two partner hotels. Times are listed in the Travel section.' },
    { id: 'faq-outdoors', question: 'Is the wedding indoors or outdoors?', answer: 'The ceremony and aperitivo are outdoors; dinner and dancing are in the Lemon House, which opens onto the terrace. If it rains, everything moves under cover.' },
    { id: 'faq-contact', question: 'Who should I contact if I have questions?', answer: 'Our coordinator is happy to help — details are at the bottom of this page.' },
  ],

  contact: {
    name: 'Chiara Bellandi',
    role: 'Wedding coordinator',
    email: 'hello@example.com',
    phone: '+39 0577 000 303',
    availability: 'Weekdays, 9 AM – 6 PM (Italy)',
  },

  music: {
    title: 'A Waltz for the Garden',
    artist: 'Demo recording',
    label: 'Our Song',
    src: '/media/music/demo-music-box-waltz.mp3',
    licenseNote:
      'Original music-box waltz generated for this demo (scripts/generate-demo-music.py). Replace with a track the couple holds a licence for.',
  },

  meals: [
    { id: 'meal-chicken', label: 'Herb-roasted chicken', description: 'Lemon, thyme, crushed new potatoes', category: 'chicken' },
    { id: 'meal-beef', label: 'Braised beef', description: 'Slow-cooked in Brunello, polenta, gremolata', category: 'beef' },
    { id: 'meal-vegetarian', label: 'Wild mushroom risotto', description: 'Porcini, aged pecorino, sage butter', category: 'vegetarian' },
    { id: 'meal-vegan', label: 'Roasted vegetable tian', description: 'Summer vegetables, white beans, basil oil', category: 'vegan' },
    { id: 'meal-kids', label: "Children's menu", description: 'Fresh pasta with tomato, gelato to follow', category: 'kids', childrenOnly: true },
  ],

  rsvp: {
    deadline: '2027-04-30T23:59:00+02:00',
    editableUntil: '2027-04-30T23:59:00+02:00',
    limits: { dietary: 200, song: 80, artist: 80, message: 600, plusOneName: 80 },
  },
};
