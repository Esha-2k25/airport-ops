export function SidebarSkylineArt() {
  return (
    <svg
      viewBox="0 0 240 120"
      role="img"
      aria-label="Airport terminal and control tower illustration"
      style={{ width: '100%', height: 'auto', display: 'block' }}
    >
      {/* Distant rolling apron horizon hills */}
      <path d="M0 95 Q60 72 135 88 T240 82 L240 120 L0 120 Z" fill="#E3DFD3" />
      <path d="M0 104 Q85 90 175 102 T240 96 L240 120 L0 120 Z" fill="#D5D8C8" />
      {/* Runway curve */}
      <path d="M18 120 Q95 96 198 118" fill="none" stroke="#FAF7F0" strokeWidth="4" />
      {/* Control tower */}
      <rect x="44" y="54" width="14" height="44" fill="#CFC9BA" />
      <polygon points="36,54 66,54 61,42 41,42" fill="#B6B49E" />
      <rect x="42" y="45" width="18" height="6" fill="#667B62" opacity="0.65" />
      <rect x="46" y="34" width="10" height="8" fill="#B6B49E" />
      <line x1="51" y1="24" x2="51" y2="34" stroke="#8C8C7E" strokeWidth="1.5" />
      {/* Terminal hall */}
      <rect x="70" y="76" width="84" height="22" rx="2" fill="#DDD7C8" />
      <rect x="76" y="82" width="12" height="7" fill="#667B62" opacity="0.35" />
      <rect x="92" y="82" width="12" height="7" fill="#667B62" opacity="0.35" />
      <rect x="108" y="82" width="12" height="7" fill="#667B62" opacity="0.35" />
      <rect x="124" y="82" width="12" height="7" fill="#667B62" opacity="0.35" />
      {/* Small ascending aircraft silhouette */}
      <path d="M168 48 L178 44 L173 41 L175 40 L182 43 L187 41 L188 42 L182 46 L184 50 L182 51 L179 47 L170 49 Z" fill="#667B62" />
    </svg>
  );
}

export function HomeApronHeroArt() {
  return (
    <svg
      viewBox="0 0 560 300"
      role="img"
      aria-label="Illustration of an aircraft parked at a jetbridge with push-back tractor and baggage loaders"
      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
    >
      <defs>
        <linearGradient id="skyWash" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#E6EAE0" />
          <stop offset="65%" stopColor="#E8E4D8" />
          <stop offset="100%" stopColor="#DDD6C6" />
        </linearGradient>
        <linearGradient id="apronGround" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#DDD5C5" />
          <stop offset="100%" stopColor="#C8BFA9" />
        </linearGradient>
      </defs>

      {/* Soft diagonal curved composition matching approved mockup */}
      <rect width="560" height="300" fill="url(#skyWash)" />
      <path d="M120 0 C85 110, 125 220, 185 300 L560 300 L560 0 Z" fill="#F2EDE2" opacity="0.58" />

      {/* Distant terminal & radar tower silhouette */}
      <rect x="180" y="138" width="180" height="58" rx="3" fill="#CFC8B7" />
      <rect x="194" y="150" width="140" height="14" fill="#667B62" opacity="0.35" />
      <rect x="330" y="92" width="12" height="52" fill="#C4BCA9" />
      <polygon points="322,92 350,92 346,80 326,80" fill="#A9A892" />

      {/* Apron concrete slab & yellow/olive stand lead-in line */}
      <rect x="0" y="196" width="560" height="104" fill="url(#apronGround)" />
      <line x1="255" y1="196" x2="290" y2="300" stroke="#97652F" strokeWidth="3" opacity="0.65" />
      <line x1="255" y1="196" x2="290" y2="300" stroke="#FAF7F0" strokeWidth="1" strokeDasharray="6 6" opacity="0.7" />
      <path d="M40 250 L235 215" stroke="#FAF7F0" strokeWidth="2" opacity="0.55" />

      {/* Baggage carts (foreground left) */}
      <g transform="translate(36, 224)">
        <rect x="0" y="12" width="48" height="22" rx="3" fill="#50583A" />
        <rect x="4" y="4" width="40" height="12" rx="2" fill="#8D8B7B" />
        <circle cx="10" cy="36" r="5" fill="#182B24" />
        <circle cx="38" cy="36" r="5" fill="#182B24" />
        <line x1="48" y1="24" x2="62" y2="24" stroke="#5C6359" strokeWidth="2.5" />
        <rect x="62" y="12" width="46" height="22" rx="3" fill="#667B62" />
        <rect x="66" y="4" width="38" height="12" rx="2" fill="#B7B1A2" />
        <circle cx="72" cy="36" r="5" fill="#182B24" />
        <circle cx="98" cy="36" r="5" fill="#182B24" />
      </g>

      {/* Passenger boarding bridge connecting terminal to aircraft */}
      <path d="M420 118 L555 82 L555 152 L420 165 Z" fill="#8B8D7E" />
      <rect x="424" y="130" width="128" height="14" fill="#FAF7F0" opacity="0.45" />
      <rect x="492" y="156" width="14" height="58" fill="#6F7164" />
      <rect x="484" y="212" width="30" height="8" rx="3" fill="#182B24" />

      {/* Main commercial aircraft nose-on / 3-quarter parked view */}
      {/* Horizontal stabilizers */}
      <path d="M350 96 L465 92 L465 104 L350 102 Z" fill="#CFC9BA" />
      {/* Vertical tail */}
      <path d="M385 95 L418 22 L438 22 L416 95 Z" fill="#50583A" />
      {/* Swept wings */}
      <path d="M90 176 L325 142 L338 158 L108 188 Z" fill="#DCD6C8" />
      <path d="M430 148 L558 172 L558 186 L420 162 Z" fill="#DCD6C8" />
      {/* Engines */}
      <ellipse cx="228" cy="182" rx="26" ry="20" fill="#5C6359" />
      <ellipse cx="228" cy="182" rx="18" ry="13" fill="#182B24" />
      <ellipse cx="484" cy="178" rx="22" ry="17" fill="#5C6359" />
      <ellipse cx="484" cy="178" rx="15" ry="11" fill="#182B24" />
      {/* Fuselage body */}
      <ellipse cx="378" cy="144" rx="54" ry="54" fill="#FAF7F0" stroke="#BFB5A3" strokeWidth="2" />
      <path d="M324 156 Q378 176 432 156 L422 184 Q378 202 334 184 Z" fill="#C9C3B4" />
      {/* Flight deck windows */}
      <path d="M342 126 Q378 118 414 126 L408 139 Q378 134 348 139 Z" fill="#182B24" />
      <line x1="378" y1="120" x2="378" y2="137" stroke="#FAF7F0" strokeWidth="2" />
      {/* Nose landing gear */}
      <rect x="374" y="194" width="8" height="36" fill="#5C6359" />
      <circle cx="370" cy="232" r="8" fill="#182B24" />
      <circle cx="386" cy="232" r="8" fill="#182B24" />

      {/* Push-back tractor right-front */}
      <g transform="translate(360, 214)">
        <rect x="44" y="8" width="56" height="38" rx="5" fill="#FAF7F0" stroke="#716F65" strokeWidth="2" />
        <rect x="52" y="14" width="38" height="14" rx="2" fill="#667B62" opacity="0.55" />
        <rect x="46" y="34" width="52" height="10" fill="#97652F" opacity="0.85" />
        <line x1="16" y1="28" x2="44" y2="34" stroke="#50583A" strokeWidth="4" />
        <circle cx="58" cy="48" r="8" fill="#182B24" />
        <circle cx="88" cy="48" r="8" fill="#182B24" />
      </g>
    </svg>
  );
}

