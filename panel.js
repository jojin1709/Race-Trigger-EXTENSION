// ============================================================
// Race Trigger v2.1 - Full Dashboard Controller
// ============================================================

let refreshInterval = null;
let currentEndpointsCache = [];
let currentResultsCache = [];
let editorEndpoint = null;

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

document.addEventListener("DOMContentLoaded", () => {
  refreshData();
  refreshInterval = setInterval(refreshData, 3000);

  chrome.runtime.onMessage.addListener((msg) => {
    if (
      msg.action === "race_result" ||
      msg.action === "race_candidate_detected"
    ) {
      refreshData();
    }
  });

  document.getElementById("btnExport")?.addEventListener("click", exportReport);
  document.getElementById("btnClearAll")?.addEventListener("click", clearAll);

  // Request editor modal
  document
    .getElementById("editorCancelBtn")
    .addEventListener("click", closeRequestEditor);
  document
    .getElementById("editorFireBtn")
    .addEventListener("click", fireFromEditor);
  document.getElementById("editorOverlay").addEventListener("click", (e) => {
    if (e.target.id === "editorOverlay") closeRequestEditor();
  });

  // Responses drill-down modal
  document
    .getElementById("responsesCloseBtn")
    .addEventListener("click", closeResponsesModal);
  document.getElementById("responsesOverlay").addEventListener("click", (e) => {
    if (e.target.id === "responsesOverlay") closeResponsesModal();
  });
});

async function refreshData() {
  try {
    const resp = await chrome.runtime.sendMessage({ action: "get_status" });
    if (!resp) return;

    const endpoints = resp.candidates || [];
    const results = resp.results || [];
    currentEndpointsCache = endpoints;
    currentResultsCache = results;

    // Update stats
    document.getElementById("statEndpoints").textContent = endpoints.length;
    document.getElementById("statRaces").textContent = results.length;

    const vulns = results.filter((r) => r.success);
    document.getElementById("statVulns").textContent = vulns.length;

    const windows = results
      .map((r) => r.raceWindow?.totalSpread)
      .filter(Boolean);
    if (windows.length > 0) {
      const avg = windows.reduce((a, b) => a + b, 0) / windows.length;
      document.getElementById("statWindow").textContent = avg.toFixed(1) + "ms";
    }

    document.getElementById("endpointsCount").textContent = endpoints.length
      ? `(${endpoints.length})`
      : "";
    document.getElementById("resultsCount").textContent = results.length
      ? `(${results.length})`
      : "";

    // Endpoints table
    const epBody = document.getElementById("endpointsBody");
    if (endpoints.length === 0) {
      epBody.innerHTML =
        '<tr><td colspan="6" class="empty-cell">No race-candidate endpoints detected yet. Browse a site to auto-detect them.</td></tr>';
    } else {
      epBody.innerHTML = endpoints
        .map(
          (ep, i) => `
      <tr>
        <td><span class="badge ${escapeHtml(ep.type)}">${escapeHtml(ep.method)}</span></td>
        <td><span class="badge ${escapeHtml(ep.type)}">${escapeHtml(ep.type)}</span></td>
        <td style="max-width:400px; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(ep.url)}</td>
        <td>${ep.hitCount || 1}x</td>
        <td>${ep.firstSeen ? new Date(ep.firstSeen).toLocaleTimeString() : "now"}</td>
        <td>
          <div class="action-btns">
            <button class="race-btn" data-index="${i}">Race</button>
            <button class="edit-btn" data-index="${i}">✏️ Edit</button>
          </div>
        </td>
      </tr>
    `,
        )
        .join("");

      epBody.querySelectorAll(".race-btn").forEach((btn) => {
        btn.addEventListener("click", () =>
          triggerFromPanel(endpoints[Number(btn.dataset.index)]),
        );
      });
      epBody.querySelectorAll(".edit-btn").forEach((btn) => {
        btn.addEventListener("click", () =>
          openRequestEditor(endpoints[Number(btn.dataset.index)]),
        );
      });
    }

    // Results table
    const resBody = document.getElementById("resultsBody");
    if (results.length === 0) {
      resBody.innerHTML =
        '<tr><td colspan="6" class="empty-cell">No race results yet. Trigger an exploit from the Endpoints table above.</td></tr>';
    } else {
      resBody.innerHTML = results
        .slice(0, 50)
        .map((r, i) => {
          const anomalies = r.anomalies || [];
          const topAnomaly = anomalies[0];
          return `<tr>
        <td style="max-width:300px;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(r.endpoint?.url || "?")}</td>
        <td>${topAnomaly ? `<span class="${(topAnomaly.severity || "medium").toLowerCase()}">${escapeHtml(topAnomaly.type)}</span>` : "—"}</td>
        <td>${r.raceWindow ? r.raceWindow.totalSpread?.toFixed(1) + "ms" : "—"}</td>
        <td>${r.success ? '<span class="critical">⚠ VULN</span>' : '<span style="color:var(--text-secondary);">Clean</span>'}</td>
        <td>${r.timestamp ? new Date(r.timestamp).toLocaleTimeString() : "—"}</td>
        <td><button class="view-btn" data-index="${i}">🔍 View</button></td>
      </tr>`;
        })
        .join("");

      resBody.querySelectorAll(".view-btn").forEach((btn) => {
        btn.addEventListener("click", () =>
          openResponsesModal(results[Number(btn.dataset.index)]),
        );
      });
    }

    renderChart(results);
  } catch (e) {
    console.error("Dashboard refresh error:", e);
  }
}

