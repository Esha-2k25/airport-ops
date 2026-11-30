export function BrandMark() {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
      <svg
        width="28"
        height="28"
        viewBox="0 0 32 32"
        fill="none"
        aria-hidden="true"
      >
        <rect width="32" height="32" rx="6" fill="#171F28" stroke="#283440" strokeWidth="1.25" />
        <path d="M6.5 22.5H25.5" stroke="#374756" strokeWidth="1.5" strokeLinecap="square" />
        <path
          d="M9 22.5L16 9.5L23 22.5"
          stroke="#E8EEF5"
          strokeWidth="1.75"
          strokeLinecap="square"
          strokeLinejoin="miter"
          className="brand-draw"
        />
        <path d="M12.5 16.5H19.5" stroke="#77D6C5" strokeWidth="1.75" strokeLinecap="square" />
        <circle cx="16" cy="9.5" r="1.75" fill="#77D6C5" />
      </svg>
      <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.15 }}>
        <span style={{ fontSize: '15px', fontWeight: 600, letterSpacing: '-0.01em', color: 'var(--text-primary)' }}>
          AirportOps
        </span>
        <span className="mono" style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
          Apron Control
        </span>
      </div>
    </div>
  );
}
