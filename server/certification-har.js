import { constants, openSync, closeSync, readFileSync, writeFileSync } from "node:fs";

const headers = (value = {}) => Object.entries(value).flatMap(([name, value]) => String(value).split("\n").map((value) => ({ name, value })));
const header = (items, name) => items.find((item) => item.name.toLowerCase() === name)?.value || "";
const sourceKey = (source = {}) => `${source.tabId}:${source.sessionId || "root"}`;
const eventId = (event) => event.params?.requestId || event.requestId;
const tabRequestKey = (event) => `${event.source?.tabId}:${eventId(event)}`;
const chainKey = (event) => `${sourceKey(event.source)}:${eventId(event)}`;
const duration = (start, end) => Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, (end - start) * 1000) : -1;

function contextFor(item, rootTab, rootFrames, childFrames, targets) {
  if (rootTab === undefined) return "unknown";
  if (item.source.tabId !== rootTab) return "popup";
  if (targets.get(sourceKey(item.source)) === "iframe" || childFrames.has(item.frameId)) return "iframe";
  return rootFrames.has(item.frameId) ? "main" : "unknown";
}

function harEntry(item, context) {
  const req = item.request;
  const res = item.response || {};
  const requestHeaders = headers({ ...req.headers, ...item.requestExtra?.headers });
  const responseHeaders = headers({ ...res.headers, ...item.responseExtra?.headers });
  let queryString = [];
  try { queryString = [...new URL(req.url).searchParams].map(([name, value]) => ({ name, value })); } catch {}
  const responseContent = { size: 0, mimeType: res.mimeType || header(responseHeaders, "content-type"), _sizeUnknown: !item.body };
  if (item.body) {
    responseContent.text = item.body.chunks
      ? Buffer.concat(item.body.chunks.map((chunk) => Buffer.from(chunk, "base64"))).toString("base64") : item.body.body;
    if (item.body.base64Encoded) responseContent.encoding = "base64";
    responseContent.size = Buffer.byteLength(responseContent.text || "", item.body.base64Encoded ? "base64" : "utf8");
  }
  const timing = res.timing;
  const phase = (a, b) => timing && timing[a] >= 0 && timing[b] >= 0 ? Math.max(0, timing[b] - timing[a]) : -1;
  const timings = { blocked: -1, dns: phase("dnsStart", "dnsEnd"), connect: phase("connectStart", "connectEnd"),
    ssl: phase("sslStart", "sslEnd"), send: phase("sendStart", "sendEnd"), wait: phase("sendEnd", "receiveHeadersEnd"),
    receive: duration(item.responseTimestamp, item.end) };
  if (timing) {
    const starts = [timing.dnsStart, timing.connectStart, timing.sendStart].filter((value) => value >= 0);
    if (starts.length) timings.blocked = Math.min(...starts);
  }
  const request = { method: req.method, url: req.url, httpVersion: res.protocol || "", headers: requestHeaders,
    queryString, cookies: [], headersSize: -1, bodySize: -1 };
  const body = item.postData ?? req.postData;
  if (body !== undefined) {
    request.postData = { mimeType: header(requestHeaders, "content-type"), text: body };
    request.bodySize = Buffer.byteLength(body);
  }
  const unavailable = [];
  if (!item.response) unavailable.push("Response metadata was not captured.");
  if (!item.body && ![101, 204, 205, 304].includes(res.status) && req.method !== "HEAD") unavailable.push("Response body was not captured.");
  if (req.hasPostData && body === undefined) unavailable.push("Request body was not captured.");
  if (item.end === undefined) unavailable.push("Request completion timing was not captured.");
  return { startedDateTime: item.started, time: Math.max(0, duration(item.timestamp, item.end)), request,
    response: { status: item.responseExtra?.statusCode ?? res.status ?? 0, statusText: res.statusText || "", httpVersion: res.protocol || "",
      headers: responseHeaders, cookies: [], content: responseContent, redirectURL: header(responseHeaders, "location"),
      headersSize: -1, bodySize: item.encodedDataLength ?? -1 }, cache: {}, timings,
    ...(res.remoteIPAddress ? { serverIPAddress: res.remoteIPAddress } : {}),
    _capture: { context, source: item.source, frameId: item.frameId, requestId: item.requestId,
      resourceType: item.resourceType, initiator: item.initiator, unavailable, failure: item.failure,
      cookiesRepresentation: "Original Cookie and Set-Cookie headers are retained without filtering.",
      cdpTiming: timing, requestExtraInfo: item.requestExtra, responseExtraInfo: item.responseExtra } };
}

function requestChains(events) {
  const chains = new Map(), owners = new Map();
  for (const [index, event] of events.entries()) {
    if (event.method !== "Network.requestWillBeSent") continue;
    const key = chainKey(event), p = event.params;
    if (!chains.has(key)) {
      const chain = { hops: [], requestExtra: [], responseExtra: [] };
      chains.set(key, chain);
      const candidates = owners.get(tabRequestKey(event)) || new Set();
      candidates.add(chain); owners.set(tabRequestKey(event), candidates);
    }
    const chain = chains.get(key), previous = chain.hops.at(-1);
    if (p.redirectResponse && previous) {
      previous.response = p.redirectResponse; previous.end = p.timestamp; previous.hasExtraInfo = p.redirectHasExtraInfo;
    }
    chain.hops.push({ source: event.source, requestId: p.requestId, frameId: p.frameId, resourceType: p.type, initiator: p.initiator,
      request: p.request, timestamp: p.timestamp, eventIndex: index,
      started: Number.isFinite(p.wallTime) ? new Date(p.wallTime * 1000).toISOString() : event.recordedAt });
  }
  return { chains, owners };
}

