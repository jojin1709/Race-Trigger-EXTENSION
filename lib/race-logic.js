// ============================================================
// Race Trigger v2.1 - Shared Detection & Analysis Logic
//
// This file has no dependency on chrome.*/browser.* APIs so it can be
// loaded in three different environments without changes:
//
//   1. Chrome's MV3 service worker, via `importScripts("lib/race-logic.js")`
//      at the top of background.js (Chrome only allows a single
//      background.js entry point, so it has to pull this in itself).
//   2. Firefox's MV3 background page, listed *before* background.js in
//      manifest.firefox.json's `background.scripts` array - both files
//      share one global scope there, so no importScripts() is needed (and
//      wouldn't exist in that context anyway).
//   3. Content scripts, listed before content.js in both manifests'
//      `content_scripts[].js` array - same shared-scope mechanism as #2.
//   4. Plain Node.js via require(), for the unit tests in tests/.
// ============================================================

// --- Racable endpoint patterns ---
const RACE_SIGNATURES = [
  // Cart / checkout
  {
    pattern: /cart|checkout|add.?to.?cart|remove.?from.?cart|update.?cart/i,
    type: "cart",
    method: ["POST", "PUT", "DELETE"],
  },
  // Coupon / discount
  {
    pattern: /coupon|discount|promo|voucher|gift.?card|redeem|apply.?code/i,
    type: "coupon",
    method: ["POST", "PUT"],
  },
  // Voting / rating
  {
    pattern: /vote|rating|review|like|dislike|upvote|downvote|star/i,
    type: "vote",
    method: ["POST", "PUT"],
  },
  // Transfers / balance
  {
    pattern: /transfer|withdraw|deposit|balance|credit|debit|payment|pay|tip/i,
    type: "financial",
    method: ["POST", "PUT", "PATCH"],
  },
  // Account operations
  {
    pattern:
      /register|signup|create.?account|verify|email.?change|password.?reset/i,
    type: "auth",
    method: ["POST"],
  },
  // Inventory / stock
  {
    pattern: /inventory|stock|reserve|allocate|claim|grab|purchase|buy/i,
    type: "inventory",
    method: ["POST", "PUT"],
  },
  // Session / tokens
  {
    pattern: /token|session|oauth|refresh|auth/i,
    type: "token",
    method: ["POST"],
  },
  // GraphQL endpoints (URL-based fallback; isGraphQLMutationBody() below is
  // the more precise, body-based check used first in isRaceCandidate()).
  {
    pattern: /graphql/i,
    type: "graphql",
    method: ["POST"],
  },
  // Generic write operations
  {
    pattern:
      /(update|set|add|create|delete|remove|edit|save|submit)\/(?!.*(?:profile|settings))/i,
    type: "generic",
    method: ["POST", "PUT", "PATCH", "DELETE"],
  },
];

// Decode a chrome.webRequest requestBody payload into a replayable string,
// since exploiting an endpoint requires resending its original body.
function decodeRequestBody(requestBody) {
  if (!requestBody) return null;

  if (requestBody.formData) {
    const params = new URLSearchParams();
    for (const [key, values] of Object.entries(requestBody.formData)) {
      for (const v of values) params.append(key, v);
    }
    return params.toString();
  }

  if (requestBody.raw && requestBody.raw.length) {
    try {
      const chunks = requestBody.raw
        .filter((part) => part.bytes)
        .map((part) => new Uint8Array(part.bytes));
      const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
      const combined = new Uint8Array(totalLen);
      let offset = 0;
      for (const c of chunks) {
        combined.set(c, offset);
        offset += c.length;
      }
      return new TextDecoder("utf-8").decode(combined);
    } catch (e) {
      return null;
    }
  }

  return null;
}

function guessContentType(bodyString) {
  if (!bodyString) return null;
  const trimmed = bodyString.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      JSON.parse(trimmed);
      return "application/json";
    } catch (e) {
      // not valid JSON, fall through
    }
  }
  return "application/x-www-form-urlencoded";
}

