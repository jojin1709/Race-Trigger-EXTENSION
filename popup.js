// ============================================================
// Race Trigger v2.1 - Popup Controller
// ============================================================

let selectedEndpoint = null;
let currentTabId = null;
let currentEndpoints = [];
let scopeSettings = { scopeEnabled: false, scopeList: [] };

const POPUP_PREFS_KEY = "raceTriggerPopupPrefs";

// Endpoint/result data originates from arbitrary, untrusted web pages, so it
// must be HTML-escaped before being inserted via innerHTML.
function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

document.addEventListener("DOMContentLoaded", async () => {
  // Get current tab
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTabId = tab.id;

  // Initialize
  await loadPopupPrefs();
  await loadScopeSettings();
  await refreshStatus();
  await refreshEndpoints();

  // Tab switching
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document
        .querySelectorAll(".tab")
        .forEach((t) => t.classList.remove("active"));
      document
        .querySelectorAll(".tab-content")
        .forEach((c) => (c.style.display = "none"));
      tab.classList.add("active");
      document.getElementById(`tab-${tab.dataset.tab}`).style.display = "block";
    });
  });

  // Button handlers
  document
    .getElementById("btnAutoScan")
    .addEventListener("click", startAutoScan);
  document
    .getElementById("btnRefresh")
    .addEventListener("click", refreshEndpoints);
  document
    .getElementById("btnClearResults")
    .addEventListener("click", clearResults);
  document.getElementById("btnOpenPanel").addEventListener("click", openPanel);
  document
    .getElementById("btnExploitSelected")
    .addEventListener("click", exploitSelected);
  document
    .getElementById("btnExploitAll")
    .addEventListener("click", exploitAll);
  document
    .getElementById("btnResetEditor")
    .addEventListener("click", () =>
      populateEditorFromEndpoint(selectedEndpoint),
    );

  // Persist popup preferences (mode/concurrency/delay/CSRF) whenever changed
  [
    "modeSelect",
    "concurrencyInput",
    "delayInput",
    "csrfTypeSelect",
    "csrfNameInput",
  ].forEach((id) => {
    document.getElementById(id).addEventListener("change", savePopupPrefs);
  });

  // Scope tab wiring
  document
    .getElementById("scopeEnabledToggle")
    .addEventListener("change", onScopeEnabledChanged);
  document
    .getElementById("btnAddScopeDomain")
    .addEventListener("click", addScopeDomain);
  document
    .getElementById("scopeDomainInput")
    .addEventListener("keydown", (e) => {
      if (e.key === "Enter") addScopeDomain();
    });

  // Check SAB status
  try {
    const resp = await chrome.tabs.sendMessage(currentTabId, {
      action: "get_sab_status",
    });
    const sabEl = document.getElementById("sabStatus");
    if (resp.sabAvailable && resp.crossOriginIsolated) {
      sabEl.textContent =
        "✓ SharedArrayBuffer active - full parallelism enabled";
      sabEl.style.color = "#3fb950";
    } else if (resp.sabAvailable) {
      sabEl.textContent =
        "⚠ SharedArrayBuffer available but page not cross-origin isolated";
      sabEl.style.color = "#d29922";
    } else {
      sabEl.textContent =
        "✗ SharedArrayBuffer unavailable - using fallback mode";
      sabEl.style.color = "#f85149";
    }
  } catch (e) {
    document.getElementById("sabStatus").textContent =
      "Content script not loaded - refresh the page";
  }
});

// ============================================================
// PREFERENCES (mode/concurrency/delay/CSRF) - popup-local display prefs,
// stored directly in chrome.storage so they survive reopening the popup.
// ============================================================

async function loadPopupPrefs() {
  try {
    const data = await chrome.storage.local.get(POPUP_PREFS_KEY);
    const prefs = data[POPUP_PREFS_KEY];
    if (!prefs) return;
    if (prefs.mode) document.getElementById("modeSelect").value = prefs.mode;
    if (prefs.concurrency)
      document.getElementById("concurrencyInput").value = prefs.concurrency;
    if (prefs.delay !== undefined)
      document.getElementById("delayInput").value = prefs.delay;
    if (prefs.csrfType)
      document.getElementById("csrfTypeSelect").value = prefs.csrfType;
    if (prefs.csrfName)
      document.getElementById("csrfNameInput").value = prefs.csrfName;
  } catch (e) {
    // Use defaults from the HTML.
  }
}

