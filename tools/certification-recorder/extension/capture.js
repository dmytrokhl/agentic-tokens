import { installMessages } from "./messages.js";

export class BrowserCapture {
  constructor(api, options) {
    Object.assign(this, options); this.api = api;
    this.binding = `vgsRecorder_${crypto.randomUUID().replaceAll("-", "")}`;
    this.key = `${this.binding}_cleanup`;
    this.sessions = new Map(); this.tabs = new Set(); this.pending = new Set();
    this.attaching = new Map(); this.exclusions = new Map(); this.excludedTabs = new Set();
    this.contexts = new Map();
    this.popupMarkers = new Map();
    this.ownedTabs = new Set();
    this.sequence = 0; this.queue = Promise.resolve(); this.stopping = false; this.failed = false;
    this.eventListener = (source, method, params) => this.track(this.event(source, method, params).catch((error) => {
      if (this.excludedTabs.has(source.tabId)) return;
      if (source.tabId === this.tabId && this.restricted(error)) {
        this.retryRestrictedRoot(source, error);
        return;
      }
      throw error;
    }));
    this.detachListener = (source, reason) => {
      if (!this.tabs.has(source.tabId) || this.stopping) return;
      if (source.tabId !== this.tabId || reason !== "target_closed") this.ownedTabs.delete(source.tabId);
      if (source.tabId === this.tabId && reason === "target_closed") {
        if (!this.recovering) {
          this.recovering = this.recoverRoot(source, reason).finally(() => { this.recovering = null; });
        }
        return;
      }
      if (source.tabId === this.tabId || reason !== "target_closed") { void this.stop(`Chrome detached the recorder: ${reason}`); return; }
      this.emit({ type: "targetDetached", source, reason });
      for (const [key, session] of this.sessions) if (session.source.tabId === source.tabId) {
        for (const [requestId, request] of session.requests) if (!request.complete) this.emit({ type: "gap", reason: "A popup closed with a pending HTTP request.", source, requestId, url: request.url });
        this.sessions.delete(key);
      }
      this.tabs.delete(source.tabId);
    };
    this.tabListener = (tab) => {
      if (this.tabs.has(tab.openerTabId) && !this.tabs.has(tab.id) && !this.excludedTabs.has(tab.id)) this.track(this.attachPopup({ sourceTabId: tab.openerTabId, tabId: tab.id, url: tab.pendingUrl || tab.url }));
    };
    this.popupListener = (details) => {
      if (this.tabs.has(details.sourceTabId) && !this.tabs.has(details.tabId) && !this.excludedTabs.has(details.tabId)) this.track(this.attachPopup(details));
    };
  }
  send(source, method, params = {}) { return this.api.debugger.sendCommand(source, method, params); }
  restricted(error) { return /Cannot access a chrome-extension:\/\/ URL of different extension/i.test(error.message); }
  retryRestrictedRoot(source, error) {
    if (this.stopping) return;
    if (!this.restrictedRoot) this.emit({ type: "gap", source,
      reason: "Chrome blocked tab debugging because another extension injected a restricted frame. Capture will resume when access returns. Traffic during this interval is unavailable.",
      details: error.message });
    this.restrictedRoot = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      if (!this.stopping) this.recovering = this.recoverRoot(source, "target_closed").finally(() => { this.recovering = null; });
    }, 500);
  }
  async recoverRoot(source, reason) {
    try {
      const tab = await this.api.tabs.get(this.tabId);
      if (this.stopping) return;
      if (new URL(tab.url || tab.pendingUrl).origin !== this.origin) throw new Error("The recording tab left its environment.");
      let attached = true;
      try { await this.send({ tabId: this.tabId }, "Runtime.getIsolateId"); }
      catch (error) {
        if (this.restricted(error)) throw error;
        attached = false;
        this.ownedTabs.delete(this.tabId);
      }
      if (this.stopping) return;
      if (attached && !this.restrictedRoot) {
        this.emit({ type: "targetDetached", source, reason, rootCaptureActive: true });
        return;
      }
      if (!attached) {
        if (!this.restrictedRoot) this.emit({ type: "gap", source, reason: "Chrome closed the recording target. Browser capture is reconnecting; traffic during this interval may be missing." });
        await this.api.debugger.detach({ tabId: this.tabId }).catch(() => {});
        await this.api.debugger.attach({ tabId: this.tabId }, "1.3");
        this.ownedTabs.add(this.tabId);
      }
      if (this.stopping) {
        if (!attached) {
          try { await this.api.debugger.detach({ tabId: this.tabId }); this.ownedTabs.delete(this.tabId); } catch { /* Stop retries owned attachments. */ }
        }
        return;
      }
      for (const [key, session] of this.sessions) if (session.source.tabId === this.tabId) this.sessions.delete(key);
      await this.initialize({ tabId: this.tabId }, "page");
      clearTimeout(this.reconnectTimer);
      this.restrictedRoot = false;
      this.emit({ type: "targetReconnected", source, reason: "Chrome restored access to the recording tab. Earlier capture gaps remain unavailable." });
    } catch (error) {
      if (this.restricted(error) || (this.restrictedRoot && /Another debugger is already attached/i.test(error.message))) {
        this.retryRestrictedRoot(source, error); return;
      }
      void this.stop(`Chrome detached the recorder: ${reason}. ${error.message}`);
    }
  }
  isPeerURL(value) {
    try { const origin = new URL(value).origin; return origin !== this.origin && (this.demoOrigins || []).includes(origin); }
    catch { return false; }
  }
  async releasePeerTab(tabId) {
    if (this.exclusions.has(tabId)) return this.exclusions.get(tabId);
    if (tabId === this.tabId) {
      void this.stop("This tab moved to another configured environment. Browser capture was stopped to keep evidence separate.");
      return;
    }
    this.excludedTabs.add(tabId);
    if (!this.tabs.has(tabId) && !this.attaching.has(tabId)) return;
    this.tabs.delete(tabId);
    const release = (async () => {
      await this.attaching.get(tabId)?.catch(() => {});
      for (const [key, session] of this.sessions) if (session.source.tabId === tabId) {
        for (const identifier of session.scripts) await this.send(session.source, "Page.removeScriptToEvaluateOnNewDocument", { identifier }).catch(() => {});
        await this.send(session.source, "Runtime.enable").catch(() => {});
        for (const contextId of session.contexts) await this.send(session.source, "Runtime.evaluate", { contextId, awaitPromise: true,
          expression: `globalThis[${JSON.stringify(this.key)}]?.()` }).catch(() => {});
        await this.send(session.source, "Runtime.removeBinding", { name: this.binding }).catch(() => {});
        this.sessions.delete(key);
      }
      try { await this.api.debugger.detach({ tabId }); this.ownedTabs.delete(tabId); } catch { /* Stop retries owned attachments. */ }
      this.emit({ type: "tabScopeExcluded", tabId, reason: "Another configured environment owns this tab." });
    })();
    this.exclusions.set(tabId, release);
    return release;
  }
  sessionKey(source) { return `${source.tabId}:${source.sessionId || "root"}`; }
  track(task) {
    const wrapped = Promise.resolve(task).catch((error) => this.emit({ type: "gap", reason: error.message }));
    this.pending.add(wrapped); void wrapped.finally(() => this.pending.delete(wrapped)); return wrapped;
  }
  async transport(operation, body) {
    const results = await this.api.scripting.executeScript({ target: { tabId: this.tabId, frameIds: [0] }, world: "MAIN",
      func: async (origin, recordingId, token, operation, body) => {
        if (location.origin !== origin || location.pathname !== "/" || new URLSearchParams(location.search).get("flow") !== "visa-eu-dummy-agent") throw new Error("The recording demo tab navigated away.");
        const response = await fetch(`/api/certification/recording/${operation}`, { method: "POST", cache: "no-store",
          signal: AbortSignal.timeout(10000),
          headers: { "Content-Type": "application/json", "X-Recording-Token": token }, body: JSON.stringify({ ...body, recordingId }) });
        if (!response.ok) throw new Error(`Recording transport failed (${response.status}).`);
        return response.json();
      }, args: [this.origin, this.recordingId, this.token, operation, body] });
    const result = results[0];
    if (!result?.result || result.error) throw new Error(result?.error?.message || "The recording transport did not acknowledge the upload.");
    return result.result;
  }
  emit(event) {
    if (this.failed) return;
    this.probe?.observe(event);
    if (event.type === "postMessage" && event.documentURL === "about:blank" && event.origin === this.origin
      && event.source?.relation === "opener" && event.data?.recorderPopup && event.sourceTarget?.tabId !== this.tabId) {
      this.popupMarkers.set(event.data.recorderPopup, event.sourceTarget?.tabId);
    }
    const bytes = new TextEncoder().encode(JSON.stringify({ ...event, recordedAt: new Date().toISOString() }));
    this.queue = this.queue.then(async () => {
      for (let index = 0; index < bytes.length; index += 32768) {
        const data = btoa(String.fromCharCode(...bytes.subarray(index, index + 32768)));
        const packet = { sequence: this.sequence, data, final: index + 32768 >= bytes.length };
        let result;
        for (let attempt = 0; attempt < 3; attempt++) {
          try { result = await this.transport("events", packet); break; }
          catch (error) { if (attempt === 2) throw error; }
        }
        if (result.nextSequence !== this.sequence + 1) throw new Error("The recorder did not acknowledge the event sequence.");
        this.sequence++;
      }
    }).catch((error) => {
      if (!this.failed) { this.failed = true; void this.stop(`Browser evidence upload failed: ${error.message}`); }
    });
  }
  async start() {
    this.api.debugger.onEvent.addListener(this.eventListener);
    this.api.debugger.onDetach.addListener(this.detachListener);
    this.api.webNavigation.onCreatedNavigationTarget.addListener(this.popupListener);
    this.api.tabs.onCreated.addListener(this.tabListener);
    await this.attachTab(this.tabId);
    const existing = (await this.api.tabs.query({})).filter((tab) => !this.isPeerURL(tab.pendingUrl || tab.url));
    if (existing.some((tab) => tab.openerTabId === this.tabId)) this.emit({ type: "gap",
      reason: "A related popup already existed when capture started. Pre-existing popup tabs are outside this capture. Start recording before opening verification." });
    await this.drain();
    const startupProbe = await this.verifyCapture();
    this.emit({ type: "ready", protocolVersion: 2, browserVersion: null, extensionVersion: this.extensionVersion,
      startupProbe, capabilities: { console: true, exceptions: true, startupProbe: true, popupBarrier: true },
      scope: { tabId: this.tabId, origin: this.origin, excludedDemoOrigins: (this.demoOrigins || []).filter((origin) => origin !== this.origin) }, transportExcluded: `${this.origin}/api/certification/recording`,
      bodyFormat: "CDP response bodies, decoded by Chrome; base64Encoded identifies binary bodies. TLS and compressed wire bytes are outside this capture." });
    await this.queue;
    if (this.failed) throw new Error("Browser evidence could not be saved.");
    this.ready = true;
    this.timer = setInterval(() => {
      if (!this.stopping) this.track(this.transport("heartbeat", {}).catch((error) => { void this.stop(`Browser heartbeat failed: ${error.message}`); }));
    }, 2000);
  }
  async verifyCapture() {
    const challenge = crypto.randomUUID(), seen = new Set();
    let finish;
    const observed = new Promise(resolve => { finish = resolve; });
    this.probe = { observe: event => {
      if (event.type === "responseBody" && event.url?.includes(`/api/certification/browser-probe?challenge=${challenge}`)
        && event.body?.includes(challenge)) seen.add("http");
      if (event.method === "Runtime.consoleAPICalled" && event.params.args?.some(arg => arg.value === challenge)) seen.add("console");
      if (event.type === "postMessage" && event.data?.recorderProbe === challenge) seen.add("messages");
      if (seen.size === 3) finish();
    } };
    let timer;
    try {
      await this.api.scripting.executeScript({ target: { tabId: this.tabId, frameIds: [0] }, world: "MAIN", func: async challenge => {
        console.info("Certification recorder probe", challenge);
        window.postMessage({ recorderProbe: challenge }, location.origin);
        const response = await fetch(`/api/certification/browser-probe?challenge=${challenge}`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw new Error("The browser recorder probe request failed.");
        await response.text();
      }, args: [challenge] });
      await Promise.race([observed, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Browser capture probe failed. Missing: ${["http", "console", "messages"].filter(kind => !seen.has(kind)).join(", ")}.`)), 5000);
      })]);
      await this.drain();
      if (this.failed || this.stopping || this.restrictedRoot) throw new Error("Browser capture could not be verified.");
      return { http: true, console: true, messages: true };
    } finally { clearTimeout(timer); this.probe = null; }
  }
  async preparePopup(marker) {
    if (typeof marker !== "string" || !/^[\da-f-]{36}$/.test(marker)) throw new Error("Invalid popup recording marker.");
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (!this.ready || this.stopping || this.failed || this.restrictedRoot) throw new Error("Browser recording is not ready for popup verification.");
      const tabId = this.popupMarkers.get(marker);
      if (tabId && this.tabs.has(tabId) && !this.excludedTabs.has(tabId)) {
        await this.attaching.get(tabId);
        const source = { tabId };
        this.emit({ type: "popupPrepared", source, navigationHeld: true });
        await this.drain();
        if (this.failed || this.stopping) throw new Error("Popup recording could not be saved.");
        this.popupMarkers.delete(marker);
        return { prepared: true };
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error("The browser recorder did not attach to the blank popup. Verification navigation was stopped.");
  }
  async attachTab(tabId) {
    if (this.attaching.has(tabId)) return this.attaching.get(tabId);
    if (this.tabs.has(tabId) || this.stopping || this.excludedTabs.has(tabId)) return;
    this.tabs.add(tabId);
    const ready = (async () => {
      try {
        await this.api.debugger.attach({ tabId }, "1.3");
        this.ownedTabs.add(tabId);
        if (!this.excludedTabs.has(tabId)) await this.initialize({ tabId }, "page");
      } catch (error) {
        if (this.excludedTabs.has(tabId)) return;
        if (tabId === this.tabId && this.restricted(error)) {
          this.retryRestrictedRoot({ tabId }, error);
          return;
        }
        if (this.ownedTabs.has(tabId)) {
          try { await this.api.debugger.detach({ tabId }); this.ownedTabs.delete(tabId); } catch { /* Stop retries owned attachments. */ }
        }
        this.tabs.delete(tabId); throw error;
      }
    })();
    this.attaching.set(tabId, ready);
    try { await ready; } finally { this.attaching.delete(tabId); }
  }
  async attachPopup(details) {
    let discovered;
    try { discovered = await this.api.tabs.get(details.tabId); } catch { return; }
    const url = discovered.pendingUrl || discovered.url || details.url;
    if (url && url !== "about:blank" && !/^https?:\/\//i.test(url)) return;
    if (this.isPeerURL(url)) { await this.releasePeerTab(details.tabId); return; }
    this.emit({ type: "popup", ...details });
    try {
      await this.attachTab(details.tabId);
      if (this.excludedTabs.has(details.tabId)) return;
      const tab = await this.api.tabs.get(details.tabId);
      if (this.isPeerURL(tab.pendingUrl || tab.url)) { await this.releasePeerTab(details.tabId); return; }
      if (tab.url !== "about:blank") this.emit({ type: "gap", reason: "Popup discovery occurs after creation. Initial popup navigation or messages before debugger attachment may be missing.", tabId: details.tabId, url: details.url });
    } catch (error) { if (!this.excludedTabs.has(details.tabId)) this.emit({ type: "gap", reason: `Popup capture failed: ${error.message}`, ...details }); }
  }
  async releaseRestrictedTarget(source, parent, url, error) {
    this.sessions.delete(this.sessionKey(source));
    this.emit({ type: "gap", source, url, reason: "Chrome does not expose another extension's frame to this recorder. Capture continues for accessible targets.",
      ...(error ? { details: error.message } : {}) });
    await this.send(source, "Runtime.runIfWaitingForDebugger").catch(() => {});
    await this.send(parent, "Target.detachFromTarget", { sessionId: source.sessionId }).catch(() => {});
  }
  async initialize(source, type) {
    const session = { source, contexts: new Set(), requests: new Map(), ignored: new Set(), scripts: [] };
    this.sessions.set(this.sessionKey(source), session);
    try {
      await this.send(source, "Network.enable", { maxTotalBufferSize: 100000000, maxResourceBufferSize: 50000000, maxPostDataSize: 50000000 });
      await this.send(source, "Runtime.addBinding", { name: this.binding });
      if (["page", "iframe", "webview"].includes(type)) {
        await this.send(source, "Page.enable");
        const tree = await this.send(source, "Page.getFrameTree");
        if (tree?.frameTree) this.emit({ type: "frameTree", source, frameTree: tree.frameTree });
        const script = await this.send(source, "Page.addScriptToEvaluateOnNewDocument", {
          source: `(${installMessages.toString()})(${JSON.stringify(this.binding)},${JSON.stringify(this.key)})`,
        });
        session.scripts.push(script.identifier);
      }
      await this.send(source, "Runtime.enable");
      await this.send(source, "Log.enable");
      await this.send(source, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
      this.emit({ type: "targetAttached", source, targetType: type });
    } finally { await this.send(source, "Runtime.runIfWaitingForDebugger").catch(() => {}); }
  }
  async event(source, method, params) {
    if (this.excludedTabs.has(source.tabId)) {
      if (method === "Target.attachedToTarget") await this.send({ tabId: source.tabId, sessionId: params.sessionId }, "Runtime.runIfWaitingForDebugger").catch(() => {});
      if (method === "Runtime.executionContextCreated" && params.context.auxData?.isDefault) {
        this.sessions.get(this.sessionKey(source))?.contexts.add(params.context.id);
      }
      return;
    }
    if (!this.tabs.has(source.tabId)) return;
    const observedURL = params.request?.url || params.response?.url || params.frame?.url || params.context?.origin || params.targetInfo?.url;
    if (this.isPeerURL(observedURL)) { await this.releasePeerTab(source.tabId); return; }
    if (method === "Target.attachedToTarget") {
      const child = { tabId: source.tabId, sessionId: params.sessionId };
      if (params.targetInfo?.url?.startsWith("chrome-extension://")) {
        await this.releaseRestrictedTarget(child, source, params.targetInfo.url);
        return;
      }
      if (this.stopping) { await this.send(child, "Runtime.runIfWaitingForDebugger").catch(() => {}); return; }
      try { await this.initialize(child, params.targetInfo.type); }
      catch (error) {
        this.sessions.delete(this.sessionKey(child));
        if (!this.restricted(error)) throw error;
        await this.releaseRestrictedTarget(child, source, params.targetInfo.url, error);
      }
      return;
    }
    const session = this.sessions.get(this.sessionKey(source));
    if (!session) return;
    if (method === "Target.detachedFromTarget") {
      const child = this.sessions.get(this.sessionKey({ tabId: source.tabId, sessionId: params.sessionId }));
      if (child && [...child.requests.values()].some((request) => !request.complete)) this.emit({ type: "gap", reason: "A target detached with pending HTTP requests.", source, ...params });
      this.sessions.delete(this.sessionKey({ tabId: source.tabId, sessionId: params.sessionId })); return;
    }
    if (method === "Runtime.executionContextCreated") {
      const context = params.context;
      this.contexts.set(`${this.sessionKey(source)}:${context.id}`, context);
      if (!context.auxData?.isDefault) return;
      if (context.origin?.startsWith("chrome-extension://")) {
        this.emit({ type: "gap", source, reason: "Chrome extension execution context is outside browser capture.", contextId: context.id });
        return;
      }
      session.contexts.add(context.id);
      if (!this.stopping && context.auxData?.frameId) {
        const result = await this.send(source, "Runtime.evaluate", { contextId: context.id,
          expression: `(${installMessages.toString()})(${JSON.stringify(this.binding)},${JSON.stringify(this.key)})` });
        if (result.exceptionDetails) this.emit({ type: "gap", reason: "The message observer could not be installed.", source, details: result.exceptionDetails });
      }
      this.emit({ type: "executionContext", source, context }); return;
    }
    if (method === "Runtime.executionContextDestroyed") {
      this.contexts.delete(`${this.sessionKey(source)}:${params.executionContextId}`);
      session.contexts.delete(params.executionContextId); return;
    }
    if (method === "Runtime.executionContextsCleared") {
      for (const key of this.contexts.keys()) if (key.startsWith(`${this.sessionKey(source)}:`)) this.contexts.delete(key);
      session.contexts.clear(); return;
    }
    if (method === "Runtime.bindingCalled" && params.name === this.binding) {
      const message = JSON.parse(params.payload);
      if (this.isPeerURL(message.documentURL)) { await this.releasePeerTab(source.tabId); return; }
      if (this.isPeerURL(message.origin)) {
        this.emit({ type: "messageScopeExcluded", reason: "A different configured environment sent this message.", sourceTarget: source });
        return;
      }
      this.emit({ ...message, sourceTarget: source, executionContextId: params.executionContextId }); return;
    }
    if (["Runtime.consoleAPICalled", "Runtime.exceptionThrown", "Runtime.exceptionRevoked", "Log.entryAdded"].includes(method)) {
      const contextId = params.executionContextId ?? params.exceptionDetails?.executionContextId;
      const context = this.contexts.get(`${this.sessionKey(source)}:${contextId}`);
      const diagnosticURL = context?.origin || params.entry?.url || params.exceptionDetails?.url;
      if (diagnosticURL?.startsWith("chrome-extension://") || this.isPeerURL(diagnosticURL)) return;
      this.emit({ type: "protocol", source, method, params, ...(context ? { context } : {}) }); return;
    }
    if (!method.startsWith("Network.") && !["Page.frameNavigated", "Page.frameAttached", "Page.frameDetached", "Page.windowOpen"].includes(method)) return;
    const extraHeaders = params.headers || {};
    if (method === "Network.requestWillBeSentExtraInfo" && extraHeaders[":authority"] === new URL(this.origin).host
      && extraHeaders[":path"]?.startsWith("/api/certification/recording")) return;
    if (method === "Network.requestWillBeSent") {
      const url = params.request.url;
      if (url.startsWith(`${this.origin}/api/certification/recording`)) session.ignored.add(params.requestId);
      else {
        if (params.redirectResponse && params.redirectResponse.status !== 304) this.emit({ type: "gap", reason: "CDP does not expose the redirect response body for this hop.", source, requestId: params.requestId, url: params.redirectResponse.url });
        const request = { url, method: params.request.method, complete: false, type: params.type };
        session.requests.set(params.requestId, request);
        const contentType = Object.entries(params.request.headers).find(([key]) => key.toLowerCase() === "content-type")?.[1] || "";
        if (/multipart\/form-data/i.test(contentType)) this.emit({ type: "gap", reason: "CDP request post data can omit multipart file bytes.", source, requestId: params.requestId, url });
        if (params.request.hasPostData && params.request.postData === undefined) this.track((async () => {
          try { this.emit({ type: "requestBody", source, requestId: params.requestId, url, ...await this.send(source, "Network.getRequestPostData", { requestId: params.requestId }) }); }
          catch (error) { this.emit({ type: "gap", reason: `Request body unavailable: ${error.message}`, source, requestId: params.requestId, url }); }
        })());
      }
    }
    if (session.ignored.has(params.requestId)) return;
    this.emit({ type: "protocol", source, method, params });
    const candidates = [...this.sessions.values()].filter((item) => item.source.tabId === source.tabId)
      .map((item) => item.requests.get(params.requestId)).filter(Boolean);
    const request = session.requests.get(params.requestId) || (candidates.length === 1 ? candidates[0] : undefined);
    if (request && method === "Network.responseReceived") {
      request.response = params.response;
      request.streamChunks = [];
      request.streamPromise = this.send(source, "Network.streamResourceContent", { requestId: params.requestId }).then((result) => {
        request.streamChunks.unshift(result.bufferedData); request.streamEnabled = true;
        this.emit({ type: "responseBodyStream", source, requestId: params.requestId, url: request.url, ...result });
      }).catch(() => {});
      this.track(request.streamPromise);
    }
    if (request && method === "Network.dataReceived" && params.data) request.streamChunks?.push(params.data);
    if (request && method === "Network.loadingFailed") {
      request.complete = true; this.emit({ type: "gap", reason: "HTTP request failed before a complete response body was available.", source, requestId: params.requestId, url: request.url, details: params });
    }
    if (request && method === "Network.loadingFinished") {
      try {
        const empty = request.method === "HEAD" || [101, 204, 205, 304].includes(request.response?.status);
        await request.streamPromise;
        let body;
        try { body = empty ? { body: "", base64Encoded: false } : await this.send(source, "Network.getResponseBody", { requestId: params.requestId }); }
        catch (error) {
          if (!request.streamEnabled) throw error;
          body = { chunks: request.streamChunks, base64Encoded: true, bodySource: "Network.streamResourceContent" };
        }
        this.emit({ type: "responseBody", source, requestId: params.requestId, url: request.url, ...body });
      } catch (error) { this.emit({ type: "gap", reason: `Response body unavailable: ${error.message}`, source, requestId: params.requestId, url: request.url }); }
      finally { request.complete = true; }
    }
  }
  async drain() {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
    await this.queue;
  }
  async stop(reason) {
    if (this.stopping) return this.stopPromise;
    this.stopping = true;
    this.stopPromise = this.finishStop(reason); return this.stopPromise;
  }
  async cleanupDebugger() {
    for (const tabId of this.ownedTabs) {
      try { await this.api.debugger.detach({ tabId }); this.ownedTabs.delete(tabId); }
      catch (error) {
        if (/Debugger is not attached|No tab with (?:given )?id/i.test(error.message)) this.ownedTabs.delete(tabId);
      }
    }
    if (!this.ownedTabs.size) this.onStopped();
    return !this.ownedTabs.size;
  }
  async finishStop(reason) {
    clearInterval(this.timer);
    clearTimeout(this.reconnectTimer);
    this.api.webNavigation.onCreatedNavigationTarget.removeListener(this.popupListener);
    this.api.tabs.onCreated.removeListener(this.tabListener);
    await Promise.allSettled([...this.attaching.values(), this.recovering].filter(Boolean));
    if (reason) this.emit({ type: "gap", reason });
    for (const session of this.sessions.values()) {
      for (const identifier of session.scripts) await this.send(session.source, "Page.removeScriptToEvaluateOnNewDocument", { identifier }).catch(() => {});
      for (const contextId of session.contexts) await this.send(session.source, "Runtime.evaluate", { contextId, awaitPromise: true,
        expression: `globalThis[${JSON.stringify(this.key)}]?.()` }).catch(() => {});
    }
    this.api.debugger.onEvent.removeListener(this.eventListener);
    this.api.debugger.onDetach.removeListener(this.detachListener);
    for (const session of this.sessions.values()) {
      for (const [requestId, request] of session.requests) if (!request.complete) {
        {
          try {
            let body;
            await request.streamPromise;
            try { body = await this.send(session.source, "Network.getResponseBody", { requestId }); }
            catch {
              const tree = await this.send(session.source, "Page.getResourceTree");
              const frame = (function find(item) {
                if (item.frame.url === request.url || item.resources?.some((resource) => resource.url === request.url)) return item.frame;
                return item.childFrames?.map(find).find(Boolean);
              })(tree.frameTree);
              if (!frame) throw new Error("The resource is no longer available in this target.");
              const resource = await this.send(session.source, "Page.getResourceContent", { frameId: frame.id, url: request.url });
              body = { body: resource.content, base64Encoded: resource.base64Encoded, bodySource: "Page.getResourceContent" };
            }
            this.emit({ type: "responseBody", source: session.source, requestId, url: request.url, completionEventMissing: true, ...body });
            request.complete = true;
            this.emit({ type: "gap", reason: "A response body was recovered at stop without a loadingFinished event. Its completion timing is unavailable.", source: session.source, requestId, url: request.url });
          } catch (error) { this.emit({ type: "gap", reason: `Response body recovery failed: ${error.message}`, source: session.source, requestId, url: request.url }); }
        }
        if (!request.complete) this.emit({ type: "gap", reason: "HTTP response completion and body were unavailable at stop.", source: session.source, requestId, url: request.url });
      }
    }
    await this.drain();
    await Promise.allSettled([...this.exclusions.values()]);
    for (const session of this.sessions.values()) await this.send(session.source, "Runtime.removeBinding", { name: this.binding }).catch(() => {});
    await this.transport("finish", { ...(reason ? { reason } : {}), ...(this.failed && !reason ? { reason: "Browser uploads did not complete." } : {}) }).catch(() => {});
    const detached = await this.cleanupDebugger();
    if (!detached) await this.transport("abort", { reason: "Chrome did not release the browser recorder debugger. Capture stopped. Reload the demo tab before a new recording." }).catch(() => {});
    this.tabs.clear(); this.sessions.clear(); this.contexts.clear(); this.popupMarkers.clear();
  }
}
