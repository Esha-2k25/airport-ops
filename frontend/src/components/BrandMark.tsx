export function BrandMark() {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
      <svg width="30" height="30" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <rect width="32" height="32" rx="6" fill="#213B57" stroke="#365779" strokeWidth="1.25" />
        <path d="M6 23H26" stroke="#7997B8" strokeWidth="1.5" strokeLinecap="round" />
        <path d="M9 22.5L16 8.5L23 22.5" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M12.5 16.5H19.5" stroke="#85C7B7" strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="16" cy="8.5" r="1.8" fill="#85C7B7" />
      </svg>
      <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.15 }}>
        <span style={{ fontSize: '15.5px', fontWeight: 600, letterSpacing: '-0.01em', color: '#FFFFFF' }}>
          AirportOps
        </span>
        <span style={{ fontSize: '11.5px', color: 'var(--text-on-nav-muted)' }}>
          Ground Operations Planner
        </span>
      </div>
    </div>
  );
}
