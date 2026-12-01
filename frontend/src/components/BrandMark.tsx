export function BrandMark() {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
      <svg width="26" height="26" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <rect width="32" height="32" rx="4" fill="#0B4F8A" />
        <path d="M6 23H26" stroke="#D8E5F2" strokeWidth="1.6" strokeLinecap="round" />
        <path d="M9 22.5L16 8.5L23 22.5" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M12.5 16.5H19.5" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
      <span>AirportOps</span>
    </span>
  );
}
