// ============================================================
// Race Trigger v2.0 - Background Service Worker
// ============================================================

const RACE_STATE = {
  activeSessions: new Map(),
  interceptedEndpoints: new Map(),
  raceResults: new Map(),
  monitoredTabs: new Set(),
  requestHistory: [],
  MAX_HISTORY: 10000,
};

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

// Tab monitoring via webRequest
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0) return;

    const bodyString = decodeRequestBody(details.requestBody);

    const entry = {
      id: details.requestId,
      url: details.url,
      method: details.method,
      type: details.type,
      tabId: details.tabId,
      timestamp: Date.now(),
      body: bodyString,
      frameId: details.frameId,
    };

    RACE_STATE.requestHistory.push(entry);
    if (RACE_STATE.requestHistory.length > RACE_STATE.MAX_HISTORY) {
      RACE_STATE.requestHistory.splice(0, 1000);
    }

    // Check if this is a race candidate
    const match = isRaceCandidate(details);
    if (match) {
      const key = `${details.tabId}:${details.url}`;
      if (!RACE_STATE.interceptedEndpoints.has(key)) {
        RACE_STATE.interceptedEndpoints.set(key, {
          url: details.url,
          method: details.method,
          type: match.type,
          tabId: details.tabId,
          firstSeen: Date.now(),
          hitCount: 1,
          body: bodyString,
          contentType: guessContentType(bodyString),
          frameId: details.frameId,
        });

        const newCandidate = RACE_STATE.interceptedEndpoints.get(key);

        // Notify content script in the page
        chrome.tabs
          .sendMessage(details.tabId, {
            action: "race_candidate_detected",
            data: newCandidate,
          })
          .catch(() => {}); // content script might not be ready

        // Notify any open popup/panel so they can live-update
        chrome.runtime
          .sendMessage({
            action: "race_candidate_detected",
            data: newCandidate,
          })
          .catch(() => {});
      } else {
        const ep = RACE_STATE.interceptedEndpoints.get(key);
        ep.hitCount++;
        ep.lastSeen = Date.now();
        if (!ep.body && bodyString) {
          ep.body = bodyString;
          ep.contentType = guessContentType(bodyString);
        }
      }
    }
  },
  { urls: ["<all_urls>"] },
  ["requestBody"],
);

function isRaceCandidate(details) {
  if (details.method === "GET") return null;
  const url = details.url;
  for (const sig of RACE_SIGNATURES) {
    if (sig.pattern.test(url) && sig.method.includes(details.method)) {
      return sig;
    }
  }
  return null;
}

// Listen for commands from popup / content
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg.action) {
    case "start_monitoring":
      startMonitoring(msg.tabId);
      sendResponse({ status: "ok" });
      break;

    case "stop_monitoring":
      stopMonitoring(msg.tabId);
      sendResponse({ status: "ok" });
      break;

    case "trigger_race":
      triggerRace(msg.tabId, msg.endpoint, msg.options).then((result) =>
        sendResponse(result),
      );
      return true; // async

    case "trigger_race_advanced":
      triggerRaceAdvanced(msg.tabId, msg.endpoint, msg.options).then((result) =>
        sendResponse(result),
      );
      return true;

    case "get_status":
      sendResponse({
        monitoring: Array.from(RACE_STATE.monitoredTabs),
        candidates: Array.from(RACE_STATE.interceptedEndpoints.entries()).map(
          ([k, v]) => ({ key: k, ...v }),
        ),
        results: Array.from(RACE_STATE.raceResults.entries()).map(([k, v]) => ({
          key: k,
          ...v,
        })),
      });
      break;

    case "get_endpoints":
      const tabEndpoints = Array.from(
        RACE_STATE.interceptedEndpoints.values(),
      ).filter((e) => e.tabId === msg.tabId || !msg.tabId);
      sendResponse({ endpoints: tabEndpoints });
      break;

    case "clear_results":
      RACE_STATE.raceResults.clear();
      RACE_STATE.interceptedEndpoints.clear();
      sendResponse({ status: "ok" });
      break;

    case "open_panel":
      chrome.tabs.create({
        url: chrome.runtime.getURL("panel.html"),
      });
      sendResponse({ status: "ok" });
      break;
  }
});

