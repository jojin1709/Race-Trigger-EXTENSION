const test = require("node:test");
const assert = require("node:assert/strict");
const {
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
} = require("../lib/race-logic.js");

test("decodeRequestBody: formData is encoded as application/x-www-form-urlencoded", () => {
  const result = decodeRequestBody({
    formData: { code: ["SAVE20"], qty: ["2"] },
  });
  assert.equal(result, "code=SAVE20&qty=2");
});

test("decodeRequestBody: raw bytes are decoded as UTF-8 text", () => {
  const bytes = new TextEncoder().encode('{"code":"SAVE20"}');
  const result = decodeRequestBody({ raw: [{ bytes: bytes.buffer }] });
  assert.equal(result, '{"code":"SAVE20"}');
});

test("decodeRequestBody: returns null when there is nothing to decode", () => {
  assert.equal(decodeRequestBody(null), null);
  assert.equal(decodeRequestBody({}), null);
});

test("guessContentType: detects JSON bodies", () => {
  assert.equal(guessContentType('{"a":1}'), "application/json");
  assert.equal(guessContentType("[1,2,3]"), "application/json");
});

test("guessContentType: falls back to form-urlencoded for everything else", () => {
  assert.equal(
    guessContentType("a=1&b=2"),
    "application/x-www-form-urlencoded",
  );
  assert.equal(
    guessContentType("{not valid json"),
    "application/x-www-form-urlencoded",
  );
});

test("guessContentType: null body has no content type", () => {
  assert.equal(guessContentType(null), null);
  assert.equal(guessContentType(""), null);
});

test("isGraphQLMutationBody: detects a mutation query", () => {
  assert.equal(
    isGraphQLMutationBody(
      '{"query":"mutation { redeemCoupon(code: \\"X\\") { ok } }"}',
    ),
    true,
  );
});

test("isGraphQLMutationBody: ignores queries (read-only)", () => {
  assert.equal(isGraphQLMutationBody('{"query":"query { me { id } }"}'), false);
});

test("isGraphQLMutationBody: detects mutation via operationName", () => {
  assert.equal(
    isGraphQLMutationBody('{"operationName":"ApplyMutation","query":"..."}'),
    true,
  );
});

test("isGraphQLMutationBody: false for non-JSON or missing body", () => {
  assert.equal(isGraphQLMutationBody(null), false);
  assert.equal(isGraphQLMutationBody("not json"), false);
});

test("isRaceCandidate: GET requests are never candidates", () => {
  assert.equal(
    isRaceCandidate({ url: "https://x.com/api/cart/add", method: "GET" }),
    null,
  );
});

test("isRaceCandidate: matches known signature patterns", () => {
  const match = isRaceCandidate({
    url: "https://shop.example.com/api/cart/add",
    method: "POST",
  });
  assert.ok(match);
  assert.equal(match.type, "cart");
});

test("isRaceCandidate: GraphQL mutation body takes priority over URL matching", () => {
  const match = isRaceCandidate({
    url: "https://shop.example.com/api",
    method: "POST",
    bodyString: '{"query":"mutation { addToCart(id: 1) { ok } }"}',
  });
  assert.ok(match);
  assert.equal(match.type, "graphql");
});

test("isRaceCandidate: unrelated endpoints are not candidates", () => {
  assert.equal(
    isRaceCandidate({
      url: "https://example.com/static/logo.png",
      method: "POST",
    }),
    null,
  );
});

test("analyzeRaceWindow: null with fewer than 2 timestamped responses", () => {
  assert.equal(analyzeRaceWindow([{ timestamp: 1 }]), null);
  assert.equal(analyzeRaceWindow([]), null);
});

test("analyzeRaceWindow: computes spread and classification", () => {
  const result = analyzeRaceWindow([
    { timestamp: 100, duration: 10 },
    { timestamp: 110, duration: 5 },
    { timestamp: 130, duration: 8 },
  ]);
  assert.equal(result.totalSpread, 30);
  assert.equal(result.requestCount, 3);
  assert.equal(result.analysis, "CRITICAL_WINDOW");
});