function savePopupPrefs() {
  const prefs = {
    mode: document.getElementById("modeSelect").value,
    concurrency: document.getElementById("concurrencyInput").value,
    delay: document.getElementById("delayInput").value,
    csrfType: document.getElementById("csrfTypeSelect").value,
    csrfName: document.getElementById("csrfNameInput").value,
  };
  chrome.storage.local.set({ [POPUP_PREFS_KEY]: prefs }).catch(() => {});
}

function getCsrfSourceFromUI() {
  const type = document.getElementById("csrfTypeSelect").value;
  const name = document.getElementById("csrfNameInput").value.trim();
  return type !== "none" && name ? { type, name } : null;
}

// ============================================================
// SCOPE (target allowlist)
// ============================================================

async function loadScopeSettings() {
  try {
    const resp = await chrome.runtime.sendMessage({ action: "get_settings" });
    if (resp?.settings) {
      scopeSettings = resp.settings;
    }
  } catch (e) {
    // Background not ready - keep defaults.
  }
  document.getElementById("scopeEnabledToggle").checked =
    !!scopeSettings.scopeEnabled;
  renderScopeList();
}

async function persistScopeSettings() {
  try {
    await chrome.runtime.sendMessage({
      action: "set_settings",
      settings: scopeSettings,
    });
  } catch (e) {
    // Background not ready.
  }
}

function onScopeEnabledChanged(e) {
  scopeSettings.scopeEnabled = e.target.checked;
  persistScopeSettings();
}

function addScopeDomain() {
  const input = document.getElementById("scopeDomainInput");
  const domain = input.value.trim().toLowerCase();
  if (!domain) return;
  if (!scopeSettings.scopeList.includes(domain)) {
    scopeSettings.scopeList.push(domain);
    persistScopeSettings();
    renderScopeList();
  }
  input.value = "";
}

function removeScopeDomain(domain) {
  scopeSettings.scopeList = scopeSettings.scopeList.filter((d) => d !== domain);
  persistScopeSettings();
  renderScopeList();
}

function renderScopeList() {
  const container = document.getElementById("scopeListContainer");
  if (!scopeSettings.scopeList || scopeSettings.scopeList.length === 0) {
    container.innerHTML =
      '<div class="empty-state"><span class="icon">🎯</span>No domains added yet.</div>';
    return;
  }
  container.innerHTML = scopeSettings.scopeList
    .map(
      (domain) => `
      <div class="scope-list-item">
        <span>${escapeHtml(domain)}</span>
        <button class="scope-remove-btn" data-domain="${escapeHtml(domain)}" title="Remove">✕</button>
      </div>
    `,
    )
    .join("");
  container.querySelectorAll(".scope-remove-btn").forEach((btn) => {
    btn.addEventListener("click", () => removeScopeDomain(btn.dataset.domain));
  });
}

// ============================================================
// REQUEST EDITOR
// ============================================================

function populateEditorFromEndpoint(endpoint) {
  const bodyEl = document.getElementById("editBodyInput");
  const headersEl = document.getElementById("editHeadersInput");
  if (!endpoint) {
    bodyEl.value = "";
    headersEl.value = "";
    return;
  }
  bodyEl.value = endpoint.body || "";
  headersEl.value = endpoint.contentType
    ? JSON.stringify({ "Content-Type": endpoint.contentType }, null, 2)
    : "";
}

// ============================================================

async function refreshStatus() {
  try {
    const resp = await chrome.runtime.sendMessage({ action: "get_status" });
    document.querySelector("#endpointCount .value").textContent =
      resp.candidates?.length || 0;
    document.querySelector("#raceCount .value").textContent =
      resp.results?.length || 0;
    document.querySelector("#vulnCount .value").textContent =
      resp.results?.filter((r) => r.success)?.length || 0;

    const monitorDot = document.getElementById("monitorDot");
    const monitorText = document.getElementById("monitorText");
    const isMonitoring = (resp.monitoring || []).includes(currentTabId);
    monitorDot.classList.toggle("on", isMonitoring);
    monitorText.textContent = isMonitoring ? "Monitoring" : "Idle";
  } catch (e) {
    // Background might not be ready
  }
}

