# AirportOps Design Specification (Airport Wayfinding Signage)

## Visual Direction
Flat, high-contrast airport wayfinding signage design built for a first-time visitor with zero aviation or operations-research background.

- **Canvas background:** `#F6F5F1` (warm off-white matte)
- **Elevated / active strip:** `#FFFFFF` (flat, `box-shadow: none`)
- **Primary ink:** `#1B1F24` (WCAG AAA on `#F6F5F1`)
- **Secondary ink:** `#4B535E` (WCAG AA+ on `#F6F5F1`)
- **Divider hairline:** `1px solid #D9D5CA` (replaces boxed SaaS cards and shadows)
- **Single Accent:** `#0B4F8A` (deep aviation blue; hover `#083C6A`)
- **Semantic Status:**
  - Warning / Late indicator: `#C77700` (bars and graphical markers); dark amber `#8B4D00` for WCAG AA small text on `#F6F5F1`
  - Success / Completed: `#2F7D4F` (WCAG AA on `#F6F5F1`)
  - Error: `#B02A37` (used only for genuine actionable errors)

## Typography
- **Primary Font:** `Public Sans` (`@fontsource/public-sans`)
- **Body size:** `16px` (`1rem`, `line-height: 1.55`)
- **Page headline sentence:** `28px–32px` (`1.875rem`), weight `600`, tight tracking `-0.02em`
- **Tabular numerals:** Applied exclusively to time columns (`.time-col`) using `IBM Plex Mono` (`400`/`500`)

## Layout & Restraint
- **Top Bar Navigation:** Slim `60px` flat strip with left wordmark (`AirportOps`), 4 links (`Overview`, `Aircraft`, `Planner`, `Reports`), and right text link (`How this works`). No left sidebar, no notification bell, no counters.
- **No SaaS card grids, no boxed KPI rows, no colored pills per table row, and no drop shadows.**
- **One plain-language sentence max under each page title; zero banners or disclaimers outside `How this works`.**
- **Technical parameters, identifiers, and mathematical terms appear exclusively inside collapsed `<details>` (`Technical details`) blocks.**
