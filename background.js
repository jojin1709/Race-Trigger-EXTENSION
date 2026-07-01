// ============================================================
// Race Trigger v2.1 - Background Service Worker
// ============================================================

// In Chrome's MV3 service worker this pulls in RACE_SIGNATURES,
// decodeRequestBody, guessContentType, isRaceCandidate, analyzeRaceWindow,
// detectAnomalies, simpleHash, isInScope, normalizeHostname. In Firefox,
// `importScripts` doesn't exist in a background page context - but that's
// fine, because manifest.firefox.json already loads lib/race-logic.js
// *before* this file in its `background.scripts` array, so those names are
// already in scope by the time this line would have run.
if (typeof importScripts === "function") {
  importScripts("lib/race-logic.js");
}

const RACE_STATE = {
  activeSessions: new Map(),
  interceptedEndpoints: new Map(),
  raceResults: new Map(),
  monitoredTabs: new Set(),
  requestHistory: [],
  MAX_HISTORY: 10000,
};

// In-memory mirror of user-configurable settings, persisted to
// chrome.storage.local. Scope is opt-in and off by default so existing
// behavior doesn't change unless the user deliberately turns it on.
const SETTINGS = {
  scopeEnabled: false,
  scopeList: [],
};

const STORAGE_STATE_KEY = "raceTriggerState";
const STORAGE_SETTINGS_KEY = "raceTriggerSettings";
const MAX_PERSISTED_RESULTS = 200;
const MAX_PERSISTED_RESPONSE_BODY_CHARS = 500;
const MAX_PERSISTED_RESPONSES_PER_RESULT = 50;

// ============================================================
// PERSISTENCE (chrome.storage.local)
//
// MV3 service workers get killed after ~30s of inactivity, wiping any
// in-memory-only state. Without this, "auto-detects as you browse" quietly
// stops being true the moment you tab away for a bit.
// ============================================================

function toPersistableResult(result) {
  const trimmedResponses = (result.responses || [])
    .slice(0, MAX_PERSISTED_RESPONSES_PER_RESULT)
    .map((r) => ({
      ...r,
      body:
        typeof r.body === "string"
          ? r.body.substring(0, MAX_PERSISTED_RESPONSE_BODY_CHARS)
          : r.body,
    }));
  return { ...result, responses: trimmedResponses };
}

function persistState() {
  const resultEntries = Array.from(RACE_STATE.raceResults.entries())
    .slice(-MAX_PERSISTED_RESULTS)
    .map(([k, v]) => [k, toPersistableResult(v)]);

  chrome.storage.local
    .set({
      [STORAGE_STATE_KEY]: {
        interceptedEndpoints: Array.from(
          RACE_STATE.interceptedEndpoints.entries(),
        ),
        raceResults: resultEntries,
        monitoredTabs: Array.from(RACE_STATE.monitoredTabs),
        savedAt: Date.now(),
      },
    })
    .catch(() => {});
}

async function restoreState() {
  try {
    const data = await chrome.storage.local.get(STORAGE_STATE_KEY);
    const saved = data[STORAGE_STATE_KEY];
    if (!saved) return;

    // Merge rather than replace: any activity that happened between service
    // worker startup and this async restore completing must not be lost.
    for (const [key, value] of saved.interceptedEndpoints || []) {
      if (!RACE_STATE.interceptedEndpoints.has(key)) {
        RACE_STATE.interceptedEndpoints.set(key, value);
      }
    }
    for (const [key, value] of saved.raceResults || []) {
      if (!RACE_STATE.raceResults.has(key)) {
        RACE_STATE.raceResults.set(key, value);
      }
    }
    for (const tabId of saved.monitoredTabs || []) {
      RACE_STATE.monitoredTabs.add(tabId);
    }
  } catch (e) {
    // Storage unavailable/corrupted - continue with a clean in-memory state.
  }
}