function applyRequestEvent(chain, event, index) {
  const p = event.params || {};
  if (event.method === "Network.requestWillBeSentExtraInfo") chain.requestExtra.push(p);
  if (event.method === "Network.responseReceivedExtraInfo") chain.responseExtra.push(p);
  const url = event.url || p.response?.url;
  const candidates = url ? chain.hops.filter((hop) => hop.request.url === url) : chain.hops;
  const item = candidates.findLast((hop) => hop.eventIndex <= index) || candidates[0];
  if (!item) return false;
  if (event.method === "Network.responseReceived") {
    item.response = p.response; item.responseTimestamp = p.timestamp; item.hasExtraInfo = p.hasExtraInfo;
  }
  if (["Network.loadingFinished", "Network.loadingFailed"].includes(event.method)) {
    item.end = p.timestamp; item.encodedDataLength = p.encodedDataLength;
    if (event.method === "Network.loadingFailed") item.failure = p;
  }
  if (event.type === "requestBody") item.postData = event.postData;
  if (event.type === "responseBody") item.body = event;
  return true;
}

export function browserEventsToHar(events, evidence = {}) {
  const { chains, owners } = requestChains(events);
  const rootFrames = new Set(), childFrames = new Set(), targets = new Map(), orphans = new Set();
  const rootTab = events.find((event) => event.type === "ready")?.scope?.tabId;
  const gaps = [...(evidence.gaps || [])];
  let reconciledEvents = 0;
  for (const [index, event] of events.entries()) {
    const source = event.source || {}, p = event.params || {};
    if (event.type === "targetAttached") targets.set(sourceKey(source), event.targetType);
    if (event.type === "frameTree") {
      const visit = (tree, child = false) => {
        (child ? childFrames : rootFrames).add(tree.frame.id);
        for (const nested of tree.childFrames || []) visit(nested, true);
      };
      if (source.tabId === rootTab && !source.sessionId && event.frameTree) visit(event.frameTree);
    }
    if (event.method === "Page.frameAttached") childFrames.add(p.frameId);
    if (event.method === "Page.frameNavigated" && source.tabId === rootTab)
      (p.frame.parentId ? childFrames : rootFrames).add(p.frame.id);
    if (!eventId(event) || event.method === "Network.requestWillBeSent") continue;
    let chain = chains.get(chainKey(event));
    if (!chain) {
      const candidates = owners.get(tabRequestKey(event));
      if (candidates?.size === 1) chain = [...candidates][0];
      if (chain) reconciledEvents++;
    }
    if (!chain || !applyRequestEvent(chain, event, index)) orphans.add(chainKey(event));
  }
  const entries = [];
  for (const chain of chains.values()) {
    let extraIndex = 0;
    for (const item of chain.hops) {
      if (item.hasExtraInfo !== false) {
        item.requestExtra = chain.requestExtra[extraIndex]; item.responseExtra = chain.responseExtra[extraIndex++];
      }
      entries.push(harEntry(item, contextFor(item, rootTab, rootFrames, childFrames, targets)));
    }
  }
  entries.sort((a, b) => a.startedDateTime.localeCompare(b.startedDateTime));
  return { log: { version: "1.2", creator: { name: "VGS Certification Recorder", version: "1.0" }, entries,
    _recordingId: evidence.recordingId, _captureGaps: gaps, _coverage: evidence.coverage || [],
    _browserState: evidence.browser?.state || "unknown", _apiRecordingActive: evidence.enabled ?? null,
    _unknownContextEntries: entries.filter((entry) => entry._capture.context === "unknown").length,
    _orphanRequestIds: [...orphans], _reconciledEvents: reconciledEvents,
    _incompleteRequests: entries.filter((entry) => entry._capture.unavailable.length).length,
    comment: "Generated from captured CDP events. Missing browser evidence cannot be recovered by HAR export. Raw events and messages remain separate files." } };
}

function privateWrite(path, value) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, value); } finally { closeSync(fd); }
}

export function exportBrowserEvidence(trafficPath, evidence = {}) {
  if (!trafficPath.endsWith(".browser.jsonl")) throw new Error("Select a browser.jsonl recording.");
  const prefix = trafficPath.slice(0, -".browser.jsonl".length);
  const events = readFileSync(trafficPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const combined = browserEventsToHar(events, evidence);
  const files = { har: `${prefix}.har`, popupHar: `${prefix}.popup.har`, iframeHar: `${prefix}.iframe.har`, browserText: `${prefix}.browser.txt` };
  privateWrite(files.har, JSON.stringify(combined, null, 2));
  for (const [kind, path] of [["popup", files.popupHar], ["iframe", files.iframeHar]]) {
    const entries = combined.log.entries.filter((entry) => entry._capture.context === kind);
    privateWrite(path, JSON.stringify({ log: { ...combined.log, entries, _contextFilter: kind,
      _incompleteRequests: entries.filter((entry) => entry._capture.unavailable.length).length, _unknownContextEntries: 0 } }, null, 2));
  }
  privateWrite(files.browserText, events.map((event) => JSON.stringify(event, null, 2)).join("\n\n") + "\n");
  return { files, requests: combined.log.entries.length, unknownContextRequests: combined.log._unknownContextEntries,
    incompleteRequests: combined.log._incompleteRequests };
}
