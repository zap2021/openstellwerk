const paths = {
  drive: "M5 6a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3ZM5 11h14M9 15h.01M15 15h.01M8 19l-2 2m10-2 2 2",
  layout: "M3 6h18M3 18h18M6 6l12 12M6 4v4m12 8v4",
  split: "M3 5h18v14H3ZM9 5v14M13 9h5m-5 4h5",
  timetable: "M4 5h16v16H4ZM8 3v4m8-4v4M4 10h16M8 14h2m4 0h2m-8 3h2",
  turnouts: "M3 12h18M8 12l8-6h5M5 9v6m13-3v3",
  signals: "M8 3h8v13H8ZM12 16v5m-4 0h8M12 7h.01M12 12h.01",
  light: "M9 18h6m-5 3h4M9 15c0-1.5-3-2.7-3-6a6 6 0 0 1 12 0c0 3.3-3 4.5-3 6Z",
  operate: "M4 15a8 8 0 0 1 16 0v3H4ZM12 15l4-5M7 14h.01m5-5h.01m5 5h.01",
  settings: "M4 7h16M4 17h16M8 4v6m8 4v6",
  profile: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21a8 8 0 0 1 16 0",
  camera: "M3 6h12v12H3Zm12 4 6-4v12l-6-4",
  phone: "M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM11 18h2",
  report: "M4 4h16v12h-9l-5 4v-4H4ZM12 7v3m0 3h.01",
  night: "M20 15.5A8 8 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5Z",
  glass: "M9 3h12v12H9ZM15 15v6H3V9h6M12 9l3-3m0 6 3-3",
  fullscreen: "M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5",
  exitFullscreen: "M4 9h5V4m6 0v5h5M9 20v-5H4m16 0h-5v5",
  logout: "M10 4H4v16h6m-1-8h12m-4-4 4 4-4 4",
  connection: "M3 9a14 14 0 0 1 18 0M6 12a9 9 0 0 1 12 0m-9 3a5 5 0 0 1 6 0m-3 4h.01",
  program: "m8 6-6 6 6 6m8-12 6 6-6 6m-3-14-2 16",
  hardware: "M6 6h12v12H6Zm3 3h6v6H9ZM9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3",
  diagnostics: "M3 12h4l3-7 4 14 3-7h4",
  add: "M12 5v14M5 12h14",
  close: "m6 6 12 12M18 6 6 18",
  backward: "M20 12H4m6-6-6 6 6 6",
  forward: "M4 12h16m-6-6 6 6-6 6",
  fit: "M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5M8 9h8v6H8Z",
  play: "m8 5 12 7-12 7Z",
  pause: "M9 5v14m6-14v14",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  eyeOff: "M4 4l16 16M9 5.5A9 9 0 0 1 12 5c6 0 10 7 10 7a18 18 0 0 1-3 3.6M6 7.5A18 18 0 0 0 2 12s4 7 10 7a9 9 0 0 0 4-1M10 10a3 3 0 0 0 4 4",
  menu: "M4 6h16M4 12h16M4 18h16",
  way: "M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm12-10a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM6 15v-2a3 3 0 0 1 3-3h6a3 3 0 0 0 3-1",
  power: "M12 3v9M7 6.5a8 8 0 1 0 10 0",
  read: "M20 11a8 8 0 1 0-2 6m2-12v6h-6",
} as const;

export type IconName = keyof typeof paths;

export function UiIcon({ name }: { name: IconName }) {
  return (
    <svg className="ui-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
      strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={paths[name]} />
    </svg>
  );
}
