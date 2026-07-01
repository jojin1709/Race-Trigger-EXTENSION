// ============================================================
// Race Trigger v2.0 - Full Dashboard Controller
// ============================================================

let refreshInterval = null;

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
});

async function refreshData() {
  try {
    const resp = await chrome.runtime.sendMessage({ action: "get_status" });
    if (!resp) return;

    const endpoints = resp.candidates || [];
    const results = resp.results || [];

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
        <td><button class="race-btn" data-index="${i}">Race</button></td>
      </tr>
    `,
        )
        .join("");

      epBody.querySelectorAll(".race-btn").forEach((btn) => {
        btn.addEventListener("click", () =>
          triggerFromPanel(endpoints[Number(btn.dataset.index)]),
        );
      });
    }

    // Results table
    const resBody = document.getElementById("resultsBody");
    if (results.length === 0) {
      resBody.innerHTML =
        '<tr><td colspan="5" class="empty-cell">No race results yet. Trigger an exploit from the Endpoints table above.</td></tr>';
    } else {
      resBody.innerHTML = results
        .slice(0, 50)
        .map((r) => {
          const anomalies = r.anomalies || [];
          const topAnomaly = anomalies[0];
          return `<tr>
        <td style="max-width:300px;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(r.endpoint?.url || "?")}</td>
        <td>${topAnomaly ? `<span class="${(topAnomaly.severity || "medium").toLowerCase()}">${escapeHtml(topAnomaly.type)}</span>` : "—"}</td>
        <td>${r.raceWindow ? r.raceWindow.totalSpread?.toFixed(1) + "ms" : "—"}</td>
        <td>${r.success ? '<span class="critical">⚠ VULN</span>' : '<span style="color:var(--text-secondary);">Clean</span>'}</td>
        <td>${r.timestamp ? new Date(r.timestamp).toLocaleTimeString() : "—"}</td>
      </tr>`;
        })
        .join("");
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

async function exportReport() {
  const resp = await chrome.runtime.sendMessage({ action: "get_status" });
  const report = {
    generatedAt: new Date().toISOString(),
    tool: "Race Trigger v2.0",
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