async function refreshEndpoints() {
  try {
    const resp = await chrome.runtime.sendMessage({
      action: "get_endpoints",
      tabId: currentTabId,
    });

    const list = document.getElementById("endpointList");
    const endpoints = resp?.endpoints || [];

    if (endpoints.length === 0) {
      list.innerHTML =
        '<div class="empty-state"><span class="icon">🔍</span>No race-candidate endpoints detected.<br>Browse a site to auto-detect them.</div>';
      return;
    }

    currentEndpoints = endpoints;

    list.innerHTML = endpoints
      .map(
        (ep, i) => `
      <div class="endpoint-item" data-index="${i}">
        <div class="url">
          <span class="badge ${escapeHtml(ep.type)}">${escapeHtml(ep.type)}</span>
          ${escapeHtml(ep.method)} ${escapeHtml(truncateUrl(ep.url, 60))}
        </div>
        <div class="meta">
          Seen ${ep.hitCount || 1}x &bull; ${ep.firstSeen ? timeAgo(ep.firstSeen) : "just now"}
        </div>
      </div>
    `,
      )
      .join("");

    list.querySelectorAll(".endpoint-item").forEach((el) => {
      el.addEventListener("click", () => {
        list
          .querySelectorAll(".endpoint-item")
          .forEach((e) => e.classList.remove("selected"));
        el.classList.add("selected");
        selectedEndpoint = currentEndpoints[Number(el.dataset.index)];
        populateEditorFromEndpoint(selectedEndpoint);
      });
    });

    await refreshStatus();
  } catch (e) {
    console.error("Refresh error:", e);
  }
}

async function startAutoScan() {
  const btn = document.getElementById("btnAutoScan");
  btn.textContent = "⏳ Scanning...";
  btn.disabled = true;

  // Tell background to start monitoring
  await chrome.runtime.sendMessage({
    action: "start_monitoring",
    tabId: currentTabId,
  });

  // Inject monitoring into tab
  try {
    await chrome.tabs.sendMessage(currentTabId, {
      action: "monitoring_started",
    });
  } catch (e) {}

  // Wait for endpoints to accumulate
  await new Promise((r) => setTimeout(r, 3000));

  await refreshEndpoints();
  await refreshStatus();

  btn.textContent = "▶ Auto-Scan Tab";
  btn.disabled = false;
}

async function exploitSelected() {
  if (!selectedEndpoint) {
    alert("Select an endpoint first by clicking on it");
    return;
  }

  const mode = document.getElementById("modeSelect").value;
  const concurrency =
    parseInt(document.getElementById("concurrencyInput").value) || 100;
  const delay = parseInt(document.getElementById("delayInput").value) || 0;

  const bodyText = document.getElementById("editBodyInput").value;
  const headersText = document.getElementById("editHeadersInput").value.trim();

  let headersOverride;
  if (headersText) {
    try {
      headersOverride = JSON.parse(headersText);
    } catch (e) {
      alert("Headers must be valid JSON (or leave the field empty).");
      return;
    }
  }

  const overrides = {
    body: bodyText.length > 0 ? bodyText : undefined,
    headers: headersOverride,
    csrfSource: getCsrfSourceFromUI(),
  };

  await runExploit(selectedEndpoint, mode, concurrency, delay, overrides);
}

