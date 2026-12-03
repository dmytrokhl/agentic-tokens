import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserEventsToHar, exportBrowserEvidence } from "../certification-har.js";

const protocol = (method, params, source = { tabId: 1 }) => ({ type: "protocol", method, params, source, recordedAt: "2026-11-24T12:00:00Z" });
const request = (id, url, extra = {}, source) => protocol("Network.requestWillBeSent", {
  requestId: id, frameId: "main", timestamp: 10, wallTime: 1795521600, type: "Fetch",
  request: { method: "POST", url, headers: { "Content-Type": "application/json" }, postData: '{"private":"retained"}' }, ...extra,
}, source);

test("HAR retains request and response bodies, extra headers, queries and binary data", () => {
  const events = [
    { type: "ready", scope: { tabId: 1 } },
    { type: "frameTree", source: { tabId: 1 }, frameTree: { frame: { id: "main" } } },
    protocol("Network.requestWillBeSentExtraInfo", { requestId: "r", headers: { Authorization: "Bearer synthetic-private" } }),
    request("r", "https://issuer.test/pay?reference=full%20value"),
    protocol("Network.responseReceivedExtraInfo", { requestId: "r", statusCode: 200, headers: { "Set-Cookie": "first=full\nsecond=full" } }),
    protocol("Network.responseReceived", { requestId: "r", timestamp: 10.2, response: { status: 200, mimeType: "application/octet-stream", headers: { "X-Proof": "retained" }, protocol: "h2" } }),
    protocol("Network.loadingFinished", { requestId: "r", timestamp: 10.5, encodedDataLength: 123 }),
    { type: "responseBody", source: { tabId: 1 }, requestId: "r", chunks: ["AP8=", "AYA="], base64Encoded: true },
  ];
  const har = browserEventsToHar(events);
  const entry = har.log.entries[0];
  assert.equal(har.log.version, "1.2");
  assert.equal(entry._capture.context, "main");
  assert.equal(entry.time, 500);
  assert.equal(entry.request.postData.text, '{"private":"retained"}');
  assert.deepEqual(entry.request.queryString, [{ name: "reference", value: "full value" }]);
  assert.ok(entry.request.headers.some(item => item.name === "Authorization" && item.value === "Bearer synthetic-private"));
  assert.ok(entry.request.headers.some(item => item.name === "Content-Type"));
  assert.equal(entry.response.headers.filter(item => item.name === "Set-Cookie").length, 2);
  assert.ok(entry.response.headers.some(item => item.name === "X-Proof"));
  assert.equal(entry.response.content.text, "AP8BgA==");
  assert.equal(entry.response.content.size, 4);
  assert.deepEqual(entry._capture.unavailable, []);
});

test("redirect hops remain separate and incomplete responses retain explicit missing-data metadata", () => {
  const events = [request("r", "https://issuer.test/redirect"), request("r", "https://issuer.test/final", {
    timestamp: 11, redirectResponse: { status: 302, headers: { Location: "https://issuer.test/final" } },
  }), protocol("Network.loadingFailed", { requestId: "r", timestamp: 12, errorText: "connection lost" })];
  const entries = browserEventsToHar(events).log.entries;
  assert.equal(entries.length, 2);
  assert.equal(entries[0].response.status, 302);
  assert.equal(entries[0].response.redirectURL, "https://issuer.test/final");
  assert.ok(entries[0]._capture.unavailable.includes("Response body was not captured."));
  assert.equal(entries[1]._capture.failure.errorText, "connection lost");
  assert.equal(entries[1].response.status, 0);
});

test("popup and iframe contexts use tab and frame identity rather than URL guesses", () => {
  const events = [{ type: "ready", scope: { tabId: 1 } },
    { type: "frameTree", source: { tabId: 1 }, frameTree: { frame: { id: "main" }, childFrames: [{ frame: { id: "embedded" } }] } },
    { type: "targetAttached", source: { tabId: 1, sessionId: "isolated-frame" }, targetType: "iframe" },
    request("main", "https://same.test", {}, { tabId: 1 }),
    request("iframe", "https://same.test", { frameId: "embedded" }, { tabId: 1 }),
    request("isolated", "https://same.test", {}, { tabId: 1, sessionId: "isolated-frame" }),
    request("popup", "https://same.test", {}, { tabId: 2 }),
    request("unknown", "https://same.test", { frameId: "unidentified" }, { tabId: 1 }),
  ];
  const har = browserEventsToHar(events, { gaps: [{ reason: "Capture disconnected" }], enabled: true, browser: { state: "stopped" } });
  assert.deepEqual(har.log.entries.map(entry => entry._capture.context), ["main", "iframe", "iframe", "popup", "unknown"]);
  assert.equal(har.log._unknownContextEntries, 1);
  assert.equal(har.log._captureGaps[0].reason, "Capture disconnected");
  assert.equal(har.log._apiRecordingActive, true);
  assert.equal(har.log._browserState, "stopped");
});

