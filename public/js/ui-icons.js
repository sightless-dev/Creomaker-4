/* CreoMaker icon set: original glyphs on a 24 px grid, 1.7 px round strokes with a soft "glass" fill.
   Classes inside a glyph: .f = outlined shape with a tinted fill, .s = solid dot. Styles live in base.css.
   Trusted local SVG only: user content never becomes SVG markup. */
(() => {
'use strict';
const p = {
  /* ---------- Workspace ---------- */
  edit: '<rect class="f" x="3" y="4" width="18" height="12.5" rx="3.2"/><path d="M10.4 8.1v4.3l3.7-2.15z"/><path d="M8 20h8"/>',
  library: '<rect class="f" x="3.5" y="3.5" width="13" height="14" rx="3"/><path d="M7.5 20.5h9a4 4 0 0 0 4-4v-9"/><path d="M11.8 13.2V7.4l2.6.8"/><circle cx="10" cy="13.4" r="1.8"/>',
  export: '<path class="f" d="M4 12.5h3.4a1.6 1.6 0 0 1 1.5 1.1l.3.8a1.6 1.6 0 0 0 1.5 1.1h2.6a1.6 1.6 0 0 0 1.5-1.1l.3-.8a1.6 1.6 0 0 1 1.5-1.1H20v4.5a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3z"/><path d="M12 3.5v8M8.8 6.6 12 3.5l3.2 3.1"/>',
  folder: '<path class="f" d="M3.5 17V7a2.5 2.5 0 0 1 2.5-2.5h3.1a2 2 0 0 1 1.5.7l1.1 1.3H18a2.5 2.5 0 0 1 2.5 2.5V17a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 17z"/><path d="M3.5 9.5h17"/>',
  reveal: '<path class="f" d="M3.5 17V7a2.5 2.5 0 0 1 2.5-2.5h3.1a2 2 0 0 1 1.5.7l1.1 1.3H18a2.5 2.5 0 0 1 2.5 2.5V17a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 17z"/><path d="M10 15.5 14.5 11M11 11h3.5v3.5"/>',
  /* ---------- Modes ---------- */
  crop: '<rect class="d" x="7" y="7" width="10" height="10" rx="1.5"/><path d="M7 2.8V14.5A2.5 2.5 0 0 0 9.5 17h11.7M2.8 7h11.7A2.5 2.5 0 0 1 17 9.5v11.7"/>',
  layers: '<path class="f" d="m12 3.6 8 4.3a.5.5 0 0 1 0 .9l-8 4.3a1 1 0 0 1-1 0l-8-4.3a.5.5 0 0 1 0-.9l8-4.3a1 1 0 0 1 1 0z" transform="translate(.5 0)"/><path d="m4 12.6 7.5 4a1 1 0 0 0 1 0l7.5-4M4 16.6l7.5 4a1 1 0 0 0 1 0l7.5-4"/>',
  tiktok: '<path d="M13.2 3.5v11.3a3.6 3.6 0 1 1-3.6-3.6"/><path d="M13.2 3.5c.4 2.7 2.3 4.6 5.1 5"/>',
  /* ---------- Transport ---------- */
  play: '<path class="f" d="M8 5.7v12.6a1 1 0 0 0 1.5.86l10-6.3a1 1 0 0 0 0-1.72l-10-6.3A1 1 0 0 0 8 5.7z"/>',
  pause: '<rect class="f" x="6.3" y="5" width="3.7" height="14" rx="1.3"/><rect class="f" x="14" y="5" width="3.7" height="14" rx="1.3"/>',
  stop: '<rect class="f" x="6" y="6" width="12" height="12" rx="2.6"/>',
  'frame-prev': '<path d="M6 5.5v13"/><path class="f" d="M18 6.6v10.8a.8.8 0 0 1-1.25.66L9.4 12.66a.8.8 0 0 1 0-1.32l7.35-5.4A.8.8 0 0 1 18 6.6z"/>',
  'frame-next': '<path d="M18 5.5v13"/><path class="f" d="M6 6.6v10.8a.8.8 0 0 0 1.25.66l7.35-5.4a.8.8 0 0 0 0-1.32L7.25 5.94A.8.8 0 0 0 6 6.6z"/>',
  intro: '<path d="M4.5 5v14"/><path class="f" d="M9 6.6v10.8a.8.8 0 0 0 1.25.66l7.35-5.4a.8.8 0 0 0 0-1.32l-7.35-5.4A.8.8 0 0 0 9 6.6z"/>',
  tail: '<path d="M19.5 5v14"/><path class="f" d="M5 6.6v10.8a.8.8 0 0 0 1.25.66l7.35-5.4a.8.8 0 0 0 0-1.32L6.25 5.94A.8.8 0 0 0 5 6.6z"/>',
  fullscreen: '<path d="M4 9V6.5A2.5 2.5 0 0 1 6.5 4H9M15 4h2.5A2.5 2.5 0 0 1 20 6.5V9M20 15v2.5a2.5 2.5 0 0 1-2.5 2.5H15M9 20H6.5A2.5 2.5 0 0 1 4 17.5V15"/>',
  'fullscreen-exit': '<path d="M9 4v2.5A2.5 2.5 0 0 1 6.5 9H4M20 9h-2.5A2.5 2.5 0 0 1 15 6.5V4M15 20v-2.5a2.5 2.5 0 0 1 2.5-2.5H20M4 15h2.5A2.5 2.5 0 0 1 9 17.5V20"/>',
  volume: '<path class="f" d="M4 9.6v4.8a1 1 0 0 0 1 1h2.9l4.3 3.5a.6.6 0 0 0 1-.47V5.57a.6.6 0 0 0-1-.47L7.9 8.6H5a1 1 0 0 0-1 1z"/><path d="M16.3 9.2a4 4 0 0 1 0 5.6M18.9 6.6a7.6 7.6 0 0 1 0 10.8"/>',
  'volume-off': '<path class="f" d="M4 9.6v4.8a1 1 0 0 0 1 1h2.9l4.3 3.5a.6.6 0 0 0 1-.47V5.57a.6.6 0 0 0-1-.47L7.9 8.6H5a1 1 0 0 0-1 1z"/><path d="m16.5 9.5 5 5m0-5-5 5"/>',
  /* ---------- Actions ---------- */
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="m6.5 6.5 11 11m0-11-11 11"/>',
  check: '<path d="m5 12.6 4.3 4.2L19 7.2"/>',
  chevron: '<path d="m6.5 9.5 5.5 5.5 5.5-5.5"/>',
  trash: '<path d="M4 7h16M9.5 7V5.3A1.3 1.3 0 0 1 10.8 4h2.4a1.3 1.3 0 0 1 1.3 1.3V7"/><path class="f" d="m6 7 .9 11.3A1.8 1.8 0 0 0 8.7 20h6.6a1.8 1.8 0 0 0 1.8-1.7L18 7"/><path d="M10.2 11v5M13.8 11v5"/>',
  undo: '<path d="M8.8 14.2 4.5 9.8l4.3-4.4"/><path d="M4.5 9.8h9.8a5.2 5.2 0 0 1 0 10.4H11"/>',
  redo: '<path d="m15.2 14.2 4.3-4.4-4.3-4.4"/><path d="M19.5 9.8H9.7a5.2 5.2 0 0 0 0 10.4H13"/>',
  split: '<path d="M12 3.5v17"/><path class="f" d="M8.5 6.5H6A2.5 2.5 0 0 0 3.5 9v6A2.5 2.5 0 0 0 6 17.5h2.5z"/><path class="f" d="M15.5 6.5H18A2.5 2.5 0 0 1 20.5 9v6a2.5 2.5 0 0 1-2.5 2.5h-2.5z"/>',
  compare: '<rect x="3.5" y="5" width="17" height="14" rx="3"/><path class="f" d="M12 5h5.5a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H12z"/>',
  safe: '<rect x="6" y="3" width="12" height="18" rx="3"/><path class="s" d="M8.4 16.4h4.4v2.2H8.4zM14.9 11h1.4v5.4h-1.4zM8.4 5.4h7.2v1.4H8.4z"/>',
  refresh: '<path d="M19.5 12.5a7.5 7.5 0 1 1-2.2-5.8"/><path d="M19.6 3.8v4.4h-4.4"/>',
  repeat: '<path d="M16.6 3.6 19.8 6.8l-3.2 3.2"/><path d="M4.2 11.6V10a3.2 3.2 0 0 1 3.2-3.2h12.4"/><path d="M7.4 20.4 4.2 17.2l3.2-3.2"/><path d="M19.8 12.4V14a3.2 3.2 0 0 1-3.2 3.2H4.2"/>',
  restore: '<path d="M4.6 13a7.5 7.5 0 1 0 2-6.2L4.4 9"/><path d="M4.4 4.6V9h4.4"/><path d="M12 8.5V12l2.6 1.8"/>',
  archive: '<rect class="f" x="3.5" y="4" width="17" height="5" rx="1.6"/><path d="M5.2 9v8.4A2.6 2.6 0 0 0 7.8 20h8.4a2.6 2.6 0 0 0 2.6-2.6V9M10 13h4"/>',
  copy: '<rect class="f" x="8.5" y="8.5" width="11.5" height="11.5" rx="2.8"/><path d="M15.5 8.5V7a3 3 0 0 0-3-3H7a3 3 0 0 0-3 3v5.5a3 3 0 0 0 3 3h1.5"/>',
  download: '<path d="M12 4v10.5M7.8 10.4 12 14.6l4.2-4.2"/><path d="M4.5 16.5v1a2.5 2.5 0 0 0 2.5 2.5h10a2.5 2.5 0 0 0 2.5-2.5v-1"/>',
  upload: '<path d="M12 14.6V4M7.8 8.2 12 4l4.2 4.2"/><path d="M4.5 16.5v1a2.5 2.5 0 0 0 2.5 2.5h10a2.5 2.5 0 0 0 2.5-2.5v-1"/>',
  link: '<path d="M14 4h6v6M20 4l-8.2 8.2"/><path d="M18 13.8V17a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3h3.2"/>',
  eye: '<path class="f" d="M2.6 12S6 5.6 12 5.6 21.4 12 21.4 12 18 18.4 12 18.4 2.6 12 2.6 12z"/><circle cx="12" cy="12" r="2.9"/>',
  edit_pen: '<path class="f" d="M15.3 4.7a2.2 2.2 0 0 1 3.1 3.1L8.2 18 4 19.1 5.1 15z"/><path d="m13.6 6.4 4 4"/>',
  more: '<circle class="s" cx="5.8" cy="12" r="1.6"/><circle class="s" cx="12" cy="12" r="1.6"/><circle class="s" cx="18.2" cy="12" r="1.6"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h10"/>',
  sliders: '<path d="M4 7.5h8.5M17.5 7.5H20M4 16.5h2.5M11.5 16.5H20"/><circle class="f" cx="15" cy="7.5" r="2.5"/><circle class="f" cx="9" cy="16.5" r="2.5"/>',
  sparkle: '<path class="f" d="m11 3.8 1.7 4.6a1.5 1.5 0 0 0 .9.9l4.6 1.7-4.6 1.7a1.5 1.5 0 0 0-.9.9L11 18.2l-1.7-4.6a1.5 1.5 0 0 0-.9-.9L3.8 11l4.6-1.7a1.5 1.5 0 0 0 .9-.9z"/><path d="m18.4 14.6.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z"/>',
  zap: '<path class="f" d="M13.2 3.2 5 13.4a.6.6 0 0 0 .47 1H11l-.8 6.4 8.3-10.3a.6.6 0 0 0-.47-1H12.4z"/>',
  scissors: '<circle class="f" cx="6.5" cy="7" r="2.6"/><circle class="f" cx="6.5" cy="17" r="2.6"/><path d="M8.7 8.4 19.5 17.5M8.7 15.6 19.5 6.5"/>',
  clear: '<path class="f" d="m9.4 19.5-5.2-5.2a1.7 1.7 0 0 1 0-2.4l7.4-7.4a1.7 1.7 0 0 1 2.4 0l5.2 5.2a1.7 1.7 0 0 1 0 2.4L12 19.5z"/><path d="M9.4 19.5H20M7.9 10l6.1 6.1"/>',
  focus: '<rect x="3.5" y="5" width="17" height="14" rx="3.2" stroke-dasharray="2.6 2.6"/><circle class="f" cx="12" cy="12" r="3.3"/>',
  drag: '<circle class="s" cx="9" cy="6" r="1.4"/><circle class="s" cx="15" cy="6" r="1.4"/><circle class="s" cx="9" cy="12" r="1.4"/><circle class="s" cx="15" cy="12" r="1.4"/><circle class="s" cx="9" cy="18" r="1.4"/><circle class="s" cx="15" cy="18" r="1.4"/>',
  /* ---------- Media ---------- */
  film: '<rect class="f" x="3" y="5" width="18" height="14" rx="3.4"/><path d="M7.5 5v14M16.5 5v14M3 9.7h4.5M3 14.3h4.5M16.5 9.7H21M16.5 14.3H21"/>',
  scene: '<rect class="f" x="3" y="4.5" width="18" height="15" rx="3.4"/><circle cx="9" cy="10" r="1.8"/><path d="m3.6 17.6 4.9-4.5a1.5 1.5 0 0 1 2 0l2.1 2 2.4-2.2a1.5 1.5 0 0 1 2 0l3.8 3.5"/>',
  music: '<path d="M9 17.4V6.3a1 1 0 0 1 .8-1l9-1.9a1 1 0 0 1 1.2 1v10.6M9 9.3l11-2.3"/><circle class="f" cx="6.5" cy="17.4" r="2.5"/><circle class="f" cx="17.5" cy="15" r="2.5"/>',
  waveform: '<path d="M3.5 12h1.6M7.3 8.5v7M10.4 5v14M13.6 8v8M16.7 10v4M19.5 12h1"/>',
  director: '<rect class="f" x="3" y="6.5" width="12" height="11" rx="3"/><path d="m15 10.6 5-2.7a.6.6 0 0 1 .9.5v7.2a.6.6 0 0 1-.9.5l-5-2.7"/>',
  /* ---------- System ---------- */
  gpu: '<rect class="f" x="6" y="6" width="12" height="12" rx="2.6"/><rect x="9.5" y="9.5" width="5" height="5" rx="1.1"/><path d="M9 3.2V6M15 3.2V6M9 18v2.8M15 18v2.8M3.2 9H6M3.2 15H6M18 9h2.8M18 15h2.8"/>',
  cloud: '<path class="f" d="M7.2 18.5a4.4 4.4 0 0 1-.7-8.75A5.9 5.9 0 0 1 17.8 9a4.75 4.75 0 0 1-.5 9.5z"/><path d="M12 10.5v5.2M9.8 13.6l2.2 2.2 2.2-2.2"/>',
  moon: '<path class="f" d="M19.8 14.6A8.2 8.2 0 0 1 9.4 4.2a8.2 8.2 0 1 0 10.4 10.4z"/>',
  sun: '<circle class="f" cx="12" cy="12" r="3.9"/><path d="M12 2.8v2M12 19.2v2M2.8 12h2M19.2 12h2M5.5 5.5l1.4 1.4M17.1 17.1l1.4 1.4M5.5 18.5l1.4-1.4M17.1 6.9l1.4-1.4"/>',
  info: '<circle class="f" cx="12" cy="12" r="8.6"/><path d="M12 11v5.2"/><circle class="s" cx="12" cy="7.9" r="1.1"/>',
  alert: '<path class="f" d="M10.3 4.5a2 2 0 0 1 3.4 0l7 12.1a2 2 0 0 1-1.7 3H5a2 2 0 0 1-1.7-3z"/><path d="M12 9.5v4"/><circle class="s" cx="12" cy="16.4" r="1.1"/>',
  done: '<circle class="f" cx="12" cy="12" r="8.6"/><path d="m8.3 12.3 2.5 2.5 4.9-5.2"/>',
  tasks: '<rect class="f" x="4" y="3.8" width="16" height="16.4" rx="3.2"/><path d="m8 9 1.6 1.6L12.4 8M8 15h8"/>',
  code: '<path d="m8.5 7.5-4.5 4.5 4.5 4.5M15.5 7.5l4.5 4.5-4.5 4.5"/>',
  report: '<path class="f" d="M6.2 3.5h7.6L19 8.7v10.3a1.5 1.5 0 0 1-1.5 1.5H6.2A1.5 1.5 0 0 1 4.7 19V5a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M13.6 3.7v5.1H19M8.3 12.8h7.4M8.3 16.2H13"/>',
  list: '<path d="M9.5 6.5H20M9.5 12H20M9.5 17.5H20"/><circle class="s" cx="5" cy="6.5" r="1.3"/><circle class="s" cx="5" cy="12" r="1.3"/><circle class="s" cx="5" cy="17.5" r="1.3"/>',
  grid: '<rect class="f" x="3.5" y="3.5" width="7" height="7" rx="2"/><rect class="f" x="13.5" y="3.5" width="7" height="7" rx="2"/><rect class="f" x="3.5" y="13.5" width="7" height="7" rx="2"/><rect class="f" x="13.5" y="13.5" width="7" height="7" rx="2"/>',
  star: '<path class="f" d="m12 3.8 2.4 4.9a.6.6 0 0 0 .45.33l5.4.8-3.9 3.8a.6.6 0 0 0-.17.53l.92 5.4-4.83-2.55a.6.6 0 0 0-.56 0L6.88 19.6l.92-5.4a.6.6 0 0 0-.17-.53L3.7 9.83l5.4-.8a.6.6 0 0 0 .45-.33z"/>',
  gift: '<rect class="f" x="3.8" y="8.5" width="16.4" height="11.5" rx="2.6"/><path d="M12 8.5V20M3.8 12.5h16.4M12 8.5C10.5 5 7 5 7 7s3 1.5 5 1.5c2 0 5 .5 5-1.5s-3.5-2-5 1.5"/>',
  tag: '<path class="f" d="M3.6 12V5.1a1.5 1.5 0 0 1 1.5-1.5H12a1.5 1.5 0 0 1 1.06.44l7.3 7.3a1.5 1.5 0 0 1 0 2.12l-7.2 7.2a1.5 1.5 0 0 1-2.12 0l-7.3-7.3A1.5 1.5 0 0 1 3.6 12z"/><circle cx="8.2" cy="8.2" r="1.5"/>',
  globe: '<circle class="f" cx="12" cy="12" r="8.6"/><path d="M3.4 12h17.2M12 3.4c2.3 2.3 3.5 5.2 3.5 8.6s-1.2 6.3-3.5 8.6c-2.3-2.3-3.5-5.2-3.5-8.6S9.7 5.7 12 3.4z"/>',
  chart: '<path d="M4 20h16"/><rect class="f" x="5.6" y="11" width="3.2" height="6" rx="1.1"/><rect class="f" x="10.4" y="5.8" width="3.2" height="11.2" rx="1.1"/><rect class="f" x="15.2" y="8.8" width="3.2" height="8.2" rx="1.1"/>',
  tracker: '<circle class="f" cx="12" cy="12" r="8.6"/><path d="M12 12 16.5 7.5M12 7v1.2M7 12h1.2M16 12h1.2"/>',
  type: '<path d="M5 7V5.5h14V7M12 5.5v13M9.3 18.5h5.4"/>',
  book: '<path class="f" d="M4.5 5.5A1.5 1.5 0 0 1 6 4h12.5v13H6a1.5 1.5 0 0 0-1.5 1.5z"/><path d="M4.5 18.5A1.5 1.5 0 0 0 6 20h12.5v-3"/>',
  flag: '<path d="M5.5 21V4"/><path class="f" d="M5.5 4.5c4-2 6 1.5 12.5-.5v9c-6.5 2-8.5-1.5-12.5.5z"/>',
  social: '<path class="f" d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 19 17h-7.5L7 20.5V17H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5z"/><path d="M8 10h8M8 13h5"/>',
  portrait: '<circle class="f" cx="12" cy="8.6" r="3.6"/><path d="M4.8 20a7.2 7.2 0 0 1 14.4 0"/>',
  lock: '<rect class="f" x="5" y="10.2" width="14" height="10" rx="2.8"/><path d="M8.2 10.2V7.6a3.8 3.8 0 0 1 7.6 0v2.6M12 14.2v2"/>',
  clock: '<circle class="f" cx="12" cy="12" r="8.6"/><path d="M12 7.4V12l3 1.9"/>',
  target: '<circle cx="12" cy="12" r="8.6"/><circle class="f" cx="12" cy="12" r="4.6"/><circle class="s" cx="12" cy="12" r="1.3"/>',
  /* ---------- Effect fields ---------- */
  grain: '<rect class="d" x="3.5" y="3.5" width="17" height="17" rx="4"/><circle class="s" cx="8" cy="8" r="1.1"/><circle class="s" cx="13.5" cy="7" r="1.1"/><circle class="s" cx="16.5" cy="11.5" r="1.1"/><circle class="s" cx="10" cy="12.5" r="1.1"/><circle class="s" cx="7" cy="16.5" r="1.1"/><circle class="s" cx="14" cy="16.5" r="1.1"/>',
  palette: '<path class="f" d="M12 3.5a8.5 8.5 0 0 0 0 17c1.3 0 1.8-.8 1.8-1.7 0-1.1-1-1.4-1-2.4 0-1.1.9-1.8 2-1.8h2.1c2 0 3.6-1.6 3.6-3.6C20.5 6.8 16.7 3.5 12 3.5z"/><circle class="s" cx="7.8" cy="11" r="1.2"/><circle class="s" cx="10.2" cy="7.4" r="1.2"/><circle class="s" cx="14.6" cy="7.6" r="1.2"/>',
  drop: '<path class="f" d="M12 3.6s6.4 6.6 6.4 10.8a6.4 6.4 0 0 1-12.8 0C5.6 10.2 12 3.6 12 3.6z"/>',
  contrast: '<circle cx="12" cy="12" r="8.6"/><path class="s" d="M12 3.4a8.6 8.6 0 0 1 0 17.2z"/>',
  gauge: '<path d="M4.2 16.5a8.6 8.6 0 1 1 15.6 0"/><path d="M12 13.5 15.8 9"/><circle class="f" cx="12" cy="13.6" r="1.8"/>',
  zoom: '<circle class="f" cx="10.8" cy="10.8" r="6.6"/><path d="m15.6 15.6 4.6 4.6M10.8 8.3v5M8.3 10.8h5"/>',
  rotate: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.6 4.4v4.2h-4.2"/><rect class="d" x="9" y="9" width="6" height="6" rx="1.4"/>',
  curve: '<path d="M4 20V4M4 20h16"/><path d="M6.5 17.5C10 17 11 7 18.5 6.5"/>',
  vignette: '<rect class="f" x="3" y="4.5" width="18" height="15" rx="3.4"/><ellipse cx="12" cy="12" rx="5.2" ry="4"/>',
  channels: '<circle class="f" cx="9.3" cy="9.5" r="5"/><circle class="f" cx="14.7" cy="9.5" r="5"/><circle class="f" cx="12" cy="14.6" r="5"/>',
  texture: '<rect class="f" x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="M3.8 9.5 9.5 3.8M3.8 15.5 15.5 3.8M5.6 19.7 19.7 5.6M11.6 19.7l8.1-8.1"/>',
  flip: '<path d="M12 3.5v17"/><path class="f" d="M9 7.2 3.8 17.5H9zM15 7.2l5.2 10.3H15z"/>',
  fade: '<rect class="f" x="3.5" y="5.5" width="17" height="13" rx="3.2"/><path d="M7 15.5 17 8.5"/>'
};
// Aliases keep older names in creo.js and shell.js working.
Object.assign(p, { vault: p.grid, settings: p.sliders, eye_open: p.eye, cpu: p.gpu, pin: p.star, back: p.undo });
p.edit_view = p.edit;
Object.freeze(p);
const fallback = '<circle class="f" cx="12" cy="12" r="6"/>';
function icon(name) {
  const markup = Object.hasOwn(p, name) ? p[name] : fallback;
  return '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + markup + '</svg>';
}
window.UIIcons = Object.freeze({ icon, names: Object.freeze(Object.keys(p)) });
})();