function persistSettings() {
  chrome.storage.local
    .set({ [STORAGE_SETTINGS_KEY]: { ...SETTINGS } })
    .catch(() => {});
}

async function restoreSettings() {
  try {
    const data = await chrome.storage.local.get(STORAGE_SETTINGS_KEY);
    const saved = data[STORAGE_SETTINGS_KEY];
    if (saved) {
      SETTINGS.scopeEnabled = !!saved.scopeEnabled;
      SETTINGS.scopeList = Array.isArray(saved.scopeList)
        ? saved.scopeList
        : [];
    }
  } catch (e) {
    // Keep defaults.
  }
}

restoreState();
restoreSettings();

// ============================================================
// TOOLBAR BADGE
// ============================================================

function updateBadge(tabId) {
  if (typeof tabId !== "number" || tabId < 0) return;
  const count = Array.from(RACE_STATE.interceptedEndpoints.values()).filter(
    (e) => e.tabId === tabId,
  ).length;
  chrome.action
    .setBadgeText({ tabId, text: count > 0 ? String(count) : "" })
    .catch(() => {});
  chrome.action
    .setBadgeBackgroundColor({ tabId, color: "#f85149" })
    .catch(() => {});
}

function clearBadge(tabId) {
  chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
}

// Clean up per-tab state when a tab closes, so badges/endpoints don't pile
// up forever for tabs that no longer exist.
chrome.tabs.onRemoved.addListener((tabId) => {
  RACE_STATE.monitoredTabs.delete(tabId);
  persistState();
});

// --- Racable endpoint patterns (RACE_SIGNATURES) now live in lib/race-logic.js ---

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
    const match = isRaceCandidate({
      url: details.url,
      method: details.method,
      bodyString,
    });
    if (!match) return;

    // Scope enforcement: if the user has turned scoping on, silently ignore
    // anything outside their configured target list.
    if (!isInScope(details.url, SETTINGS.scopeList, SETTINGS.scopeEnabled)) {
      return;
    }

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
      persistState();
      updateBadge(details.tabId);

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
      persistState();
    }
  },
  { urls: ["<all_urls>"] },
  ["requestBody"],
);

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

    case "clear_results": {
      const affectedTabIds = new Set([
        ...Array.from(RACE_STATE.interceptedEndpoints.values()).map(
          (e) => e.tabId,
        ),
        ...RACE_STATE.monitoredTabs,
      ]);
      RACE_STATE.raceResults.clear();
      RACE_STATE.interceptedEndpoints.clear();
      affectedTabIds.forEach((tabId) => clearBadge(tabId));
      persistState();
      sendResponse({ status: "ok" });
      break;
    }

    case "get_settings":
      sendResponse({ settings: { ...SETTINGS } });
      break;

    case "set_settings":
      if (typeof msg.settings?.scopeEnabled === "boolean") {
        SETTINGS.scopeEnabled = msg.settings.scopeEnabled;
      }
      if (Array.isArray(msg.settings?.scopeList)) {
        SETTINGS.scopeList = msg.settings.scopeList
          .map((d) => String(d).trim().toLowerCase())
          .filter(Boolean);
      }
      persistSettings();
      sendResponse({ status: "ok", settings: { ...SETTINGS } });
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
  persistState();
  chrome.tabs
    .sendMessage(tabId, {
      action: "monitoring_started",
    })
    .catch(() => {});
}

function stopMonitoring(tabId) {
  RACE_STATE.monitoredTabs.delete(tabId);
  persistState();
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
    csrfSource = null,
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
        csrfSource: csrfSource,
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
          csrfSource: csrfSource,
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
          csrfSource: csrfSource,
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
    persistState();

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
      csrfSource: options.csrfSource || null,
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
  persistState();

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
// ANALYSIS ENGINE (analyzeRaceWindow, detectAnomalies, simpleHash) now live
// in lib/race-logic.js
// ============================================================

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
