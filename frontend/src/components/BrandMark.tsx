import { Plane } from 'lucide-react';

export function BrandMark() {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
      <div
        style={{
          width: '36px',
          height: '36px',
          borderRadius: '10px',
          background: '#FCEEC5',
          border: '1.5px solid #252A26',
          boxShadow: '2px 2px 0 #252A26',
          color: '#252A26',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <Plane size={19} strokeWidth={2.2} />
      </div>
      <div>
        <div className="ops-brand-title">AirportOps</div>
        <div className="ops-brand-sub">Ground Operations</div>
      </div>
    </div>
  );
}
