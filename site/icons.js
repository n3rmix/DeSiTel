const PATHS = {
  feed: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M7 8.5h6M7 12h10M7 15.5h8"/>',
  trending: '<path d="M3 17l6-6 4 4 8-9"/><path d="M15 6h6v6"/>',
  popular: '<path d="M12.2 3.2c.8 3.7-3.1 5-3.1 8.6a2.9 2.9 0 005.8 0c0-1.1-.5-2-1.1-3 2.1 1 4.2 3.1 4.2 5.9a6 6 0 01-12 0c0-4.8 4.3-7.2 6.2-11.5z"/>',
  random: '<path d="M16 3h5v5"/><path d="M4 20L21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/>',
  spotlight: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9L12 3z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4.2-4.2"/>',
  suggested: '<circle cx="12" cy="12" r="9"/><path d="M15.6 8.4l-2.1 5.1-5.1 2.1 2.1-5.1 5.1-2.1z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  arrowUpRight: '<path d="M7 17L17 7M8 7h9v9"/>',
  archive: '<path d="M12 15V4m0 0L8 8m4-4l4 4"/><path d="M5 13v5a2 2 0 002 2h10a2 2 0 002-2v-5"/>',
  copy: '<rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>',
  check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
  external: '<path d="M14 5h5v5M19 5l-8 8"/><path d="M11 7H6a2 2 0 00-2 2v9a2 2 0 002 2h9a2 2 0 002-2v-5"/>',
  eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.6"/>',
  forward: '<path d="M14 5l6 5-6 5v-3c-5 0-8 2-10 5 1-5 4-8 10-8V5z"/>',
  reply: '<path d="M9 7l-5 5 5 5"/><path d="M4 12h9a6 6 0 016 6v1"/>',
  download: '<path d="M12 4v11m0 0l-4-4m4 4l4-4"/><path d="M5 19h14"/>',
  upload: '<path d="M12 16V5m0 0L8 9m4-4l4 4"/><path d="M5 19h14"/>',
  refresh: '<path d="M20 7v5h-5"/><path d="M4 17v-5h5"/><path d="M6.1 8a7 7 0 0111.6-1L20 12M4 12l2.3 5a7 7 0 0011.6-1"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="7.6" r=".8" fill="currentColor" stroke="none"/>',
  edit: '<path d="M4 20h4l10.5-10.5a2.1 2.1 0 000-3L17 5a2.1 2.1 0 00-3 0L3.5 15.5V20z"/><path d="M13.5 6.5l4 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
  shield: '<path d="M12 3l7 3v5c0 4.5-2.8 8-7 10-4.2-2-7-5.5-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/>',
  lock: '<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 018 0v3"/>',
  chevronDown: '<path d="M6 9l6 6 6-6"/>',
  play: '<path d="M8 5l11 7-11 7V5z" fill="currentColor" stroke="none"/>',
  alert: '<path d="M12 3.8L21 19.5H3L12 3.8z"/><path d="M12 9.5v4.3"/><circle cx="12" cy="16.6" r=".8" fill="currentColor" stroke="none"/>',
  database: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
  bolt: '<path d="M13 2L5 13h6l-1 9 9-12h-6l0-8z"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4.5" cy="18" r="1" fill="currentColor" stroke="none"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18-3-3.2-3-14.8 0-18z"/>',
  arrowLeft: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/><path d="M3 17l9 5 9-5"/>',
};

export function icon(name, size = 18, className = '') {
  const body = PATHS[name] || PATHS.info;
  return `<svg class="icon${className ? ` ${className}` : ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

export const VIEW_ICONS = {
  feed: 'feed',
  trending: 'trending',
  popular: 'popular',
  random: 'random',
  spotlight: 'spotlight',
  search: 'search',
  suggested: 'suggested',
};

export const VIEW_LABELS = {
  feed: 'Feed',
  trending: 'Trending',
  popular: 'Popular',
  random: 'Random',
  spotlight: 'Spotlight',
  search: 'Search',
  suggested: 'Suggested',
};
