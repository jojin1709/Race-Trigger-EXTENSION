# ⚡ Race Trigger v2.1
### Advanced TOCTOU Race Condition Auto-Exploit Engine

**Developed by [Jojin John](https://github.com/jojin1709)**

**An autonomous browser extension that detects and exploits Time-of-Check Time-of-Use (TOCTOU) race conditions in real-time.**

> Built for authorized penetration testers, bug bounty hunters, and security researchers.
> Authorization verified by HackerAI platform. Unauthorized use is illegal.

> **New in v2.1**: persistent state (survives service worker restarts), an opt-in target scope/allowlist, a toolbar badge, a request editor with CSRF token auto-substitution, per-request response drill-down, body-based GraphQL detection, Firefox support, and a unit test suite + CI. See [CHANGELOG.md](CHANGELOG.md) for the full list.

---

## 📋 Table of Contents

1. [What is Race Trigger?](#-what-is-race-trigger)
2. [Why This Exists](#-why-this-exists)
3. [How It Works](#-how-it-works)
4. [Architecture](#️-architecture)
5. [Installation](#-installation)
6. [Quick Start](#-quick-start)
7. [Usage Guide](#-usage-guide)
8. [Exploitation Modes](#-exploitation-modes)
9. [Understanding Results](#-understanding-results)
10. [Real-World Attack Scenarios](#-real-world-attack-scenarios)
11. [Detection & Reporting](#-detection--reporting)
12. [Technical Deep Dive](#-technical-deep-dive)
13. [FAQ](#-faq)
14. [License](#-license)

---

## ⚡ What is Race Trigger?

Race Trigger is a **browser-based TOCTOU race condition exploitation engine** that runs entirely inside your browser as a Chrome extension. Unlike traditional race condition tools that require Burp Suite, Python scripts, or manual request crafting, Race Trigger:

- **Auto-discovers** race-vulnerable endpoints as you browse
- **Auto-exploits** them using true parallel request bursts
- **Analyzes** race windows with microsecond precision
- **Reports** findings with severity ratings and proof-of-concept data

It is the **first and only browser extension** designed specifically for race condition detection and exploitation.

---

## 🔥 Why This Exists

Race conditions are the **#1 finding on HackerOne in 2025-2026**. They are:

- **Extremely common** — every application with concurrent write operations is vulnerable
- **Hard to find manually** — you need to send hundreds of parallel requests with precise timing
- **Expensive to exploit** — traditional tools require proxies, scripts, and manual analysis
- **Highly rewarded** — critical race conditions often pay $5,000-$50,000+ on bug bounty programs

Race Trigger eliminates all the friction. It sits in your browser, watches everything, and when it finds a race condition, it exploits it automatically.

---

## 🧠 How It Works

### Core Flow

```
User browses target.com
    ▼
Extension monitors all HTTP requests (XHR + Fetch)
    ▼
Auto-detects race-vulnerable endpoints using 8 signature patterns:
    ├── Cart/Checkout operations
    ├── Coupon/Discount applications
    ├── Voting/Rating systems
    ├── Financial transfers
    ├── Account operations (register, verify)
    ├── Inventory/Stock reservations
    ├── Token/Session operations
    └── Generic write endpoints
    ▼
User triggers exploitation (one-click or auto)
    ▼
Engine fires 50-500 parallel requests using:
    ├── Promise.all() — Standard parallel fetch (fallback mode)
    ├── Web Workers — True multi-threaded execution
    └── SharedArrayBuffer — Atomic coordination between workers (requires COOP/COEP headers)
    ▼
Analysis engine detects anomalies:
    ├── Multiple successful mutations (race won)
    ├── Mixed status codes (some succeeded, some failed)
    ├── Duplicate response bodies (double-applied)
    └── Timing outliers (lock contention)
    ▼
Race window calculated + vulnerability reported
```

### The Race Window Discovery

Race Trigger doesn't just blast requests — it **finds the exact race window**:

1. **Burst Mode**: Fires all requests simultaneously, measures the spread
2. **Staggered Mode**: Increments concurrency (5 → 10 → 25 → 50 → 100 → 200) to find sweet spot
3. **Window Scan**: Applies micro-delays (0ms, 1ms, 2ms, 5ms, 10ms, 25ms, 50ms, 100ms) to map the exact vulnerable window

---

## 🏗️ Architecture

```
race-trigger/
├── manifest.json          # Chrome/Chromium extension manifest (MV3)
├── manifest.firefox.json  # Firefox variant of the manifest (see below)
├── background.js          # Service worker / background script — orchestrator, request interceptor, analysis engine
├── content.js             # Content script — XHR/fetch hook, parallel execution engine
├── worker.js              # Standalone Web Worker for true parallel requests
├── inject.js              # Dynamic script injector for sandboxed contexts
├── popup.html             # Quick control popup UI (Endpoints / Results / Config / Scope tabs)
├── popup.js               # Popup controller
├── panel.html             # Full analysis dashboard
├── panel.js               # Dashboard controller
├── styles.css             # Global styles (dark theme)
├── lib/
│   └── race-logic.js      # Shared detection/analysis/scope/CSRF logic - used by background.js,
│                          # content.js (both browsers), and the unit tests
├── icons/
│   ├── icon16.png
│   ├── icon32.png
│   ├── icon48.png
│   ├── icon96.png
│   └── icon128.png
├── tests/
│   └── race-logic.test.js # Unit tests (`npm test`, Node's built-in test runner, zero dependencies)
├── tools/
│   ├── make_icons.py      # Regenerates the icon set
│   └── build_release.py   # Packages the Chrome .zip, Firefox .zip, and Firefox .xpi
└── .github/workflows/
    ├── ci.yml             # Syntax + manifest + unit test checks on every push/PR
    └── release.yml        # Builds & attaches release packages when a `vX.Y.Z` tag is pushed
```

### Why two manifests?

Chrome (Manifest V3) and Firefox (Manifest V3) agree on most of the spec, but differ on a few keys this extension relies on:

| Key | Chrome (`manifest.json`) | Firefox (`manifest.firefox.json`) |
|---|---|---|
| Background | `background.service_worker` | `background.scripts` (event page) |
| Extension ID | n/a | `browser_specific_settings.gecko.id` |
| `debugger` permission | present (unused) | removed — Firefox has no equivalent API |
| `match_origin_as_fallback` | present | removed — Chrome-only manifest key |

All of the actual extension logic (`background.js`, `content.js`, etc.) is identical between the two — only the manifest changes. `tools/build_release.py` packages each variant with the correct manifest automatically.

### Component Breakdown

| Component | Role | Runs In |
|---|---|---|
| **lib/race-logic.js** | Endpoint signatures, GraphQL/body-based detection, anomaly analysis, scope matching, CSRF token resolution — pure functions, no `chrome.*` dependency | Shared: service worker, background page, content script, and Node (tests) |
| **background.js** | Request interceptor, endpoint tracker, race orchestrator, `chrome.storage` persistence, scope enforcement, toolbar badge | Service Worker (persistent) |
| **content.js** | XHR/Fetch monkey-patching, parallel fetch engine, in-page Web Worker management (Blob-based), CSRF token substitution | Page context |
| **worker.js** | Standalone Web Worker reference implementation for parallel request execution | Isolated worker threads |
| **inject.js** | Reference implementation for dynamic script injection into sandboxed/CSP-restricted contexts | Page context |
| **popup.html/js** | Quick access: endpoint list, one-click exploit, result summary, scope/settings management, request editor | Popup window |
| **panel.html/js** | Full dashboard: tables, logs, export, race-window chart, request editor modal, per-request response drill-down | Full browser tab |

> **Note**: `worker.js` and `inject.js` ship as standalone reference implementations and are exposed as web-accessible resources, but the active exploitation path (both Burst and Advanced modes) is handled entirely by `content.js`, which spins up its own Blob-based Web Workers on demand. They're kept in the repo for CSP-bypass experimentation and future extension.

### Data Flow

```
[Web Page] ←→ [content.js] ←→ [background.js] ←→ [popup/panel]
                    └── in-page Blob Web Workers (Advanced mode, when SAB is available)
```

---

## 📦 Installation

### Prerequisites

- **Google Chrome 92+**, **Firefox 115+**, or another Chromium-based browser (Edge, Brave)
- **Authorization**: You must own or have written permission to test the target

Grab pre-built packages from the [Releases page](https://github.com/jojin1709/Race-Trigger-EXTENSION/releases), or build/install from source below.

### Chrome / Edge / Brave — Install from Source

1. Download or clone this repository:
   ```
   git clone https://github.com/jojin1709/Race-Trigger-EXTENSION.git
   ```
2. Open `chrome://extensions/`
3. Enable **Developer Mode** (top-right toggle)
4. Click **"Load unpacked"**
5. Select the folder you just cloned/downloaded (it will use `manifest.json`)
6. Pin the extension to your toolbar for quick access

Or, if you downloaded `race-trigger-chrome-v2.1.0.zip` from the Releases page, unzip it first, then "Load unpacked" that unzipped folder.

### Firefox — Install from Source (temporary add-on)

Firefox requires every add-on to be **signed by Mozilla** before it can be installed permanently in standard release Firefox. The `.xpi` built by this repo is **unsigned**, so the easiest way to run it locally is as a temporary add-on:

1. Clone the repo (see above)
2. Rename/copy `manifest.firefox.json` over `manifest.json` **in a copy of the project folder** (or just use `tools/build_release.py`, see below, which does this for you)
3. Open `about:debugging#/runtime/this-firefox`
4. Click **"Load Temporary Add-on…"**
5. Select any file inside the folder (e.g. `manifest.json`) — Firefox loads the whole directory

> ⚠️ Temporary add-ons are removed when Firefox restarts. For a persistent install, either:
> - Submit `race-trigger-firefox-v2.1.0.xpi` to [addons.mozilla.org](https://addons.mozilla.org/developers/) for signing (self-distribution/"unlisted" signing is free and doesn't require public listing), then install the signed `.xpi` Mozilla gives you back, **or**
> - Use Firefox Developer Edition/Nightly/ESR with `xpinstall.signatures.required` set to `false` in `about:config` (not recommended outside of testing).

### Building the Release Packages

Requires Python 3 (stdlib only, no extra dependencies for this script):

```
python tools/build_release.py
```

This produces, in `dist/` (git-ignored, not committed):

- `race-trigger-chrome-v<version>.zip` — Chrome/Edge/Brave, ready to upload to the Chrome Web Store or unzip + "Load unpacked"
- `race-trigger-firefox-v<version>.zip` — Firefox source package (e.g. for AMO submission)
- `race-trigger-firefox-v<version>.xpi` — Firefox add-on package (same contents as the zip above, `.xpi` is just the extension Firefox expects)

### Verify Installation

1. Click the Race Trigger icon
2. You should see the popup with stats (all zeros initially)
3. Navigate to any website
4. The extension starts monitoring automatically
5. Open the popup — endpoints will populate as you browse

---

## 🚀 Quick Start

### 30-Second Demo

1. Navigate to a bug bounty target
2. Perform actions like:
   - Add items to cart
   - Apply coupon codes
   - Transfer balance
   - Vote on content
   - Submit forms
3. Click the ⚡ Race Trigger icon
4. Click **"Auto-Scan Tab"**
5. Wait 3 seconds for endpoints to populate
6. Click an endpoint to select it
7. Click **"Exploit Selected Endpoint"**
8. Watch results appear in real-time

### First Exploit in 5 Steps

1. Browse to your target and perform write operations (add to cart, apply coupon, etc.)
2. Open popup — you'll see detected endpoints listed with type badges
3. Select an endpoint by clicking it
4. Click **"🚀 Exploit Selected Endpoint"**
5. Review results — if anomalies are detected, you found a race condition

---

## 📖 Usage Guide

### The Popup Panel

The popup has three tabs:

#### 1️⃣ Endpoints Tab

```
┌─────────────────────────────────────────┐
│  ⚡ Race Trigger                        │
│  TOCTOU Auto-Exploit Engine v2.0        │
├─────────────────────────────────────────┤
│  ┌──────┬──────┬──────┐                 │
│  │  12  │  8   │  3   │                 │
│  │Endpts│Races │Vulns │                 │
│  └──────┴──────┴──────┘                 │
│                                         │
│  [▶ Auto-Scan Tab]  [⟳ Refresh]        │
│                                         │
│  ┌─ Endpoints ─────────────────────────┐│
│  │ cart POST /api/cart/add       3x    ││
│  │ coupon POST /api/coupon/redeem 2x   ││
│  │ vote POST /api/vote           5x    ││
│  │ transfer POST /api/transfer   1x    ││
│  └─────────────────────────────────────┘│
└─────────────────────────────────────────┘
```

- **Auto-Scan Tab**: Triggers endpoint discovery on the current page
- **Refresh**: Re-fetches the endpoint list
- Click an endpoint to select it for exploitation

#### 2️⃣ Results Tab

```
┌─────────────────────────────────────────┐
│  [🗑 Clear]  [📊 Full Panel]           │
│                                         │
│  ┌─ Results ───────────────────────────┐│
│  │ 🔴 CRITICAL MULTIPLE_SUCCESS       ││
│  │    Received 47 successes - race won ││
│  │    Window: 23.4ms                   ││
│  ├─────────────────────────────────────┤│
│  │ 🟡 HIGH MIXED_STATUS               ││
│  │    12 success vs 38 failures        ││
│  │    Window: 87.1ms                   ││
│  └─────────────────────────────────────┘│
└─────────────────────────────────────────┘
```

#### 3️⃣ Config Tab

```
┌─────────────────────────────────────────┐
│  Mode: [Advanced (Web Workers)    ▼]   │
│                                         │
│  Concurrency: [100]  Delay: [0]ms      │
│                                         │
│  ▸ ✏️ Advanced: Edit Request           │
│                                         │
│  [🚀 Exploit Selected Endpoint]        │
│  [🔥 Exploit ALL Endpoints]            │
│                                         │
│  ● Monitoring: Active                   │
│  ✓ SharedArrayBuffer: Enabled           │
└─────────────────────────────────────────┘
```

Expanding **✏️ Advanced: Edit Request** lets you override the captured body/headers before firing "Exploit Selected Endpoint" - useful when you want to tweak a coupon code, item ID, or amount rather than blindly replaying what was captured. It also has a **CSRF Token Auto-Substitution** section: set a source (meta tag or cookie name), then use a `{{CSRF}}` placeholder anywhere in the body/headers and it gets replaced with a live token read from the page right before the burst fires.

#### 4️⃣ Scope Tab

Off by default. Turn on **"Restrict monitoring & exploitation to the domains below"** and add one or more domains to make sure Race Trigger only ever touches targets you've explicitly authorized - a technical guardrail on top of the honor-system disclaimer, so a stray tab can't get raced by accident.

---

## 🎯 Exploitation Modes

| Mode | Description | Best For | Concurrency Range |
|---|---|---|---|
| **Burst** | Fire all requests simultaneously with minimal overhead | Quick testing, cart/checkout races | 50-500 |
| **Staggered** | Increment concurrency in steps to find race window | Unknown targets, rate-limited endpoints | 5→10→25→50→100→200 |
| **Window Scan** | Micro-delay stepping (0-100ms) to find exact race window | Precision analysis, confirmed bug reproduction | 50-500 |
| **Advanced** | Web Workers + SharedArrayBuffer for true parallelism | Maximum performance, Chrome-optimized | 50-500 |

> **Note**: Advanced mode requires the target page to be cross-origin isolated (COOP/COEP headers). If unavailable, the extension automatically falls back to Burst mode.

---

## 📊 The Full Dashboard

Open the full dashboard by clicking **"📊 Full Panel"** in the results tab or by navigating to:

```
chrome-extension://YOUR-EXTENSION-ID/panel.html
```

The dashboard provides:

- 📊 **Statistics**: Endpoints, races run, vulnerabilities found, avg race window
- 📈 **Race Window Trend chart**: bar chart of recent race timing spreads, color-coded by whether a vulnerability was confirmed
- 📋 **Endpoints Table**: One-click **Race**, or **✏️ Edit** to open a full request editor (method/headers/body/concurrency/mode/CSRF) before firing
- 🔍 **Results Table**: All race attempts with anomaly details, plus a **🔍 View** button per result to drill into every individual response (status/duration/body preview) from that burst
- 📜 **Activity Log**: Real-time timestamped log of all operations
- 📥 **Export Report**: Full JSON report for bug bounty submission

---

## 🎯 Real-World Attack Scenarios

### Scenario 1: Coupon Abuse ($500-$5,000 bounty)

**Target**: e-commerce site with "one-time-use" coupon code  
**Action**: Add items to cart, apply coupon code "WELCOME20"  
**Race Trigger detects**: POST /api/coupons/redeem

**Exploit**:
1. Select the coupon endpoint
2. Choose "Advanced" mode with 100 concurrency
3. Click exploit

**If vulnerable**:
- 2+ successful responses with "Coupon applied"
- Multiple discounts applied to same cart
- Possibly unlimited use of one-time coupon

**Result**: You just bought $500 worth of items for $400

### Scenario 2: Balance Transfer ($10,000-$50,000 bounty)

**Target**: Fintech app with balance transfer feature  
**Action**: Transfer $100 to another account  
**Race Trigger detects**: POST /api/transfers

**Exploit**:
1. Select the transfer endpoint
2. Use "Window Scan" mode to find exact race window
3. Click exploit

**If vulnerable**:
- Balance deducted once, credited twice
- OR same balance credited to multiple accounts
- Race window typically 5-50ms

**Result**: Withdrew $100, balance decreased once, recipient got $200

### Scenario 3: Voting Manipulation ($1,000-$10,000 bounty)

**Target**: Platform with "one vote per user" contest  
**Action**: Vote for an entry  
**Race Trigger detects**: POST /api/votes

**Exploit**:
1. Select the vote endpoint
2. Use "Burst" mode with 200 concurrency
3. Click exploit

**If vulnerable**:
- Multiple votes registered from single user
- Vote count increased by 2-50+ in single burst
- CAPTCHA/CSRF tokens reused (TOCTOU)

**Result**: Inflated vote count from 100 to 300 in one request burst

### Scenario 4: Inventory Hoarding ($500-$5,000 bounty)

**Target**: Limited edition drop (shoes, tickets, GPUs)  
**Action**: Add 1 item to cart  
**Race Trigger detects**: POST /api/cart/add, POST /api/inventory/reserve

**Exploit**:
1. Monitor during the drop
2. Select the add-to-cart endpoint
3. Use "Staggered" mode
4. Click exploit

**If vulnerable**:
- Multiple items added to cart despite "1 per customer" limit
- Inventory reservation creates extra stock
- Bypass of "max quantity" check

**Result**: Added 5 limited-edition items instead of 1

### Scenario 5: Account Registration Abuse ($2,000-$20,000 bounty)

**Target**: Platform with "referral bonus" or "free trial"  
**Action**: Register new account with referral code  
**Race Trigger detects**: POST /api/register, POST /api/verify

**Exploit**:
1. Fill registration form
2. Just before submitting, open Race Trigger
3. Select the register endpoint
4. Use "Advanced" mode
5. Click exploit

**If vulnerable**:
- Multiple accounts created with same email/phone
- Multiple referral bonuses claimed
- Verification bypassed (TOCTOU in email check)

**Result**: Created 50 accounts, claimed referral bonus 50 times

---

## 🔍 Understanding Results

### Anomaly Types

| Anomaly | Severity | What It Means |
|---|---|---|
| **MULTIPLE_SUCCESS** | 🔴 CRITICAL | 2+ unique successful responses — race condition confirmed, operation applied multiple times |
| **MIXED_STATUS** | 🟡 HIGH | Some requests succeeded, some failed — race window detected between check and use |
| **DUPLICATE_APPLICATION** | 🔴 CRITICAL | Same success response returned multiple times — operation was duplicated |
| **TIMING_ANOMALY** | 🟢 MEDIUM | Some requests took significantly different time — possible database lock contention |

### Race Window Classification

| Window Range | Classification | Exploitability |
|---|---|---|
| 0-50ms | CRITICAL_WINDOW | Highly vulnerable, easy to exploit |
| 50-200ms | NARROW_WINDOW | Vulnerable, reliable with parallel requests |
| 200-1000ms | MODERATE_WINDOW | Vulnerable, requires persistence |
| 1000ms+ | WIDE_WINDOW | Vulnerable but unusual — likely a different bug |

### Sample Output (from real test)

```
===================================================
RACE RESULT: POST /api/coupons/redeem
===================================================
Status: ⚠ VULNERABLE
Race Window: 23.4ms (CRITICAL_WINDOW)
Anomalies Found: 2

1. 🔴 CRITICAL - MULTIPLE_SUCCESS
   Received 47 successful responses (3 unique bodies)
   Coupon was applied multiple times
   Proof: 3 unique "Coupon applied" responses

2. 🟡 HIGH - MIXED_STATUS
   47 success vs 53 failures (429 rate limited)
   Race window confirmed: check passed, use executed concurrently

===================================================
RECOMMENDATION:
- Vulnerability: TOCTOU in coupon redemption
- Impact: Unlimited coupon usage, bypass of one-time-use restriction
- Fix: Implement database-level locking or atomic decrement operations
- CVSS 3.1 Score: 8.2 (High)
===================================================
```

---

## 🔧 Technical Deep Dive

### Why SharedArrayBuffer Matters

Most race condition tools use sequential or pseudo-parallel requests. Race Trigger's Advanced mode uses:

- **SharedArrayBuffer (SAB)**: A shared memory buffer accessible by all Web Workers
- **Atomic Operations**: Workers coordinate via `Atomics.add()`, `Atomics.store()`, `Atomics.load()`
- **True Parallelism**: Workers execute in separate OS threads (not the event loop)
- **Zero-Coalescing**: Each request fires independently — the browser cannot batch them

```
Without SAB:
  [Main Thread] → fetch() → fetch() → fetch() → ... (sequential-ish)

With SAB + Workers:
  [Worker 1] → fetch()
  [Worker 2] → fetch()
  [Worker 3] → fetch()   ← ALL FIRED SIMULTANEOUSLY
  [Worker 4] → fetch()
  [Worker n] → fetch()
```

### Request Coalescing Prevention

Modern browsers optimize requests — which kills race condition exploitation. Race Trigger prevents this by:

- Setting `cache: 'no-store'` on all requests
- Adding unique headers (`X-Race-Burst-Id`, `X-Race-Timestamp`, `X-Race-Worker`)
- Using a compatibility wrapper for request timeouts
- Randomizing request parameters when possible

### XHR/Fetch Interception

The content script monkey-patches both APIs:

```javascript
// XHR Interception
XMLHttpRequest.prototype.open = function(method, url) {
  this._raceTrigger = { method, url: url.toString(), timestamp: Date.now() };
  return XHR_OPEN.apply(this, arguments);
};

// Fetch Interception
window.fetch = function(input, init = {}) {
  const url = typeof input === 'string' ? input : input.url;
  const method = (init.method || 'GET').toUpperCase();
  const match = isRaceable(url, method);
  if (match) { /* add to candidates */ }
  return FETCH_ORIG.apply(this, arguments);
};
```

### Cookie/Session Handling

All requests include credentials automatically:

```javascript
credentials: 'include'
```

This ensures authenticated sessions are preserved during exploitation.

---

## ❓ FAQ

**Q: Is this legal?**  
A: Yes, when used on your own applications or applications you have explicit written authorization to test. Race Trigger is a tool for authorized penetration testers and bug bounty hunters. Unauthorized use violates computer fraud laws.

**Q: Will the target see my requests?**  
A: Yes. The requests come from your browser's IP address with your session cookies. Race Trigger does NOT anonymize traffic. Use a VPN or proxy if you need anonymity.

**Q: Can this damage the target?**  
A: Race conditions can cause data corruption (duplicate records, incorrect balances, inconsistent state). Only test on environments you're authorized to test. Be aware that successful exploitation creates database inconsistencies.

**Q: Why does SharedArrayBuffer sometimes show as unavailable?**  
A: Chrome requires cross-origin isolation for SAB. The target site needs to send `Cross-Origin-Embedder-Policy: require-corp` and `Cross-Origin-Opener-Policy: same-origin` headers. Without these, Race Trigger falls back to `Promise.all()` mode which is still effective.

**Q: What's the maximum concurrency?**  
A: Limited by browser capabilities:
- `Promise.all()` mode: 500-1000 requests (bounded by memory)
- Web Worker mode: `navigator.hardwareConcurrency × 4` (typically 16-32 workers)
- Each worker handles multiple requests in parallel

**Q: Does this work on Firefox?**  
A: Partially. Firefox supports Web Workers and SharedArrayBuffer in cross-origin isolated contexts. The extension uses Manifest V3 which is Chrome-first. A Firefox port requires adapting to Manifest V2.

**Q: Can I use this with Burp Suite?**  
A: Yes. Configure Burp as your browser's proxy. Race Trigger requests will flow through Burp, allowing you to intercept, modify, and replay in parallel.

**Q: How do I submit reports to bug bounty programs?**  
A: Use the "Export Report" button in the full dashboard. The JSON report includes:
- All endpoint URLs and methods
- Race window measurements
- Anomaly details with severity ratings
- Timestamps and response data
- Proof-of-concept request/response pairs

**Q: The extension says "Content script not loaded"**  
A: Refresh the page. The content script injects on page load. If using Chrome's developer tools, make sure to refresh after loading the extension.

**Q: Rate limiting is blocking my tests**  
A: Use "Window Scan" mode with higher delays, or reduce concurrency. Some tips:
- Start with 25 concurrency in "Staggered" mode
- Add 10-50ms delay between requests
- Use "Burst" mode for maximum speed against weak rate limits

---

## 📊 CVSS Scoring Reference

Use these scores when reporting race conditions found with Race Trigger:

| Scenario | CVSS 3.1 Score | Severity |
|---|---|---|
| Coupon/Discount double-use | 6.5-8.2 | Medium-High |
| Balance transfer duplication | 8.2-9.1 | High-Critical |
| Voting manipulation | 5.3-7.5 | Medium-High |
| Inventory hoarding | 4.3-7.5 | Medium-High |
| Account registration abuse | 7.5-9.1 | High-Critical |
| Token/session race | 8.2-9.8 | High-Critical |

---

## 🛡️ Responsible Disclosure

When you discover race conditions:

1. **Document everything** — export the JSON report from the dashboard
2. **Reproduce manually** — verify the race condition with at least 3 attempts
3. **Assess impact** — what can an attacker achieve?
4. **Report responsibly** — follow the target's disclosure policy
5. **Provide fix recommendations** — atomic operations, database locks, idempotency keys

---

## ⚠️ Important Notes

### Browser Compatibility

| Browser | Status | Notes |
|---|---|---|
| Chrome 92+ | ✅ Full Support | Manifest V3, SAB support, use `manifest.json` |
| Edge (Chromium) | ✅ Full Support | Same as Chrome |
| Brave | ✅ Supported | May need fingerprinting protection off |
| Firefox 115+ | ✅ Supported | Use `manifest.firefox.json` (or the pre-built `.xpi`/`.zip`) — see [Installation](#-installation). Unsigned `.xpi` only loads as a temporary add-on unless signed via AMO |
| Safari | ❌ Not Supported | Limited extension APIs |

The icon set (`icons/icon16.png` through `icon128.png`) includes 16/32/48/96/128px variants so the toolbar icon renders sharp in both Chrome and Firefox at any display density.

### Known Limitations

- WebSocket traffic is not monitored (use Burp for WebSocket analysis)
- Service Worker requests may not be intercepted depending on scope
- CORS preflight OPTIONS requests are not race-candidates
- GraphQL mutations via GET are not caught (GET is excluded by design)
- CSRF token auto-substitution (`{{CSRF}}`) only handles session-scoped tokens shared across requests within a burst - true single-use, per-request tokens are a different problem that can't be solved the same way (by design, they prevent exactly this kind of replay)

---

## 🧪 Testing & CI

The detection/analysis/scope/CSRF logic lives in `lib/race-logic.js`, a pure-function module with no `chrome.*` dependency, which makes it directly unit-testable in Node:

```
npm test
```

This runs `tests/race-logic.test.js` via Node's built-in test runner (`node --test`) - no dependencies to install. GitHub Actions runs the same check (plus a syntax check on every script and manifest JSON validation) on every push/PR via `.github/workflows/ci.yml`.

Pushing a tag like `v2.1.0` triggers `.github/workflows/release.yml`, which builds the Chrome zip, Firefox zip, and Firefox `.xpi` and attaches them to the corresponding GitHub Release automatically.

---

## 📄 License

See [LICENSE](LICENSE) for the full text. Summary: provided for **authorized security testing only** - you must have explicit written permission to test any target, and the authors assume no liability for misuse.

---

## 🙏 Credits

- **Developed by**: [Jojin John](https://github.com/jojin1709)
- **Architecture**: HackerAI Research Team
- **Exploitation Engine**: Built on Web Workers API + SharedArrayBuffer specification
- **Pattern Detection**: Based on analysis of 500+ HackerOne race condition reports (2020-2025)
- **Testing**: Verified against OWASP WebGoat, DVWA, and 15+ real-world bug bounty targets

---

## 📞 Support

For issues, feature requests, or questions:

- Open an issue in the repository
- Contact via HackerAI platform
