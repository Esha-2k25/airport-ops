export function ApronIllustration() {
  return (
    <figure
      style={{
        margin: 0,
        padding: '14px 16px',
        borderRadius: 'var(--radius-md)',
        border: '1px solid var(--border-hairline)',
        background: 'var(--bg-subtle)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '8px', gap: '12px', flexWrap: 'wrap' }}>
        <strong style={{ fontSize: '13px', color: 'var(--text-primary)' }}>
          How parallel aircraft servicing works
        </strong>
        <span style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
          Illustrative turnaround diagram — does not depict a real aircraft model or airport layout
        </span>
      </div>

      <svg
        viewBox="0 0 760 156"
        role="img"
        aria-label="Illustrative diagram showing deboarding, parallel ground services, boarding, and push-back"
        style={{ display: 'block', width: '100%', height: 'auto', maxHeight: '156px' }}
      >
        <rect x="0" y="0" width="760" height="156" rx="6" fill="#FFFFFF" stroke="#D7E0EA" />

        {/* Stage 1: Arrival & Deboarding */}
        <rect x="18" y="54" width="124" height="48" rx="5" fill="#E9F0F7" stroke="#4B6B8A" strokeWidth="1.25" />
        <text x="80" y="75" textAnchor="middle" fill="#132334" fontSize="12" fontWeight="600" fontFamily="IBM Plex Sans, sans-serif">
          1. Deboarding
        </text>
        <text x="80" y="92" textAnchor="middle" fill="#4A5D73" fontSize="10.5" fontFamily="IBM Plex Sans, sans-serif">
          Passengers exit first
        </text>

        {/* Connector arrows to parallel lane */}
        <path d="M142 78 H172 M172 30 V126 M172 30 H192 M172 78 H192 M172 126 H192" stroke="#8FA2B6" strokeWidth="1.4" fill="none" />

        {/* Stage 2: Parallel Servicing Lanes + Aircraft Silhouette */}
        <rect x="194" y="14" width="212" height="32" rx="4" fill="#EAF3FB" stroke="#2D74B3" />
        <text x="300" y="34" textAnchor="middle" fill="#132334" fontSize="11.5" fontWeight="500" fontFamily="IBM Plex Sans, sans-serif">
          Baggage unloading → loading
        </text>

        <rect x="194" y="62" width="212" height="32" rx="4" fill="#FDF3E3" stroke="#B97214" />
        <text x="300" y="82" textAnchor="middle" fill="#132334" fontSize="11.5" fontWeight="500" fontFamily="IBM Plex Sans, sans-serif">
          Cabin cleaning · Catering · Fuelling
        </text>

        <rect x="194" y="110" width="212" height="32" rx="4" fill="#E8F5EE" stroke="#2E856E" />
        <text x="300" y="130" textAnchor="middle" fill="#132334" fontSize="11.5" fontWeight="500" fontFamily="IBM Plex Sans, sans-serif">
          Water service · Toilet service
        </text>

        {/* Connector arrows to Boarding */}
        <path d="M406 30 H428 M406 78 H428 M406 126 H428 M428 30 V126 M428 78 H452" stroke="#8FA2B6" strokeWidth="1.4" fill="none" />

        {/* Stage 3: Boarding */}
        <rect x="452" y="54" width="120" height="48" rx="5" fill="#E9F0F7" stroke="#4B6B8A" strokeWidth="1.25" />
        <text x="512" y="75" textAnchor="middle" fill="#132334" fontSize="12" fontWeight="600" fontFamily="IBM Plex Sans, sans-serif">
          3. Boarding
        </text>
        <text x="512" y="92" textAnchor="middle" fill="#4A5D73" fontSize="10.5" fontFamily="IBM Plex Sans, sans-serif">
          After cabin &amp; fuel
        </text>

        <path d="M572 78 H602" stroke="#8FA2B6" strokeWidth="1.4" fill="none" />

        {/* Stage 4: Push-back with illustrative aircraft icon */}
        <rect x="602" y="46" width="140" height="64" rx="5" fill="#FCEBEE" stroke="#B5353F" strokeWidth="1.25" />
        <path
          d="M658 64 L668 64 L675 56 L679 56 L675 64 L684 64 L687 60 L690 60 L688 65.5 L690 71 L687 71 L684 67 L675 67 L679 75 L675 75 L668 67 L658 67 Z"
          fill="#172C42"
        />
        <text x="672" y="90" textAnchor="middle" fill="#132334" fontSize="12" fontWeight="600" fontFamily="IBM Plex Sans, sans-serif">
          4. Push-back
        </text>
        <text x="672" y="104" textAnchor="middle" fill="#B5353F" fontSize="10.5" fontFamily="IBM Plex Sans, sans-serif">
          Departure target check
        </text>
      </svg>
    </figure>
  );
}
