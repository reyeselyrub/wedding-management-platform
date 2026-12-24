import type { SVGProps } from 'react';

/**
 * Small line-icon set (24×24, 1.5px stroke) drawn for this project.
 * Decorative by default; pass `label` to expose it to assistive tech.
 */
const paths = {
  arrival: 'M4 21V9l8-6 8 6v12M9 21v-6h6v6',
  rings: 'M11.05 19.61A5.4 5.4 0 1 1 12.8 18.2M12.95 9.99A5.4 5.4 0 1 1 11.2 11.4M6.9 7.1L7.6 6H9.6L10.3 7.1L8.6 8.8Z',
  glass: 'M7 3h10l-1 7a4 4 0 0 1-8 0L7 3ZM12 14v6M8.5 21h7M7.5 7h9',
  dinner: 'M5 3v8a2 2 0 0 0 2 2v8M9 3v8a2 2 0 0 1-2 2M7 3v5M17 21V3c-2 1.5-3 4-3 7v3h3',
  dance: 'M8.9 2.6a1.5 1.5 0 1 1-.01 0ZM14.4 3.9a1.35 1.35 0 1 1-.01 0ZM8.8 6.4C8.4 9 8.3 11.4 8.6 13.6M8.6 13.6L6.6 21M8.6 13.6L10.6 20.8M8.7 8.6C10.4 9.8 12.2 10.4 13.8 10M14.3 6.8C14.2 8.6 13.9 10.4 13.4 12.2M13.4 12.2C15.4 14.4 17.6 17.2 19.6 20.2C16.8 21.4 13.8 21.2 11.6 20.4C12.4 17.6 12.8 14.8 13.4 12.2M14.6 15.2C15.3 17 15.7 18.8 15.6 20.8',
  music: 'M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  cake: 'M4 21h16M5 21v-7h14v7M7 14v-3h10v3M12 11V8M12 5.5c.8 0 1.2-.6 1.2-1.2S12 2 12 2s-1.2 1.7-1.2 2.3.4 1.2 1.2 1.2Z',
  sparkler: 'M3.6 20.4L13 11M15 7L15 3M16.53 7.71L18.83 5.79M17 9L21 9M16.41 10.41L18.11 12.11M13.59 7.59L11.89 5.89M15 11L15 13M18.04 2.47h.01M22.23 6.65h.01M21.34 11.96h.01',
  map: 'M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2ZM9 4v14M15 6v14',
  calendar: 'M4 6h16v15H4zM4 10h16M8 3v4M16 3v4',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  play: 'M7 4v16l13-8L7 4Z',
  pause: 'M7 4h3.5v16H7zM13.5 4H17v16h-3.5z',
  volume: 'M4 9v6h4l5 4V5L8 9H4ZM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11',
  mute: 'M4 9v6h4l5 4V5L8 9H4ZM17 9l5 6M22 9l-5 6',
  phone: 'M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 3 5a2 2 0 0 1 2-2Z',
  mail: 'M3 5h18v14H3zM3 6l9 7 9-7',
  check: 'M4 12.5 9.5 18 20 6',
  close: 'M6 6l12 12M18 6 6 18',
  menu: 'M4 7h16M4 12h16M4 17h16',
  chevronDown: 'm6 9 6 6 6-6',
  chevronRight: 'm9 6 6 6-6 6',
  chevronLeft: 'm15 6-6 6 6 6',
  arrowRight: 'M4 12h16M14 6l6 6-6 6',
  arrowLeft: 'M20 12H4M10 6l-6 6 6 6',
  car: 'M5 16h14M3 13l2-6h14l2 6v5h-3v-2H6v2H3v-5ZM7 13.5h.01M17 13.5h.01',
  bus: 'M5 4h14v13H5zM5 11h14M8 20v-3M16 20v-3M8 14.5h.01M16 14.5h.01',
  parking: 'M6 3h12v18H6zM10 17V7h3a3 3 0 0 1 0 6h-3',
  key: 'M14 10a4 4 0 1 0-4 4M10 14l-7 7M6 18l2 2M14 10l7-7M18 6l2 2',
  walk: 'M13 4.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM9 21l2.5-6.5L14 17v4M11.5 14.5 12 9l3 2 3 1M12 9l-3 2-2 4',
  bed: 'M3 19V6M3 15h18v4M21 15v-3a3 3 0 0 0-3-3h-7v6M7 11.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z',
  gift: 'M4 10h16v11H4zM3 7h18v3H3zM12 7v14M12 7S10 3 8 3.5 7 7 12 7Zm0 0s2-4 4-3.5S17 7 12 7Z',
  plane: 'M18.94 5.06L19 6.02L18.15 7.21L15.55 9.81L17.59 16.14L16.79 16.94L13.57 11.79L11.02 14.33L11.36 16.71L10.74 17.33L9.1 14.9L6.67 13.26L7.29 12.64L9.67 12.98L12.21 10.43L7.06 7.21L7.86 6.41L14.19 8.45L16.79 5.85L17.98 5ZM2.4 21.6h.01M4.29 19.83h.01M6.18 18.28h.01M8.08 17.14h.01',
  heart: 'M12 20s-8-5.2-8-11a4.5 4.5 0 0 1 8-2.6A4.5 4.5 0 0 1 20 9c0 5.8-8 11-8 11Z',
  leaf: 'M5 19C5 10 11 5 20 4c0 9-5 15-14 15M5 19l7-7',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21a8 8 0 0 1 16 0',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 7.5M18 14a7 7 0 0 1 4 7',
  home: 'M3 11 12 4l9 7M5 10v10h14V10',
  envelope: 'M3 6h18v13H3zM3 6l9 7 9-7',
  table: 'M12 15a6 3 0 1 0 0-6 6 3 0 0 0 0 6ZM12 15v5M8 20h8',
  utensils: 'M6 3v8a2 2 0 0 0 2 2v8M10 3v8a2 2 0 0 1-2 2M8 3v5M18 21V3c-2 1.5-3 4-3 7v3h3',
  message: 'M4 5h16v11H9l-5 4V5Z',
  edit: 'M4 20h4L19 9l-4-4L4 16v4ZM14 6l4 4',
  upload: 'M12 20V9M7 14l5-5 5 5M5 4h14',
  export: 'M12 3v12M7 8l5-5 5 5M5 14v6h14v-6',
  shield: 'M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6l-8-3Z',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4',
  filter: 'M3 5h18l-7 8v6l-4 2v-8L3 5Z',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  archive: 'M3 4h18v4H3zM5 8v12h14V8M10 12h4',
  send: 'M22 2 11 13M22 2l-7 20-4-9-9-4 20-7Z',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 3',
  alert: 'M12 3 2 21h20L12 3ZM12 10v5M12 18h.01',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM12 11v6M12 7.5h.01',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  logout: 'M15 4h4v16h-4M10 17l5-5-5-5M15 12H3',
  sort: 'M8 4v16M4 8l4-4 4 4M16 20V4M20 16l-4 4-4-4',
  sortAsc: 'M12 19V5M6 11l6-6 6 6',
  sortDesc: 'M12 5v14M6 13l6 6 6-6',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  refresh: 'M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2',
  dot: 'M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4',
} as const;

export type IconName = keyof typeof paths;

interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName;
  size?: number;
  label?: string;
}

export function Icon({ name, size = 20, label, strokeWidth = 1.5, ...rest }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
      {...rest}
    >
      <path d={paths[name]} />
    </svg>
  );
}