// Body-based GraphQL mutation detection: catches mutations sent through a
// generic endpoint name (e.g. `/api`) that a pure URL-pattern check would
// miss entirely, since GraphQL APIs are usually one single URL for
// everything.
function isGraphQLMutationBody(bodyString) {
  if (!bodyString) return false;
  try {
    const parsed = JSON.parse(bodyString);
    const candidates = Array.isArray(parsed) ? parsed : [parsed];
    return candidates.some((entry) => {
      if (!entry || typeof entry !== "object") return false;
      if (typeof entry.query === "string" && /^\s*mutation\b/i.test(entry.query)) {
        return true;
      }
      if (
        typeof entry.operationName === "string" &&
        /mutation/i.test(entry.operationName)
      ) {
        return true;
      }
      return false;
    });
  } catch (e) {
    return false;
  }
}

// `details` is `{ url, method, bodyString }`. `bodyString` is optional -
// callers that can't cheaply get a decoded body (e.g. content.js seeing a
// FormData/Blob XHR body) can omit it and just fall back to URL matching.
function isRaceCandidate(details) {
  const method = details && details.method;
  const url = details && details.url;
  if (!url || !method || method === "GET") return null;

  if (isGraphQLMutationBody(details.bodyString)) {
    return { type: "graphql", method: ["POST"], pattern: null };
  }

  for (const sig of RACE_SIGNATURES) {
    if (sig.pattern.test(url) && sig.method.includes(method)) {
      return sig;
    }
  }
  return null;
}

function analyzeRaceWindow(responses) {
  if (!responses || responses.length < 2) return null;

  const timestamps = responses
    .filter((r) => r.timestamp)
    .map((r) => r.timestamp)
    .sort((a, b) => a - b);

  if (timestamps.length < 2) return null;

  const minTime = timestamps[0];
  const maxTime = timestamps[timestamps.length - 1];
  const spread = maxTime - minTime;

  // Also look at server-side processing time differences
  const durations = responses
    .filter((r) => r.duration !== undefined)
    .map((r) => r.duration);

  // Return race window info
  return {
    totalSpread: spread,
    minTime: minTime,
    maxTime: maxTime,
    requestCount: responses.length,
    avgDuration: durations.length
      ? durations.reduce((a, b) => a + b, 0) / durations.length
      : null,
    analysis:
      spread < 50
        ? "CRITICAL_WINDOW"
        : spread < 200
          ? "NARROW_WINDOW"
          : spread < 1000
            ? "MODERATE_WINDOW"
            : "WIDE_WINDOW",
  };
}

function detectAnomalies(responses, endpoint) {
  const anomalies = [];

  // Group by status code
  const statusCounts = {};
  const bodyHashes = new Map();
  const successBodies = [];

  for (const resp of responses) {
    if (!resp) continue;

    const status = resp.status || 0;
    statusCounts[status] = (statusCounts[status] || 0) + 1;

    // Hash response body for dedup comparison
    if (resp.body) {
      const hash = simpleHash(resp.body);
      if (!bodyHashes.has(hash)) {
        bodyHashes.set(hash, []);
      }
      bodyHashes.get(hash).push(resp);
    }

    // Track 2xx responses
    if (status >= 200 && status < 300) {
      successBodies.push(resp);
    }
  }

  // Anomaly 1: Multiple successful mutations (race won)
  if (successBodies.length > 1) {
    // Check if we got multiple unique success responses
    const uniqueSuccesses = new Set(
      successBodies.map((r) =>
        simpleHash(JSON.stringify({ status: r.status, body: r.body })),
      ),
    );
    if (uniqueSuccesses.size >= 2) {
      anomalies.push({
        type: "MULTIPLE_SUCCESS",
        severity: "CRITICAL",
        detail: `Received ${successBodies.length} successful responses (${uniqueSuccesses.size} unique) - race condition confirmed`,
        count: successBodies.length,
        uniqueCount: uniqueSuccesses.size,
      });
    }
  }

  // Anomaly 2: Mixed status codes (some succeeded, some failed)
  const successCount =
    statusCounts[200] ||
    statusCounts[201] ||
    statusCounts[202] ||
    statusCounts[204] ||
    0;
  const failureCount =
    (statusCounts[400] || 0) +
    (statusCounts[409] || 0) +
    (statusCounts[429] || 0) +
    (statusCounts[500] || 0);

  if (successCount > 0 && failureCount > 0 && successCount < responses.length) {
    anomalies.push({
      type: "MIXED_STATUS",
      severity: "HIGH",
      detail: `Mixed responses: ${successCount} success vs ${failureCount} failures - race window detected`,
      successCount,
      failureCount,
      total: responses.length,
    });
  }

  // Anomaly 3: Duplicate bodies (check got applied twice)
  for (const [hash, group] of bodyHashes) {
    if (group.length > 1) {
      const statuses = group.map((r) => r.status);
      const uniqueStatuses = new Set(statuses);
      if (uniqueStatuses.size === 1 && uniqueStatuses.has(200)) {
        // Same success body appeared multiple times - likely double-applied
        anomalies.push({
          type: "DUPLICATE_APPLICATION",
          severity: "CRITICAL",
          detail: `Same response body appeared ${group.length} times - operation was applied multiple times`,
          count: group.length,
          bodyPreview: (group[0].body || "").substring(0, 200),
        });
      }
    }
  }

  // Anomaly 4: Timing anomalies (outliers)
  const durations = responses.filter((r) => r.duration).map((r) => r.duration);
  if (durations.length > 3) {
    durations.sort((a, b) => a - b);
    const q1 = durations[Math.floor(durations.length * 0.25)];
    const q3 = durations[Math.floor(durations.length * 0.75)];
    const iqr = q3 - q1;
    const outliers = durations.filter((d) => d > q3 + 1.5 * iqr);

    if (outliers.length > 0 && outliers.length < durations.length * 0.3) {
      anomalies.push({
        type: "TIMING_ANOMALY",
        severity: "MEDIUM",
        detail: `${outliers.length} request(s) took significantly different time - possible lock contention`,
        outlierCount: outliers.length,
        iqr: iqr,
        medianLatency: durations[Math.floor(durations.length / 2)],
      });
    }
  }

  return anomalies;
}

