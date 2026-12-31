// Rounded 24-unit line icons shared by controls, navigation and dialogs.
const lines = {
  bookmark:'<path d="M6.7 3h10.6c1 0 1.7.8 1.7 1.8v16l-7-4.5-7 4.5v-16C5 3.8 5.7 3 6.7 3Z"/>',
  arrow:'<path d="M3 12h18m-6-6 6 6-6 6"/>',
  play:'<path d="M6 4.7c0-1.1 1.1-1.7 2-1.1l12 7.2a1.4 1.4 0 0 1 0 2.4L8 20.4c-.9.6-2 0-2-1.1Z" fill="currentColor" stroke="none"/>',
  welcome:'<path d="m6.6 11.2-2.5-4a1.35 1.35 0 0 1 2.3-1.4l2.7 4.3-3.3-5.4a1.4 1.4 0 0 1 2.4-1.5l3.4 5.5-2.3-3.8a1.38 1.38 0 0 1 2.4-1.4l4.6 7.4.2-3a1.65 1.65 0 0 1 3.3.1l.05 6c-.05 7.8-10.1 10.4-14 4.2l-3.8-6a1.37 1.37 0 0 1 2.3-1.5l3.1 4.7M16.3 11q-3 1.7-2.6 5.2M16 2q3 .5 5 3.1M2 17q.4 2.4 2.6 4"/>',
  love:'<path d="M20.4 5.6a5.45 5.45 0 0 0-7.7 0L12 6.4l-.8-.8A5.45 5.45 0 1 0 3.5 13l8.5 8 8.4-8a5.3 5.3 0 0 0 0-7.4Z"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6.7V12l3.5 2.4"/>',
  life:'<circle cx="12" cy="12" r="9.4"/><circle cx="12" cy="12" r="3.7"/><path d="m5.3 5.3 4 4m5.4 5.4 4 4m0-13.4-4 4m-5.4 5.4-4 4"/>',
  chat:'<path d="M21 11.8a9 9 0 1 0-17 4l-1.3 5.4 5.4-1.4A9 9 0 0 0 21 11.8Z"/><path d="M8 11.8h.1m3.9 0h.1m3.9 0h.1" stroke-width="2.5"/>',
  keyboard:'<rect x="1.7" y="5" width="20.6" height="14" rx="3"/><path d="M6 9h.05M10 9h.05M14 9h.05M18 9h.05M6 12h.05M10 12h.05M14 12h.05M18 12h.05M8 15.5h8"/>',
  studio: '<path d="M3 10v4m4.5-8v12M12 3v18m4.5-13v8m4.5-6v4"/>',
  library: '<rect x="3" y="3" width="7" height="18" rx="2"/><path d="m14.6 3.5 3-.5a1.8 1.8 0 0 1 2.1 1.5l2.2 14.2a1.8 1.8 0 0 1-1.5 2.1l-3 .5a1.8 1.8 0 0 1-2.1-1.5L13.1 5.6a1.8 1.8 0 0 1 1.5-2.1ZM3 8h7m-7 9h7m4.8-1 6.1-1"/>',
  history: '<path d="M3 5v5h5M3.4 10a9 9 0 1 1 1.2 7M12 7v5l3.5 2"/>',
  settings: '<path d="M9 4.5 9.8 2h4.4l.8 2.5 2.1 1.2 2.5-.6 2.2 3.8-1.7 2v2.3l1.7 2-2.2 3.8-2.5-.6-2.1 1.2-.8 2.4H9.8L9 19.6l-2.1-1.2-2.5.6-2.2-3.8 1.7-2v-2.3l-1.7-2 2.2-3.8 2.5.6Z"/><circle cx="12" cy="12" r="3.4"/>',
  help: '<circle cx="12" cy="12" r="9.4"/><path d="M9 9a3 3 0 1 1 4.6 2.5c-1.2.7-1.6 1-1.6 2M12 17h.01"/>',
  cam: '<rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 5-3a.6.6 0 0 1 1 .5v9a.6.6 0 0 1-1 .5l-5-3"/>',
  camOff: '<path d="m2 2 20 20M8 5h5a3 3 0 0 1 3 3v2l5-3a.6.6 0 0 1 1 .5v9m-6.6 1.3A3 3 0 0 1 13 19H5a3 3 0 0 1-3-3V8c0-1 .4-1.8 1.2-2.4"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v1.5"/>',
  book: '<path d="M12 6c-2-2-6-2.5-10-1v14c4-1.5 8-1 10 1 2-2 6-2.5 10-1V5c-4-1.5-8-1-10 1v14"/>',
  hand: '<path d="M6.5 13V6a1.7 1.7 0 1 1 3.4 0v5-7.2a1.7 1.7 0 0 1 3.4 0V11 5a1.7 1.7 0 0 1 3.4 0v7-4a1.7 1.7 0 1 1 3.4 0v6.5a7.5 7.5 0 0 1-7.5 7.5h-.7c-3 0-4.8-1.1-6.5-3.8l-3.1-5.1c-.9-1.8 1.3-3.5 2.7-1.9L7 14"/>',
  face: '<path d="M3 8V6a3 3 0 0 1 3-3h2m8 0h2a3 3 0 0 1 3 3v2m0 8v2a3 3 0 0 1-3 3h-2m-8 0H6a3 3 0 0 1-3-3v-2M8.5 9v1m7-1v1M8 14a5 5 0 0 0 8 0"/>',
  star:'<path d="m12 2.5 3 6.2 6.8 1-4.9 4.7 1.2 6.8-6.1-3.3-6.1 3.3 1.2-6.8-4.9-4.7 6.8-1z"/>',
  bin:'<path d="M3 6h18M9 6V4c0-.8.4-1.5 1.5-1.5h3C14.6 2.5 15 3.2 15 4v2M5 6l1 13c.1 1.5.8 2 2 2h8c1.2 0 1.9-.5 2-2l1-13M10 10v7m4-7v7"/>',
  sliders:'<path d="M3 7h3m6 0h9M3 17h9m6 0h3"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>',
  volume:'<path d="M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  stop:'<rect x="5" y="5" width="14" height="14" rx="2.4" fill="currentColor"/>',
  flash:'<path d="M13.5 2 4 13h7l-.5 9L20 11h-7Z"/>',
  plus:'<path d="M5 12h14M12 5v14"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  check:'<path d="m4 12 5 5L20 6"/>',
  edit:'<path d="m16 4 4 4M4 20l5-1L21 7a1.5 1.5 0 0 0 0-2l-2-2a1.5 1.5 0 0 0-2 0L5 15 4 20Z"/>',
  down:'<path d="m6 9 6 6 6-6"/>',
  refresh:'<path d="M3 5v5h5M3.4 10A9 9 0 0 1 20 8m1 11v-5h-5m4.6 0A9 9 0 0 1 4 16"/>',
  back:'<path d="m8 5-6 6 6 6M2 11h12a6 6 0 0 1 6 6v2"/>',
  info:'<circle cx="12" cy="12" r="9.4"/><path d="M12 11v5m0-9h.01"/>'
}
export function icon(name, size=20) {
  return `<svg aria-hidden="true" height="${size}" width="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.72" stroke-linecap="round" stroke-linejoin="round">${lines[name]}</svg>`
}
export const moods = [
  ['calm','Calm'],['happy','Happy'],['gentle','Gentle'],['playful','Playful'],['sad','Sad'],['angry','Angry']
];
const faces = {
  calm:'M5 10q2 2.6 4 0m6 0q2 2.6 4 0m-10 5q3 2.2 6 0',
  happy:'M5.5 10q2-3 4 0m5 0q2-3 4 0M7 14q5 7 10 0',
  gentle:'M6 10q1.6 1.9 3 0m6 0q1.6 1.9 3 0M10 15q2 1.4 4 0',
  playful:'M6 10q1.5-2 3 0m7-1v1.5M8 15c2 2 7 2 9-1',
  sad:'M8 9v1.5M16 9v1.5M8.5 17q3.5-4 7 0',
  angry:'m5.5 8.5 4 1.5m9-1.5-4 1.5M9 16q3-2 6 0'
}
export function face(key) {
  return `<svg aria-hidden="true" class="mood-face" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.65"><circle cx="12" cy="12" r="9.8" fill="var(--face-fill,transparent)"/><path d="${faces[key]}"/></svg>`
}
