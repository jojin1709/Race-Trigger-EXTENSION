// ============================================================
// Race Trigger v2.0 - Web Worker (SharedArrayBuffer mode)
// ============================================================

function createAbortSignal(ms) {
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), ms);
  return ctrl.signal;
}

self.onmessage = function(e) {
  const { type, id, endpoint, method, headers, body, startIndex, count, sab } = e.data;
  
  if (type !== 'start') return;
  
  const results = [];
  const promises = [];
  const sabView = sab ? new Int32Array(sab) : null;
  
  const fetchOpts = {
    method: method || 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Race-Worker': id.toString(),
      ...(headers || {})
    },
    credentials: 'include',
    mode: 'cors',
    cache: 'no-store',
    // Prevent request coalescing
    'X-Request-Id': () => Math.random().toString(36).substring(2)
  };
  
  if (body) fetchOpts.body = body;
  
  // Atomic counter for true parallelism measurement
  if (sabView) {
    // Signal we're ready
    // sabView[0] is our atomic counter
  }
  
  for (let i = 0; i < count; i++) {
    const idx = startIndex + i;
    const t0 = performance.now();
    
    promises.push(
      fetch(endpoint, {
        method: fetchOpts.method,
        headers: {
          ...fetchOpts.headers,
          'X-Race-Burst-Id': `${Date.now()}-${idx}-${Math.random()}`
        },
        body: fetchOpts.body,
        credentials: fetchOpts.credentials,
        mode: fetchOpts.mode,
        cache: 'no-store',
        signal: createAbortSignal(30000)
      })
      .then(async resp => {
        const t1 = performance.now();
        const text = await resp.text();
        return {
          index: idx,
          workerId: id,
          status: resp.status,
          statusText: resp.statusText,
          headers: Object.fromEntries(resp.headers.entries()),
          body: text.substring(0, 5000),
          timestamp: t0,
          duration: t1 - t0,
          bodyHash: hashCode(text)
        };
      })
      .catch(err => ({
        index: idx,
        workerId: id,
        status: 0,
        error: err.message,
        timestamp: t0,
        duration: performance.now() - t0
      }))
    );
  }
  
  Promise.all(promises).then(allResults => {
    self.postMessage({ 
      type: 'results', 
      results: allResults,
      workerId: id,
      workerStats: {
        count,
        startIndex,
        completedAt: Date.now()
      }
    });
  });
};

function hashCode(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash |= 0;
  }
  return hash;
}