test("analyzeRaceWindow: wider spreads classify as WIDE_WINDOW", () => {
  const result = analyzeRaceWindow([{ timestamp: 100 }, { timestamp: 5100 }]);
  assert.equal(result.analysis, "WIDE_WINDOW");
});

test("detectAnomalies: flags multiple unique successful responses", () => {
  const anomalies = detectAnomalies(
    [
      { status: 200, body: "ok-1" },
      { status: 200, body: "ok-2" },
      { status: 409, body: "conflict" },
    ],
    { url: "https://x.com/api/coupon/redeem" },
  );
  const types = anomalies.map((a) => a.type);
  assert.ok(types.includes("MULTIPLE_SUCCESS"));
  assert.ok(types.includes("MIXED_STATUS"));
});

test("detectAnomalies: flags duplicate identical success bodies", () => {
  const anomalies = detectAnomalies(
    [
      { status: 200, body: "same-body" },
      { status: 200, body: "same-body" },
    ],
    { url: "https://x.com/api/vote" },
  );
  assert.ok(anomalies.some((a) => a.type === "DUPLICATE_APPLICATION"));
});

test("detectAnomalies: no anomalies for a single clean response", () => {
  const anomalies = detectAnomalies([{ status: 200, body: "ok" }], {
    url: "https://x.com/api/vote",
  });
  assert.deepEqual(anomalies, []);
});

test("simpleHash: same input always hashes the same, different inputs differ", () => {
  assert.equal(simpleHash("hello"), simpleHash("hello"));
  assert.notEqual(simpleHash("hello"), simpleHash("world"));
  assert.equal(simpleHash(null), "empty");
});

test("normalizeHostname: extracts lowercase hostname", () => {
  assert.equal(
    normalizeHostname("https://Example.COM/path?x=1"),
    "example.com",
  );
  assert.equal(normalizeHostname("not a url"), null);
});

test("isInScope: disabled scope allows everything (back-compat default)", () => {
  assert.equal(isInScope("https://anything.com/x", [], false), true);
  assert.equal(isInScope("https://anything.com/x", ["other.com"], false), true);
});

test("isInScope: enabled scope restricts to listed domains and subdomains", () => {
  assert.equal(isInScope("https://example.com/x", ["example.com"], true), true);
  assert.equal(
    isInScope("https://api.example.com/x", ["example.com"], true),
    true,
  );
  assert.equal(isInScope("https://evil.com/x", ["example.com"], true), false);
});

test("isInScope: enabled scope with empty list allows everything", () => {
  assert.equal(isInScope("https://anything.com/x", [], true), true);
});

test("resolveCsrfToken: reads from a meta tag", () => {
  const fakeDoc = {
    querySelector: (selector) => {
      assert.equal(selector, 'meta[name="csrf-token"]');
      return { getAttribute: () => "abc123" };
    },
  };
  const token = resolveCsrfToken(
    { type: "meta", name: "csrf-token" },
    fakeDoc,
    "",
  );
  assert.equal(token, "abc123");
});

test("resolveCsrfToken: reads from a cookie", () => {
  const token = resolveCsrfToken(
    { type: "cookie", name: "XSRF-TOKEN" },
    null,
    "session=xyz; XSRF-TOKEN=tok-456; other=1",
  );
  assert.equal(token, "tok-456");
});

test("resolveCsrfToken: returns null when source is missing/incomplete", () => {
  assert.equal(resolveCsrfToken(null, null, ""), null);
  assert.equal(resolveCsrfToken({ type: "meta" }, null, ""), null);
});

test("applyCsrfToken: substitutes every {{CSRF}} placeholder", () => {
  assert.equal(
    applyCsrfToken("code=SAVE20&csrf={{CSRF}}&x={{CSRF}}", "tok"),
    "code=SAVE20&csrf=tok&x=tok",
  );
});

test("applyCsrfToken: leaves text untouched when there's no token", () => {
  assert.equal(applyCsrfToken("body={{CSRF}}", null), "body={{CSRF}}");
});