function startMonitoring(tabId) {
  RACE_STATE.monitoredTabs.add(tabId);
  chrome.tabs
    .sendMessage(tabId, {
      action: "monitoring_started",
    })
    .catch(() => {});
}

function stopMonitoring(tabId) {
  RACE_STATE.monitoredTabs.delete(tabId);
}

// ============================================================
// CORE EXPLOITATION ENGINE
// ============================================================

async function triggerRace(tabId, endpoint, options = {}) {
  const {
    concurrency = 50,
    delay = 0,
    method = endpoint?.method || "POST",
    headers = {},
    body = null,
    mode = "burst", // burst | staggered | window_scan
  } = options;

  // Fall back to the request body/content-type that was captured when the
  // endpoint was first detected, so replayed requests aren't sent empty.
  const finalBody =
    body !== null && body !== undefined ? body : (endpoint?.body ?? null);
  const finalHeaders = {
    ...(endpoint?.contentType ? { "Content-Type": endpoint.contentType } : {}),
    ...headers,
  };

  const result = {
    success: false,
    raceWindow: null,
    responses: [],
    anomalies: [],
    duration: 0,
  };

  const startTime = performance.now();

  try {
    if (mode === "burst") {
      // True parallel burst via content script injection
      const response = await chrome.tabs.sendMessage(tabId, {
        action: "execute_race_burst",
        endpoint: endpoint,
        method: method,
        headers: finalHeaders,
        body: finalBody,
        concurrency: concurrency,
        delay: delay,
      });

      if (response && response.results) {
        result.responses = response.results;
        result.duration = performance.now() - startTime;
        result.raceWindow = analyzeRaceWindow(response.results);
        result.anomalies = detectAnomalies(response.results, endpoint);
        result.success = result.anomalies.length > 0;
      }
    } else if (mode === "staggered") {
      // Staggered with increasing concurrency to find sweet spot
      for (const conc of [5, 10, 25, 50, 100, 200]) {
        const resp = await chrome.tabs.sendMessage(tabId, {
          action: "execute_race_burst",
          endpoint: endpoint,
          method: method,
          headers: finalHeaders,
          body: finalBody,
          concurrency: conc,
          delay: 0,
        });
        if (resp && resp.results) {
          result.responses.push(...resp.results);
          const anoms = detectAnomalies(resp.results, endpoint);
          if (anoms.length > 0) {
            result.anomalies.push(...anoms);
            result.raceWindow = analyzeRaceWindow(resp.results);
            result.success = true;
            break;
          }
        }
      }
      result.duration = performance.now() - startTime;
    } else if (mode === "window_scan") {
      // Scan race windows at different micro-delays
      for (const msDelay of [0, 1, 2, 5, 10, 25, 50, 100]) {
        const resp = await chrome.tabs.sendMessage(tabId, {
          action: "execute_race_burst",
          endpoint: endpoint,
          method: method,
          headers: finalHeaders,
          body: finalBody,
          concurrency: 50,
          delay: msDelay,
        });
        if (resp && resp.results) {
          result.responses.push(...resp.results);
          const anoms = detectAnomalies(resp.results, endpoint);
          if (anoms.length > 0) {
            result.anomalies.push(...anoms);
            result.raceWindow = msDelay;
            result.success = true;
            // Continue to find max window
          }
        }
      }
      result.duration = performance.now() - startTime;
    }

    // Store result
    const key = `${tabId}:${endpoint.url || endpoint}`;
    RACE_STATE.raceResults.set(key, {
      ...result,
      endpoint: endpoint,
      timestamp: Date.now(),
      tabId: tabId,
    });

    // Broadcast result to the page's content script
    chrome.tabs
      .sendMessage(tabId, {
        action: "race_result",
        data: RACE_STATE.raceResults.get(key),
      })
      .catch(() => {});

    // Broadcast result to any open popup/panel
    chrome.runtime
      .sendMessage({
        action: "race_result",
        data: RACE_STATE.raceResults.get(key),
      })
      .catch(() => {});
  } catch (err) {
    result.error = err.message;
  }

  return result;
}