function simpleHash(str) {
  if (!str) return "empty";
  let hash = 0;
  const s = typeof str === "string" ? str : JSON.stringify(str);
  for (let i = 0; i < s.length; i++) {
    const char = s.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  return "h" + Math.abs(hash).toString(36);
}

function normalizeHostname(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch (e) {
    return null;
  }
}

// Scope is opt-in: if disabled or the list is empty, everything is in scope
// (matches the extension's pre-existing behavior, so turning this feature
// "on" is a deliberate choice rather than something that silently starts
// dropping detections for existing users).
function isInScope(url, scopeList, scopeEnabled) {
  if (!scopeEnabled || !scopeList || scopeList.length === 0) return true;
  const host = normalizeHostname(url);
  if (!host) return false;
  return scopeList.some((domain) => {
    const d = String(domain || "").toLowerCase().trim();
    if (!d) return false;
    return host === d || host.endsWith("." + d);
  });
}

// Resolves `{{CSRF}}` placeholders in a request body/header value using a
// token read from the page (meta tag or cookie). Only handles session-scoped
// CSRF tokens shared across requests within a burst - true single-use,
// per-request tokens make a race by definition impossible to win the same
// way twice, so that's a different (much harder) problem this doesn't
// attempt to solve.
function resolveCsrfToken(csrfSource, doc, cookieString) {
  if (!csrfSource || !csrfSource.type || !csrfSource.name) return null;

  if (csrfSource.type === "meta" && doc && typeof doc.querySelector === "function") {
    const el = doc.querySelector(`meta[name="${csrfSource.name}"]`);
    return el ? el.getAttribute("content") : null;
  }

  if (csrfSource.type === "cookie" && typeof cookieString === "string") {
    const match = cookieString
      .split(";")
      .map((pair) => pair.trim())
      .find((pair) => pair.startsWith(csrfSource.name + "="));
    return match ? decodeURIComponent(match.split("=").slice(1).join("=")) : null;
  }

  return null;
}

function applyCsrfToken(text, token) {
  if (typeof text !== "string" || !token) return text;
  return text.split("{{CSRF}}").join(token);
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    RACE_SIGNATURES,
    decodeRequestBody,
    guessContentType,
    isGraphQLMutationBody,
    isRaceCandidate,
    analyzeRaceWindow,
    detectAnomalies,
    simpleHash,
    normalizeHostname,
    isInScope,
    resolveCsrfToken,
    applyCsrfToken,
  };
}
