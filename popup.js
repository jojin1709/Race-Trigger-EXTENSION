// ============================================================
// Race Trigger v2.0 - Popup Controller
// ============================================================

let selectedEndpoint = null;
let currentTabId = null;
let currentEndpoints = [];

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

  await runExploit(selectedEndpoint, mode, concurrency, delay);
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

  for (const ep of endpoints) {
    const statusEl = document.getElementById("statusText");
    statusEl.textContent = `Exploiting: ${truncateUrl(ep.url, 40)}`;
    document.getElementById("statusDot").className = "status-dot racing";

    await runExploit(ep, mode, concurrency, 0);
  }

  document.getElementById("statusDot").className = "status-dot idle";
  document.getElementById("statusText").textContent = "Done";
}

async function runExploit(endpoint, mode, concurrency, delay) {
  const statusEl = document.getElementById("statusText");
  const dotEl = document.getElementById("statusDot");

  statusEl.textContent = `🚀 Racing: ${truncateUrl(endpoint.url, 40)}`;
  dotEl.className = "status-dot racing";

  // Forward the endpoint's originally captured body/content-type, otherwise
  // exploit requests would be replayed with an empty body.
  const headers = endpoint.contentType
    ? { "Content-Type": endpoint.contentType }
    : {};
  const body = endpoint.body || null;

  try {
    let result;

    if (mode === "advanced") {
      result = await chrome.runtime.sendMessage({
        action: "trigger_race_advanced",
        tabId: currentTabId,
        endpoint: endpoint,
        options: { concurrency, headers, body },
      });
    } else {
      result = await chrome.runtime.sendMessage({
        action: "trigger_race",
        tabId: currentTabId,
        endpoint: endpoint,
        options: { concurrency, delay, mode, headers, body },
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