function renderChart(results) {
  const container = document.getElementById("chartContainer");
  const chartData = results
    .filter(
      (r) =>
        r.raceWindow &&
        r.raceWindow.totalSpread !== undefined &&
        r.raceWindow.totalSpread !== null,
    )
    .slice(0, 25)
    .reverse();

  document.getElementById("chartCount").textContent = chartData.length
    ? `(last ${chartData.length})`
    : "";

  if (chartData.length === 0) {
    container.innerHTML =
      '<div class="empty-cell" style="width:100%;">No race data yet — run an exploit to see timing spread here.</div>';
    return;
  }

  const maxSpread = Math.max(
    ...chartData.map((r) => r.raceWindow.totalSpread),
    1,
  );
  container.innerHTML = chartData
    .map((r) => {
      const spread = r.raceWindow.totalSpread;
      const heightPct = Math.max(4, Math.min(100, (spread / maxSpread) * 100));
      const color = r.success ? "var(--red)" : "var(--blue)";
      const label = `${spread.toFixed(1)}ms — ${r.endpoint?.url || "?"}`;
      return `<div class="bar" title="${escapeHtml(label)}" style="height:${heightPct}%; background:${color};"></div>`;
    })
    .join("");
}

// ============================================================
// QUICK RACE (unchanged one-click behavior)
// ============================================================

async function triggerFromPanel(endpoint) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !endpoint) return;

  // Forward the endpoint's originally captured body/content-type, otherwise
  // exploit requests would be replayed with an empty body.
  const headers = endpoint.contentType
    ? { "Content-Type": endpoint.contentType }
    : {};
  const body = endpoint.body || null;

  await chrome.runtime.sendMessage({
    action: "trigger_race",
    tabId: tab.id,
    endpoint,
    options: { concurrency: 100, mode: "burst", headers, body },
  });

  const log = document.getElementById("activityLog");
  log.innerHTML += `[${new Date().toLocaleTimeString()}] 🚀 Racing: ${escapeHtml(endpoint.url)}\n`;
  log.scrollTop = log.scrollHeight;
}

// ============================================================
// REQUEST EDITOR MODAL
// ============================================================

function openRequestEditor(endpoint) {
  editorEndpoint = endpoint;
  document.getElementById("editorUrl").value = endpoint.url || "";
  document.getElementById("editorMethod").value = endpoint.method || "POST";
  document.getElementById("editorMode").value = "burst";
  document.getElementById("editorHeaders").value = endpoint.contentType
    ? JSON.stringify({ "Content-Type": endpoint.contentType }, null, 2)
    : "";
  document.getElementById("editorBody").value = endpoint.body || "";
  document.getElementById("editorConcurrency").value = 100;
  document.getElementById("editorDelay").value = 0;
  document.getElementById("editorCsrfType").value = "none";
  document.getElementById("editorCsrfName").value = "";
  document.getElementById("editorOverlay").style.display = "flex";
}

