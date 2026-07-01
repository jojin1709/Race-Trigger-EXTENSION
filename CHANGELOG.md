# Changelog

All notable changes to Race Trigger are documented here.

## [2.1.0]

### Added

- **State persistence** — detected endpoints, race results, and monitoring
  state are now saved to `chrome.storage.local` and restored on startup, so
  they survive the MV3 service worker being killed after ~30s of
  inactivity (previously everything was lost silently).
- **Target scope / allowlist** — an opt-in "Scope" tab in the popup lets you
  restrict monitoring and exploitation to an explicit list of domains.
  Off by default so existing behavior is unchanged unless you turn it on.
- **Confirmation dialog** before "Exploit ALL Endpoints", showing the total
  number of requests that will be fired.
- **Toolbar badge** showing the number of detected endpoints for the
  current tab.
- **Request editor** — edit an endpoint's body/headers before firing a race
  (popup: "Advanced" section in the Config tab; dashboard: "✏️ Edit" button
  per endpoint), instead of being stuck replaying exactly what was captured.
- **CSRF token auto-substitution** — use a `{{CSRF}}` placeholder in the
  body/headers, resolved from a meta tag or cookie right before each burst.
  Handles session-scoped tokens shared across requests; true single-use
  tokens are a fundamentally different problem this doesn't attempt to solve.
- **Per-request drill-down** — a "🔍 View" button on each race result opens
  a table of every individual response (status/duration/body preview) from
  that burst, instead of only showing aggregate anomalies.
- **Body-based GraphQL mutation detection** — catches mutations sent through
  a single generic endpoint (e.g. `/graphql` or `/api`) by inspecting the
  JSON body for a `mutation` operation, not just URL pattern matching.
- **Settings persistence** — popup mode/concurrency/delay/CSRF preferences
  are remembered between popup opens.
- **Firefox support** — new `manifest.firefox.json`, `.xpi`/`.zip` packaging
  via `tools/build_release.py`.
- **Redesigned icon set** (16/32/48/96/128px) and a polished popup/dashboard
  UI, including a working race-window trend chart.
- Shared `lib/race-logic.js` module (detection signatures, anomaly
  detection, scope checks, CSRF resolution) used by both the background
  script and content script in both browsers, plus a unit test suite
  (`npm test`) and CI/release GitHub Actions workflows.

### Fixed

- Exploit requests now correctly replay the endpoint's originally captured
  body/content-type instead of sending an empty payload.
- "Advanced" (Web Worker) mode results are now saved and shown in the
  results list/dashboard (previously discarded).
- `race_result` / `race_candidate_detected` now reach the popup/dashboard
  via `chrome.runtime.sendMessage`, not just the page's content script.
- HTML-escaping added for all untrusted, page-derived data rendered in the
  popup/dashboard (endpoint URLs, anomaly details, response bodies).
- A benign `SharedArrayBuffer` fallback message no longer logs as
  `console.warn` (which Chrome surfaces as an "Error" in
  `chrome://extensions`, making a working extension look broken).

## [2.0.0]

Initial public release: auto-detection of race-candidate endpoints via
`webRequest`, Burst/Staggered/Window-Scan/Advanced exploitation modes,
anomaly detection, popup + full dashboard UI.