test("iframe navigation events retain bodies, headers and timing across debugger sessions", () => {
  const root = { tabId: 1 }, frame = { tabId: 1, sessionId: "frame" };
  const events = [
    { type: "ready", scope: { tabId: 1 } },
    protocol("Page.frameAttached", { frameId: "embedded" }, root),
    protocol("Network.requestWillBeSentExtraInfo", { requestId: "navigation", headers: { Cookie: "private-cookie" } }, frame),
    request("navigation", "https://issuer.test/auth?session=full", { frameId: "embedded" }, root),
    protocol("Network.responseReceived", { requestId: "navigation", timestamp: 10.2,
      response: { url: "https://issuer.test/auth?session=full", status: 200, headers: { "X-Proof": "full" } } }, frame),
    protocol("Network.responseReceivedExtraInfo", { requestId: "navigation", statusCode: 200,
      headers: { "Set-Cookie": "session=private" } }, frame),
    protocol("Network.loadingFinished", { requestId: "navigation", timestamp: 10.5 }, frame),
    { type: "responseBody", source: frame, requestId: "navigation", url: "https://issuer.test/auth?session=full", body: "issuer html" },
  ];
  const har = browserEventsToHar(events), entry = har.log.entries[0];
  assert.equal(entry._capture.context, "iframe");
  assert.equal(entry.response.content.text, "issuer html");
  assert.equal(entry.time, 500);
  assert.equal(entry.request.headers.find(header => header.name === "Cookie").value, "private-cookie");
  assert.equal(entry.response.headers.find(header => header.name === "Set-Cookie").value, "session=private");
  assert.equal(entry.request.url, "https://issuer.test/auth?session=full");
  assert.deepEqual(entry._capture.unavailable, []);
  assert.deepEqual(har.log._orphanRequestIds, []);
  assert.equal(har.log._reconciledEvents, 5);
  assert.equal(har.log._incompleteRequests, 0);
});

test("request IDs never join different tabs or ambiguous sessions", () => {
  const events = [request("same", "https://issuer.test/one", {}, { tabId: 1, sessionId: "one" }),
    request("same", "https://issuer.test/two", {}, { tabId: 1, sessionId: "two" }),
    { type: "responseBody", source: { tabId: 1 }, requestId: "same", body: "ambiguous" },
    { type: "responseBody", source: { tabId: 2 }, requestId: "same", body: "another-tab" },
    { type: "responseBody", source: { tabId: 1, sessionId: "one" }, requestId: "same", body: "exact" }];
  const har = browserEventsToHar(events);
  assert.equal(har.log.entries[0].response.content.text, "exact");
  assert.equal(har.log.entries[1].response.content.text, undefined);
  assert.deepEqual(har.log._orphanRequestIds, ["1:root:same", "2:root:same"]);
});

test("redirect bodies and early body events use their own request hop", () => {
  const events = [
    { type: "responseBody", source: { tabId: 1, sessionId: "child" }, requestId: "r", url: "https://issuer.test/final", body: "final html" },
    request("r", "https://issuer.test/start"),
    request("r", "https://issuer.test/final", { timestamp: 11, redirectResponse: { status: 302, headers: { Location: "https://issuer.test/final" } } }),
    { type: "responseBody", source: { tabId: 1 }, requestId: "r", url: "https://issuer.test/start", body: "redirect html" },
    protocol("Network.responseReceived", { requestId: "r", timestamp: 12, response: { status: 200, headers: {} } }),
    protocol("Network.loadingFinished", { requestId: "r", timestamp: 13 }),
  ];
  const entries = browserEventsToHar(events).log.entries;
  assert.equal(entries[0].response.status, 302);
  assert.equal(entries[0].response.content.text, "redirect html");
  assert.equal(entries[1].response.status, 200);
  assert.equal(entries[1].response.content.text, "final html");
});

test("redirects without extra-info events do not take headers from the next hop", () => {
  const events = [request("r", "https://issuer.test/start"),
    request("r", "https://issuer.test/final", { timestamp: 11, redirectHasExtraInfo: false,
      redirectResponse: { status: 302, headers: { Location: "https://issuer.test/final" } } }),
    protocol("Network.requestWillBeSentExtraInfo", { requestId: "r", headers: { Authorization: "final-only" } }),
    protocol("Network.responseReceivedExtraInfo", { requestId: "r", statusCode: 200, headers: { "Set-Cookie": "final-only" } }),
    protocol("Network.responseReceived", { requestId: "r", hasExtraInfo: true, response: { status: 200, headers: {} } }),
  ];
  const [start, final] = browserEventsToHar(events).log.entries;
  assert.equal(start.response.status, 302);
  assert.ok(!start.request.headers.some(header => header.name === "Authorization"));
  assert.ok(!start.response.headers.some(header => header.name === "Set-Cookie"));
  assert.equal(final.response.status, 200);
  assert.equal(final.request.headers.find(header => header.name === "Authorization").value, "final-only");
  assert.equal(final.response.headers.find(header => header.name === "Set-Cookie").value, "final-only");
});

test("filtered HAR files count only their own requests with missing data", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "visa-har-export-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "fixture.browser.jsonl");
  const events = [{ type: "ready", scope: { tabId: 1 } },
    { type: "frameTree", source: { tabId: 1 }, frameTree: { frame: { id: "main" } } },
    request("main", "https://demo.test"), request("popup", "https://issuer.test", {}, { tabId: 2 })];
  writeFileSync(path, events.map(event => JSON.stringify(event)).join("\n"));
  const result = exportBrowserEvidence(path);
  assert.equal(result.incompleteRequests, 2);
  assert.equal(JSON.parse(readFileSync(result.files.iframeHar)).log._incompleteRequests, 0);
  assert.equal(JSON.parse(readFileSync(result.files.popupHar)).log._incompleteRequests, 1);
});
