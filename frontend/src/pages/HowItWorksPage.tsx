export function HowItWorksPage() {
  return (
    <>
      <header className="page-head">
        <div>
          <h1 className="page-headline">How this works</h1>
          <p className="page-subtitle">
            Everything behind the schedules, assumptions, simulation limits, and public airport datasets used here.
          </p>
        </div>
      </header>

      <section className="section-block">
        <h2 className="section-title">1. How plans are built before work starts</h2>
        <p style={{ margin: 0 }}>
          Every arriving aircraft requires a sequence of ground steps — passenger exit, baggage unloading and loading,
          cabin cleaning, catering, refuelling, potable water, toilet servicing, passenger boarding, and push-back. Each
          provider operates its own teams and vehicles, and two providers cannot share equipment.
        </p>
        <p style={{ margin: 0 }}>
          The planner compares a simple first-come ordering rule against mathematical constraint optimization (Google
          OR-Tools) to find a conflict-free order that minimizes combined departure late minutes. All plans are
          prepared before servicing begins; live replanning for steps already underway is not included.
        </p>
      </section>

      <section className="section-block">
        <h2 className="section-title">2. Assumptions and limits</h2>
        <ul style={{ margin: 0, paddingLeft: '22px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <li>
            <strong>Equipment counts are assumptions:</strong> Starting team sizes (such as 3 baggage loaders, 2 cleaning
            crews, 2 catering trucks, 2 fuel vehicles, 1 water truck, 1 toilet truck, and 2 push-back tractors per
            provider) are planning assumptions rather than live vehicle counts at a specific airport.
          </li>
          <li>
            <strong>Some targets are physically impossible:</strong> In the default 65-aircraft schedule, 23 aircraft
            already need more servicing minutes than the gap between their arrival and scheduled departure target (390
            minutes combined), even if equipment were unlimited. Delays beyond that come from sharing equipment.
          </li>
          <li>
            <strong>Delay risk is simulated, not predicted:</strong> Delay risk runs 500 trials with randomized arrival
            shifts and step durations using the fast standard ordering rule. Each simulated trial plans knowing that
            trial’s actual durations. Travel time variations between stands and vehicle refilling trips are excluded, and
            no machine-learning models are used.
          </li>
        </ul>
      </section>

      <section className="section-block">
        <h2 className="section-title">3. Glossary</h2>
        <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: '220px minmax(0, 1fr)', rowGap: '12px', columnGap: '20px' }}>
          <dt style={{ fontWeight: 600 }}>Target departure</dt>
          <dd style={{ margin: 0, color: 'var(--text-secondary)' }}>
            Scheduled minute when push-back should begin so the flight leaves on time.
          </dd>

          <dt style={{ fontWeight: 600 }}>Combined late minutes</dt>
          <dd style={{ margin: 0, color: 'var(--text-secondary)' }}>
            Sum of minutes past target departure across all 65 aircraft (zero for flights leaving on or before target).
          </dd>

          <dt style={{ fontWeight: 600 }}>Expected extra minutes</dt>
          <dd style={{ margin: 0, color: 'var(--text-secondary)' }}>
            Additional average late minutes caused when arrivals and ground steps vary compared to fixed durations.
          </dd>

          <dt style={{ fontWeight: 600 }}>Service provider</dt>
          <dd style={{ margin: 0, color: 'var(--text-secondary)' }}>
            An independent ground-handling company (Providers 1–5) managing its own vehicles and crews.
          </dd>
        </dl>
      </section>

      <section className="section-block">
        <h2 className="section-title">4. Data sources</h2>
        <p style={{ margin: 0 }}>
          <strong>Ground-servicing schedules:</strong> Constructed 65-arrival, 5-provider turnaround instances from{' '}
          <code>spadrona/airport_ground_handling_dataset</code> (Apache-2.0 License) using relative integer minutes.
        </p>
        <p style={{ margin: 0 }}>
          <strong>Typical turnaround times (Reports page):</strong> Derived separately from the JATM 20-stand turnaround
          dataset on Mendeley Data (<code>k627wh2ydg/1</code>, CC BY 4.0, 7,122 observed flights). It is displayed purely
          as separate airport reference context and never changes the 65-aircraft schedule.
        </p>
      </section>
    </>
  );
}