async function exploitAll() {
  const resp = await chrome.runtime.sendMessage({
    action: "get_endpoints",
    tabId: currentTabId,
  });

  const endpoints = resp?.endpoints || [];
  if (endpoints.length === 0) {
    alert("No endpoints to exploit");
    return;
  }

  const mode = document.getElementById("modeSelect").value;
  const concurrency =
    parseInt(document.getElementById("concurrencyInput").value) || 100;
  const csrfSource = getCsrfSourceFromUI();

  const totalRequests = endpoints.length * concurrency;
  const confirmed = confirm(
    `This will fire ${concurrency} requests at EACH of ${endpoints.length} endpoint(s) - ${totalRequests} requests total. Continue?`,
  );
  if (!confirmed) return;

  for (const ep of endpoints) {
    const statusEl = document.getElementById("statusText");
    statusEl.textContent = `Exploiting: ${truncateUrl(ep.url, 40)}`;
    document.getElementById("statusDot").className = "status-dot racing";

    await runExploit(ep, mode, concurrency, 0, { csrfSource });
  }

  document.getElementById("statusDot").className = "status-dot idle";
  document.getElementById("statusText").textContent = "Done";
}

async function runExploit(endpoint, mode, concurrency, delay, overrides = {}) {
  const statusEl = document.getElementById("statusText");
  const dotEl = document.getElementById("statusDot");

  statusEl.textContent = `🚀 Racing: ${truncateUrl(endpoint.url, 40)}`;
  dotEl.className = "status-dot racing";

  // Forward the endpoint's originally captured body/content-type (or the
  // user's edits from the request editor), otherwise exploit requests would
  // be replayed with an empty body.
  const headers =
    overrides.headers && Object.keys(overrides.headers).length
      ? overrides.headers
      : endpoint.contentType
        ? { "Content-Type": endpoint.contentType }
        : {};
  const body =
    overrides.body !== undefined ? overrides.body : endpoint.body || null;
  const csrfSource = overrides.csrfSource || null;

  try {
    let result;

    if (mode === "advanced") {
      result = await chrome.runtime.sendMessage({
        action: "trigger_race_advanced",
        tabId: currentTabId,
        endpoint: endpoint,
        options: { concurrency, headers, body, csrfSource },
      });
    } else {
      result = await chrome.runtime.sendMessage({
        action: "trigger_race",
        tabId: currentTabId,
        endpoint: endpoint,
        options: { concurrency, delay, mode, headers, body, csrfSource },
      });
    }

    // Show results
    const resultsList = document.getElementById("resultsList");
    if (result) {
      let html = "";
      if (result.anomalies && result.anomalies.length > 0) {
        result.anomalies.forEach((a) => {
          const sevClass = `sev-${(a.severity || "medium").toLowerCase()}`;
          html += `<div class="result-item">
            <span class="${sevClass}">${escapeHtml(a.severity)}</span>
            <strong>${escapeHtml(a.type)}</strong> — ${escapeHtml(a.detail)}
          </div>`;
        });
      } else {
        html = `<div class="result-item">
          <span style="color:var(--text-secondary);">No anomalies detected in this burst</span>
        </div>`;
      }

      if (result.raceWindow) {
        html += `<div class="result-item">
          <span style="color:var(--blue);">Race Window:</span>
          ${result.raceWindow.totalSpread?.toFixed(2) || "?"}ms spread
          (${escapeHtml(result.raceWindow.analysis || "unknown")})
        </div>`;
      }

      resultsList.innerHTML = html + resultsList.innerHTML;
    }

    await refreshStatus();

    statusEl.textContent = result?.success
      ? "✅ Race condition found!"
      : "❌ No race detected";
    setTimeout(() => {
      statusEl.textContent = "Idle";
      dotEl.className = "status-dot idle";
    }, 3000);
  } catch (err) {
    statusEl.textContent = `Error: ${err.message}`;
    dotEl.className = "status-dot idle";
  }
}

async function clearResults() {
  await chrome.runtime.sendMessage({ action: "clear_results" });
  document.getElementById("resultsList").innerHTML =
    '<div class="empty-state"><span class="icon">🗑</span>Cleared.</div>';
  await refreshStatus();
}

function openPanel() {
  chrome.runtime.sendMessage({ action: "open_panel" });
}

function truncateUrl(url, maxLen) {
  if (!url) return "";
  return url.length > maxLen ? url.substring(0, maxLen) + "..." : url;
}

function timeAgo(ts) {
  const diff = Date.now() - ts;
  if (diff < 60000) return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  return `${Math.floor(diff / 3600000)}h ago`;
}
