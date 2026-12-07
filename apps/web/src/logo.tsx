/** Logo "Signalbirne": eine Birne als Bahnlaterne. Die Farben kommen aus den --logo-Variablen in styles.css. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg className={`logo-mark${className ? ` ${className}` : ""}`} viewBox="0 0 100 112" aria-hidden="true" focusable="false">
      <path className="logo-body" d="M50 22C60 22 66 30 66 40C66 48 72 52 77 60C82 68 81 80 76 90C70 101 60 106 50 106C40 106 30 101 24 90C19 80 18 68 23 60C28 52 34 48 34 40C34 30 40 22 50 22Z" />
      <circle className="logo-glow" cx="50" cy="78" r="25" />
      <circle className="logo-ring" cx="50" cy="78" r="21" />
      <circle className="logo-lamp" cx="50" cy="78" r="13" />
      <path className="logo-handle" d="M38 22C38 4 62 4 62 22" />
      <path className="logo-ink" d="M35 24Q35 14 50 14Q65 14 65 24Z" />
      <path className="logo-seam" d="M42 21.5H58" />
      <rect className="logo-ink" x="32" y="24" width="36" height="7" rx="2.5" />
      <rect className="logo-ink" x="37" y="103" width="26" height="7" rx="2.5" />
      <path className="logo-leaf" d="M58 11C62 2 73 2 76 5C74 14 64 17 58 11Z" />
    </svg>
  );
}