// Advanced engine: uses SharedArrayBuffer + Web Workers for true parallelism
async function triggerRaceAdvanced(tabId, endpoint, options = {}) {
  const result = {
    success: false,
    raceWindow: null,
    responses: [],
    anomalies: [],
    duration: 0,
    workerStats: null,
  };

  const startTime = performance.now();

  // Fall back to the request body/content-type captured when the endpoint
  // was first detected, so replayed requests aren't sent empty.
  const finalBody =
    options.body !== null && options.body !== undefined
      ? options.body
      : (endpoint?.body ?? null);
  const finalHeaders = {
    ...(endpoint?.contentType ? { "Content-Type": endpoint.contentType } : {}),
    ...(options.headers || {}),
  };

  try {
    const response = await chrome.tabs.sendMessage(tabId, {
      action: "execute_race_advanced",
      endpoint: endpoint,
      method: options.method || endpoint?.method || "POST",
      headers: finalHeaders,
      body: finalBody,
      concurrency: options.concurrency || 100,
      useSharedBuffer: true,
      measureWindow: true,
    });

    if (response) {
      result.responses = response.results || [];
      result.workerStats = response.stats;
      result.duration = performance.now() - startTime;

      if (response.raceWindowMs !== undefined) {
        result.raceWindow = response.raceWindowMs;
      } else {
        result.raceWindow = analyzeRaceWindow(result.responses);
      }

      result.anomalies = detectAnomalies(result.responses, endpoint);
      result.success =
        result.anomalies.length > 0 || response.raceDetected === true;
    }
  } catch (err) {
    result.error = err.message;
  }

  // Store result (previously missing, so advanced-mode races never showed
  // up in the results list, stats, or dashboard)
  const key = `${tabId}:${endpoint.url || endpoint}`;
  RACE_STATE.raceResults.set(key, {
    ...result,
    endpoint: endpoint,
    timestamp: Date.now(),
    tabId: tabId,
  });

  chrome.tabs
    .sendMessage(tabId, {
      action: "race_result",
      data: RACE_STATE.raceResults.get(key),
    })
    .catch(() => {});

  chrome.runtime
    .sendMessage({
      action: "race_result",
      data: RACE_STATE.raceResults.get(key),
    })
    .catch(() => {});

  return result;
}

// ============================================================
// ANALYSIS ENGINE
// ============================================================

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

// Report generation
function generateReport(tabId) {
  const results = Array.from(RACE_STATE.raceResults.values()).filter(
    (r) => r.tabId === tabId,
  );

  const endpoints = Array.from(RACE_STATE.interceptedEndpoints.values()).filter(
    (e) => e.tabId === tabId,
  );

  return {
    target: tabId,
    scannedAt: new Date().toISOString(),
    totalEndpoints: endpoints.length,
    totalRacesAttempted: results.length,
    totalVulnerabilitiesFound: results.filter((r) => r.success).length,
    endpoints: endpoints,
    results: results,
    summary: {
      critical: results.filter((r) =>
        r.anomalies?.some((a) => a.severity === "CRITICAL"),
      ).length,
      high: results.filter((r) =>
        r.anomalies?.some((a) => a.severity === "HIGH"),
      ).length,
      medium: results.filter((r) =>
        r.anomalies?.some((a) => a.severity === "MEDIUM"),
      ).length,
      low: results.filter((r) => r.anomalies?.some((a) => a.severity === "LOW"))
        .length,
    },
  };
}