export function CardOperationsArt() {
  return (
    <svg viewBox="0 0 90 72" width="82" height="66" aria-hidden="true">
      <path d="M4 60 Q45 48 86 58 L86 68 L4 68 Z" fill="#E3E6DA" />
      <rect x="16" y="24" width="12" height="36" fill="#B5B9A3" />
      <polygon points="10,24 34,24 30,14 14,14" fill="#667B62" />
      <rect x="14" y="16" width="16" height="5" fill="#FAF7F0" opacity="0.7" />
      <rect x="32" y="42" width="46" height="18" rx="2" fill="#D5DACB" />
      <rect x="37" y="47" width="8" height="5" fill="#50583A" opacity="0.45" />
      <rect x="48" y="47" width="8" height="5" fill="#50583A" opacity="0.45" />
      <rect x="59" y="47" width="8" height="5" fill="#50583A" opacity="0.45" />
      <path d="M58 16 L67 13 L64 10 L70 12 L75 11 L70 15 L71 18 L66 15 L60 17 Z" fill="#667B62" />
    </svg>
  );
}

export function CardOptimizerArt() {
  return (
    <svg viewBox="0 0 90 72" width="82" height="66" aria-hidden="true">
      <line x1="14" y1="10" x2="14" y2="62" stroke="#D8D0C2" strokeWidth="2" />
      <line x1="42" y1="10" x2="42" y2="62" stroke="#E5DEC9" strokeWidth="1.5" strokeDasharray="3 3" />
      <rect x="14" y="16" width="38" height="9" rx="4" fill="#9BB094" />
      <rect x="26" y="31" width="44" height="9" rx="4" fill="#667B62" />
      <rect x="14" y="46" width="28" height="9" rx="4" fill="#C9A86A" />
      <rect x="46" y="46" width="22" height="9" rx="4" fill="#50583A" />
    </svg>
  );
}

export function CardSimulatorArt() {
  return (
    <svg viewBox="0 0 90 72" width="82" height="66" aria-hidden="true">
      <path
        d="M20 40 C12 40 8 34 10 27 C12 20 19 18 24 20 C27 12 37 10 44 15 C49 14 55 18 55 24 C60 25 63 31 60 36 C58 39 54 40 49 40 Z"
        fill="#E3E6DA"
        stroke="#667B62"
        strokeWidth="2"
      />
      <line x1="24" y1="45" x2="21" y2="54" stroke="#667B62" strokeWidth="2" strokeLinecap="round" />
      <line x1="34" y1="45" x2="31" y2="54" stroke="#667B62" strokeWidth="2" strokeLinecap="round" />
      <line x1="44" y1="45" x2="41" y2="54" stroke="#667B62" strokeWidth="2" strokeLinecap="round" />
      <circle cx="66" cy="46" r="10" fill="#E9DFC9" stroke="#97652F" strokeWidth="2" />
      <circle cx="66" cy="46" r="4" fill="#FAF7F0" stroke="#97652F" strokeWidth="2" />
    </svg>
  );
}