function closeRequestEditor() {
  document.getElementById("editorOverlay").style.display = "none";
  editorEndpoint = null;
}

async function fireFromEditor() {
  if (!editorEndpoint) return;

  const headersText = document.getElementById("editorHeaders").value.trim();
  let headers = {};
  if (headersText) {
    try {
      headers = JSON.parse(headersText);
    } catch (e) {
      alert("Headers must be valid JSON (or leave the field empty).");
      return;
    }
  }

  const method = document.getElementById("editorMethod").value;
  const mode = document.getElementById("editorMode").value;
  const body = document.getElementById("editorBody").value || null;
  const concurrency =
    parseInt(document.getElementById("editorConcurrency").value) || 100;
  const delay = parseInt(document.getElementById("editorDelay").value) || 0;
  const csrfType = document.getElementById("editorCsrfType").value;
  const csrfName = document.getElementById("editorCsrfName").value.trim();
  const csrfSource =
    csrfType !== "none" && csrfName ? { type: csrfType, name: csrfName } : null;

  const endpoint = { ...editorEndpoint, method };
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;

  const action = mode === "advanced" ? "trigger_race_advanced" : "trigger_race";
  await chrome.runtime.sendMessage({
    action,
    tabId: tab.id,
    endpoint,
    options: { concurrency, delay, mode, headers, body, csrfSource },
  });

  const log = document.getElementById("activityLog");
  log.innerHTML += `[${new Date().toLocaleTimeString()}] 🚀 Racing (edited): ${escapeHtml(endpoint.url)}\n`;
  log.scrollTop = log.scrollHeight;

  closeRequestEditor();
  setTimeout(refreshData, 500);
}

// ============================================================
// RESPONSE DRILL-DOWN MODAL
// ============================================================

function openResponsesModal(result) {
  const body = document.getElementById("responsesBody");
  const responses = result?.responses || [];

  if (responses.length === 0) {
    body.innerHTML =
      '<tr><td colspan="4" class="empty-cell">No individual response data was recorded for this race (it may have been trimmed to save storage after a browser restart).</td></tr>';
  } else {
    body.innerHTML = responses
      .map((r) => {
        const statusClass =
          r.status >= 200 && r.status < 300
            ? "medium"
            : r.status === 0
              ? "critical"
              : "high";
        return `<tr>
          <td>${r.index ?? "—"}</td>
          <td><span class="${statusClass}">${r.status || "ERR"}</span></td>
          <td>${typeof r.duration === "number" ? r.duration.toFixed(1) + "ms" : "—"}</td>
          <td class="response-body-preview" title="${escapeHtml(r.body || r.error || "")}">${escapeHtml((r.body || r.error || "").substring(0, 120))}</td>
        </tr>`;
      })
      .join("");
  }

  document.getElementById("responsesOverlay").style.display = "flex";
}

function closeResponsesModal() {
  document.getElementById("responsesOverlay").style.display = "none";
}

// ============================================================

async function exportReport() {
  const resp = await chrome.runtime.sendMessage({ action: "get_status" });
  const report = {
    generatedAt: new Date().toISOString(),
    tool: "Race Trigger v2.1",
    totalEndpoints: resp.candidates?.length || 0,
    totalRaces: resp.results?.length || 0,
    vulnerabilitiesFound: resp.results?.filter((r) => r.success)?.length || 0,
    endpoints: resp.candidates || [],
    results: resp.results || [],
  };

  const blob = new Blob([JSON.stringify(report, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `race-trigger-report-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

async function clearAll() {
  await chrome.runtime.sendMessage({ action: "clear_results" });
  refreshData();
  document.getElementById("activityLog").innerHTML =
    "[System] Cleared all data\n";
}
