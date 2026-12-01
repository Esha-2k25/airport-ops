export function ApronIllustration() {
  return (
    <figure style={{ margin: 0, paddingTop: '16px', borderTop: '1px solid var(--border-divider)' }}>
      <figcaption style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '10px' }}>
        Illustration: typical servicing sequence between arrival and push-back
      </figcaption>

      <svg
        viewBox="0 0 720 116"
        role="img"
        aria-label="Illustration showing passenger exit, parallel cabin and ramp servicing, passenger boarding, and push-back"
        style={{ display: 'block', width: '100%', maxWidth: '640px', height: 'auto' }}
      >
        <rect x="1" y="1" width="718" height="114" rx="4" fill="#FFFFFF" stroke="#D8D4C9" />

        <rect x="16" y="38" width="114" height="40" rx="4" fill="#E9F0F6" stroke="#0B4F8A" />
        <text x="73" y="55" textAnchor="middle" fill="#1B1F24" fontSize="12" fontWeight="600" fontFamily="Public Sans, sans-serif">
          1. Exit
        </text>
        <text x="73" y="70" textAnchor="middle" fill="#4B535E" fontSize="10.5" fontFamily="Public Sans, sans-serif">
          Passengers leave
        </text>

        <path d="M130 58 H156 M156 22 V94 M156 22 H174 M156 58 H174 M156 94 H174" stroke="#9EA4AE" strokeWidth="1.25" fill="none" />

        <rect x="176" y="10" width="212" height="24" rx="3" fill="#F6F5F1" stroke="#9EA4AE" />
        <text x="282" y="26" textAnchor="middle" fill="#1B1F24" fontSize="11" fontWeight="500" fontFamily="Public Sans, sans-serif">
          Unload then load baggage
        </text>

        <rect x="176" y="46" width="212" height="24" rx="3" fill="#F6F5F1" stroke="#C77700" />
        <text x="282" y="62" textAnchor="middle" fill="#1B1F24" fontSize="11" fontWeight="500" fontFamily="Public Sans, sans-serif">
          Clean cabin · Catering · Refuel
        </text>

        <rect x="176" y="82" width="212" height="24" rx="3" fill="#F6F5F1" stroke="#9EA4AE" />
        <text x="282" y="98" textAnchor="middle" fill="#1B1F24" fontSize="11" fontWeight="500" fontFamily="Public Sans, sans-serif">
          Potable water · Toilet service
        </text>

        <path d="M388 22 H408 M388 58 H408 M388 94 H408 M408 22 V94 M408 58 H426" stroke="#9EA4AE" strokeWidth="1.25" fill="none" />

        <rect x="428" y="38" width="124" height="40" rx="4" fill="#E9F0F6" stroke="#0B4F8A" />
        <text x="490" y="55" textAnchor="middle" fill="#1B1F24" fontSize="12" fontWeight="600" fontFamily="Public Sans, sans-serif">
          3. Boarding
        </text>
        <text x="490" y="70" textAnchor="middle" fill="#4B535E" fontSize="10.5" fontFamily="Public Sans, sans-serif">
          After cabin &amp; fuel
        </text>

        <path d="M552 58 H572" stroke="#9EA4AE" strokeWidth="1.25" fill="none" />

        <rect x="574" y="38" width="128" height="40" rx="4" fill="#EDF5F0" stroke="#2F7D4F" />
        <text x="638" y="55" textAnchor="middle" fill="#1B1F24" fontSize="12" fontWeight="600" fontFamily="Public Sans, sans-serif">
          4. Push-back
        </text>
        <text x="638" y="70" textAnchor="middle" fill="#4B535E" fontSize="10.5" fontFamily="Public Sans, sans-serif">
          Target check
        </text>
      </svg>
    </figure>
  );
}
