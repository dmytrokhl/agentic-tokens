import assert from "node:assert/strict";
import { test } from "node:test";
import { BrowserCapture } from "../extension/capture.js";

function fixture() {
  const calls = [];
  const api = { debugger: {
    attach: async (source) => calls.push({ method: "attach", source }),
    detach: async (source) => calls.push({ method: "detach", source }),
    sendCommand: async (source, method) => {
      calls.push({ method, source });
      if (method === "Network.enable") throw new Error("Synthetic debugger failure");
    },
  } };
  const capture = new BrowserCapture(api, { tabId: 1, origin: "https://localhost:4201", recordingId: "synthetic", token: "synthetic", onStopped() {} });
  return { capture, calls };
}

test("failed setup detaches the tab instead of leaving a partial debugger session", async () => {
  const { capture, calls } = fixture();
  await assert.rejects(capture.attachTab(1), /Synthetic debugger failure/);
  assert.ok(calls.some((call) => call.method === "Runtime.runIfWaitingForDebugger"));
  assert.ok(calls.some((call) => call.method === "detach" && call.source.tabId === 1));
  assert.equal(capture.tabs.size, 0);
});

test("failed child setup always resumes the paused child target", async () => {
  const { capture, calls } = fixture();
  await assert.rejects(capture.initialize({ tabId: 1, sessionId: "paused-child" }, "iframe"));
  assert.ok(calls.some((call) => call.method === "Runtime.runIfWaitingForDebugger" && call.source.sessionId === "paused-child"));
});

test("normal popup closure preserves root capture and records unresolved requests", () => {
  const { capture } = fixture();
  capture.tabs = new Set([1, 2]);
  capture.sessions.set("2:root", { source: { tabId: 2 }, requests: new Map([["request", { complete: false, url: "https://issuer.example" }]]) });
  const evidence = []; capture.emit = (event) => evidence.push(event);
  capture.stop = () => assert.fail("Closing a popup must not stop root capture.");
  capture.detachListener({ tabId: 2 }, "target_closed");
  assert.equal(capture.tabs.has(1), true);
  assert.equal(capture.tabs.has(2), false);
  assert.equal(evidence[0].type, "targetDetached");
  assert.equal(evidence[1].type, "gap");
});

test("target closure does not stop recording while the demo debugger is still attached", async () => {
  const { capture, calls } = fixture();
  capture.api.debugger.sendCommand = async (source, method) => {
    calls.push({ source, method });
    if (method === "Browser.getVersion") throw new Error("Browser domain is unavailable");
  };
  capture.tabs.add(1);
  capture.api.tabs = { get: async () => ({ url: "https://localhost:4201/?flow=visa-eu-dummy-agent" }) };
  const evidence = [];
  capture.emit = (event) => evidence.push(event);
  capture.stop = () => assert.fail("A closed child target must not stop an attached demo recorder.");
  capture.detachListener({ tabId: 1 }, "target_closed");
  await capture.recovering;
  assert.equal(capture.tabs.has(1), true);
  assert.equal(evidence[0].rootCaptureActive, true);
});

test("a replaced root target reconnects on the same tab and makes the capture gap explicit", async () => {
  const { capture, calls } = fixture();
  capture.tabs.add(1);
  capture.sessions.set("1:old", { source: { tabId: 1 } });
  capture.sessions.set("2:root", { source: { tabId: 2 } });
  capture.api.tabs = { get: async () => ({ url: "https://localhost:4201/?flow=visa-eu-dummy-agent" }) };
  capture.api.debugger.sendCommand = async () => { throw new Error("Debugger is not attached"); };
  capture.initialize = async (source) => calls.push({ method: "initialize", source });
  const evidence = [];
  capture.emit = (event) => evidence.push(event);
  capture.stop = () => assert.fail("A recovered demo target must keep recording.");
  capture.detachListener({ tabId: 1 }, "target_closed");
  await capture.recovering;
  const detach = calls.findIndex(call => call.method === "detach" && call.source.tabId === 1);
  const attach = calls.findIndex(call => call.method === "attach" && call.source.tabId === 1);
  assert.ok(detach >= 0 && attach > detach);
  assert.ok(calls.some((call) => call.method === "initialize"));
  assert.equal(capture.sessions.has("1:old"), false);
  assert.equal(capture.sessions.has("2:root"), true);
  assert.equal(evidence[0].type, "gap");
});

test("closed tabs, environment changes and failed reconnections stop capture with a reason", async () => {
  for (const failure of ["closed", "peer", "attach"]) {
    const { capture } = fixture();
    capture.emit = () => {};
    capture.tabs.add(1);
    capture.api.tabs = { get: async () => {
      if (failure === "closed") throw new Error("No tab with id 1");
      return { url: failure === "peer" ? "https://localhost:4204/" : "https://localhost:4201/" };
    } };
    capture.api.debugger.sendCommand = async () => { throw new Error("Not attached"); };
    capture.api.debugger.attach = async () => { throw new Error("Attach failed"); };
    let reason;
    capture.stop = async (value) => { reason = value; };
    capture.detachListener({ tabId: 1 }, "target_closed");
    await capture.recovering;
    assert.match(reason, /Chrome detached the recorder: target_closed/);
  }
});

test("another configured environment is detached before any HTTP headers or body enter this recording", async () => {
  const { capture, calls } = fixture();
  capture.demoOrigins = ['https://localhost:4201', 'https://localhost:4204'];
  capture.tabs = new Set([1,2]);
  const evidence = []; capture.emit = (event) => evidence.push(event);
  await capture.event({tabId:2}, 'Network.requestWillBeSent', {requestId:'peer', request:{url:'https://localhost:4204/api/token',headers:{Authorization:'private-peer-token'},postData:'private-peer-body'}});
  assert.equal(capture.tabs.has(1),true);
  assert.equal(capture.tabs.has(2),false);
  assert.ok(calls.some((call)=>call.method==='detach' && call.source.tabId===2));
  assert.ok(!JSON.stringify(evidence).includes('private-peer'));
  assert.equal(evidence[0].type,'tabScopeExcluded');
});

test("a peer tab is released only after an in-progress attach settles", async () => {
  const {capture,calls} = fixture();
  let complete;
  capture.api.debugger.attach = async () => new Promise((resolve)=>{complete=resolve;});
  capture.emit = () => {};
  const attach = capture.attachTab(2);
  let released=false;
  const release = capture.releasePeerTab(2).then(()=>{released=true;});
  await Promise.resolve();
  assert.equal(released,false);
  complete();
  await Promise.all([attach,release]);
  assert.equal(released,true);
  assert.equal(calls.filter((call)=>call.method==='detach').length,1);
  assert.ok(!calls.some((call)=>call.method==='Network.enable'));
});

test("messages from another configured environment do not enter the current message evidence", async () => {
  const {capture} = fixture();
  capture.demoOrigins=['https://localhost:4201','https://localhost:4204'];
  capture.tabs.add(1);
  capture.sessions.set('1:root',{});
  const evidence=[];capture.emit=(event)=>evidence.push(event);
  await capture.event({tabId:1},'Runtime.bindingCalled',{name:capture.binding,payload:JSON.stringify({type:'postMessage',origin:'https://localhost:4204',documentURL:'https://localhost:4201/',data:'private-sandbox-message'})});
  assert.equal(evidence[0].type,'messageScopeExcluded');
  assert.ok(!JSON.stringify(evidence).includes('private-sandbox-message'));
});

test("excluded targets still resume any newly paused child", async () => {
  const {capture,calls}=fixture();capture.excludedTabs.add(2);
  await capture.event({tabId:2},'Target.attachedToTarget',{sessionId:'excluded-child'});
  assert.ok(calls.some((call)=>call.method==='Runtime.runIfWaitingForDebugger' && call.source.sessionId==='excluded-child'));
});

test("another extension's iframe is detached without accessing its restricted contents", async () => {
  const { capture, calls } = fixture();
  capture.tabs.add(1);
  const evidence = []; capture.emit = (event) => evidence.push(event);
  await capture.event({tabId:1}, 'Target.attachedToTarget', {sessionId:'other-extension',targetInfo:{type:'iframe',url:'chrome-extension://another-extension/popup.html'}});
  assert.ok(calls.some(call => call.method === 'Target.detachFromTarget'));
  assert.ok(!calls.some(call => call.method === 'Network.enable'));
  assert.equal(evidence[0].type, 'gap');
});

test("restricted extension targets resume before detach and leave provider capture active", async () => {
  for (const url of ["chrome-extension://other/frame.html", ""]) {
    const { capture, calls } = fixture();
    capture.tabs.add(1);
    const evidence = []; capture.emit = event => evidence.push(event);
    capture.api.debugger.sendCommand = async (source, method) => {
      calls.push({ source, method });
      if (source.sessionId === "restricted" && method === "Network.enable") {
        throw new Error("Cannot access a chrome-extension:// URL of different extension");
      }
      if (method === "Page.addScriptToEvaluateOnNewDocument") return { identifier: "observer" };
    };
    await capture.initialize({ tabId: 1 }, "page");
    await capture.event({ tabId: 1 }, "Target.attachedToTarget", {
      sessionId: "restricted", targetInfo: { type: "iframe", url },
    });
    const resume = calls.findIndex(call => call.source.sessionId === "restricted" && call.method === "Runtime.runIfWaitingForDebugger");
    const detach = calls.findIndex(call => call.method === "Target.detachFromTarget");
    assert.ok(resume >= 0 && detach > resume);
    assert.equal(capture.sessions.has("1:restricted"), false);
    assert.equal(capture.sessions.has("1:root"), true);
    assert.equal(capture.stopping, false);
    await capture.event({ tabId: 1 }, "Network.requestWillBeSent", {
      requestId: "after-extension", request: { url: "https://auth.visa.com/flow", method: "POST", headers: {}, postData: "full-request" },
    });
    assert.ok(evidence.some(event => event.params?.request?.postData === "full-request"));
    assert.ok(evidence.some(event => event.type === "gap"));
  }
});

test("extension execution contexts do not receive the message observer", async () => {
  const { capture, calls } = fixture();
  capture.tabs.add(1);
  capture.sessions.set("1:root", { contexts: new Set() });
  capture.emit = () => {};
  await capture.event({ tabId: 1 }, "Runtime.executionContextCreated", {
    context: { id: 42, origin: "chrome-extension://other", auxData: { isDefault: true, frameId: "extension-frame" } },
  });
  assert.equal(calls.length, 0);
  assert.equal(capture.sessions.get("1:root").contexts.size, 0);
});

test("root extension restrictions retry without stopping or repeating the interruption gap", async () => {
  const { capture, calls } = fixture();
  capture.tabs.add(1);
  capture.api.tabs = { get: async () => ({ url: "https://localhost:4201/" }) };
  let restricted = true;
  capture.api.debugger.sendCommand = async (source, method) => {
    calls.push({ source, method });
    if (restricted) throw new Error("Cannot access a chrome-extension:// URL of different extension");
    if (method === "Page.addScriptToEvaluateOnNewDocument") return { identifier: "resumed-observer" };
  };
  const evidence = []; capture.emit = event => evidence.push(event);
  capture.stop = () => assert.fail("An extension restriction must not end the recording session");
  try {
    await capture.recoverRoot({ tabId: 1 }, "target_closed");
    await capture.recoverRoot({ tabId: 1 }, "target_closed");
    assert.equal(capture.restrictedRoot, true);
    assert.equal(evidence.filter(event => event.type === "gap").length, 1);
    assert.ok(!calls.some(call => call.method === "attach"));
    restricted = false;
    clearTimeout(capture.reconnectTimer);
    await capture.recoverRoot({ tabId: 1 }, "target_closed");
    assert.equal(capture.restrictedRoot, false);
    assert.ok(capture.sessions.has("1:root"));
    assert.ok(evidence.some(event => event.type === "targetReconnected"));
  } finally { clearTimeout(capture.reconnectTimer); }
});

test("a restricted root at startup remains available for recovery", async () => {
  const { capture } = fixture();
  capture.api.debugger.attach = async () => { throw new Error("Cannot access a chrome-extension:// URL of different extension"); };
  const evidence = []; capture.emit = event => evidence.push(event);
  try {
    await capture.attachTab(1);
    assert.equal(capture.tabs.has(1), true);
    assert.equal(capture.restrictedRoot, true);
    assert.equal(capture.stopping, false);
    assert.equal(evidence[0].type, "gap");
  } finally { clearTimeout(capture.reconnectTimer); }
});

test("iframe diagnostics retain console arguments, exception details and frame identity", async () => {
  const { capture } = fixture();
  const source = { tabId: 1, sessionId: "issuer-frame" };
  capture.tabs.add(1);
  capture.sessions.set("1:issuer-frame", { contexts: new Set() });
  capture.send = async () => ({});
  const evidence = []; capture.emit = event => evidence.push(event);
  const context = { id: 7, origin: "https://issuer.test", auxData: { isDefault: true, frameId: "issuer" } };
  await capture.event(source, "Runtime.executionContextCreated", { context });
  const args = [{ type: "string", value: "issuer-log" }, { type: "object", description: "Object", objectId: "remote-object" }];
  await capture.event(source, "Runtime.consoleAPICalled", { type: "warn", executionContextId: 7, args, timestamp: 123 });
  const exceptionDetails = { executionContextId: 7, text: "Uncaught", exception: { description: "Error: issuer-error" },
    stackTrace: { callFrames: [{ url: "https://issuer.test/frame", lineNumber: 4, columnNumber: 2 }] } };
  await capture.event(source, "Runtime.exceptionThrown", { timestamp: 124, exceptionDetails });
  await capture.event(source, "Log.entryAdded", { entry: { source: "network", level: "error", text: "Failed to load resource", url: "https://issuer.test/failed" } });
  const consoleEvent = evidence.find(event => event.method === "Runtime.consoleAPICalled");
  assert.deepEqual(consoleEvent.params.args, args);
  assert.deepEqual(consoleEvent.context, context);
  assert.deepEqual(consoleEvent.source, source);
  assert.deepEqual(evidence.find(event => event.method === "Runtime.exceptionThrown").params.exceptionDetails, exceptionDetails);
  assert.ok(evidence.some(event => event.method === "Log.entryAdded"));
});

test("another extension's console data remains outside certification diagnostics", async () => {
  const { capture } = fixture();
  capture.tabs.add(1); capture.sessions.set("1:root", { contexts: new Set() });
  const evidence = []; capture.emit = event => evidence.push(event);
  await capture.event({ tabId: 1 }, "Runtime.executionContextCreated", { context: { id: 8, origin: "chrome-extension://other", auxData: {} } });
  await capture.event({ tabId: 1 }, "Runtime.consoleAPICalled", { executionContextId: 8, args: [{ value: "other-extension-private" }] });
  await capture.event({ tabId: 1 }, "Log.entryAdded", { entry: { url: "chrome-extension://other/script.js", text: "other-extension-private" } });
  assert.ok(!JSON.stringify(evidence).includes("other-extension-private"));
});

test("recorder transport headers are excluded even before the request event", async () => {
  const { capture } = fixture();
  capture.tabs.add(1); capture.sessions.set("1:root", {});
  const evidence = []; capture.emit = event => evidence.push(event);
  await capture.event({ tabId: 1 }, "Network.requestWillBeSentExtraInfo", { requestId: "upload", headers: {
    ":authority": "localhost:4201", ":path": "/api/certification/recording/events", "x-recording-token": "transport-private" } });
  assert.equal(evidence.length, 0);
});

test("startup probe confirms saved HTTP bodies, console and delivered messages", async () => {
  const { capture } = fixture();
  capture.transport = async (_operation, packet) => ({ nextSequence: packet.sequence + 1 });
  capture.api.scripting = { executeScript: async ({ args: [challenge] }) => {
    capture.emit({ type: "protocol", method: "Runtime.consoleAPICalled", params: { args: [{ value: challenge }] } });
    capture.emit({ type: "postMessage", data: { recorderProbe: challenge } });
    capture.emit({ type: "responseBody", url: `${capture.origin}/api/certification/browser-probe?challenge=${challenge}`, body: JSON.stringify({ recorderProbe: challenge }) });
  } };
  assert.deepEqual(await capture.verifyCapture(), { http: true, console: true, messages: true });
  assert.equal(capture.probe, null);
  assert.equal(capture.failed, false);
});

test("a failed startup probe does not claim readiness", async () => {
  const { capture } = fixture();
  capture.api.scripting = { executeScript: async () => { throw new Error("Synthetic probe failure"); } };
  await assert.rejects(capture.verifyCapture(), /Synthetic probe failure/);
  assert.equal(capture.probe, null);
  assert.ok(!capture.ready);
});

test("popup preparation confirms an observed blank popup before navigation", async () => {
  const { capture } = fixture();
  const marker = "00000000-0000-0000-0000-000000000001";
  capture.ready = true; capture.tabs.add(2); capture.popupMarkers.set(marker, 2);
  const events = []; capture.emit = event => events.push(event);
  assert.deepEqual(await capture.preparePopup(marker), { prepared: true });
  assert.deepEqual(events, [{ type: "popupPrepared", source: { tabId: 2 }, navigationHeld: true }]);
  assert.equal(capture.popupMarkers.has(marker), false);
  capture.failed = true;
  await assert.rejects(capture.preparePopup(marker), /not ready/);
});

test("failed debugger cleanup retains ownership and retries only its own tabs", async () => {
  const { capture } = fixture();
  capture.ownedTabs.add(1);
  let stopped = 0, restricted = true;
  capture.onStopped = () => stopped++;
  capture.api.debugger.detach = async ({ tabId }) => {
    assert.equal(tabId, 1);
    if (restricted) throw new Error("Cannot access a chrome-extension:// URL of different extension");
  };
  assert.equal(await capture.cleanupDebugger(), false);
  assert.equal(stopped, 0);
  assert.ok(capture.ownedTabs.has(1));
  restricted = false;
  assert.equal(await capture.cleanupDebugger(), true);
  assert.equal(capture.ownedTabs.size, 0);
  assert.equal(stopped, 1);
});


test("browser internal tabs do not attach a debugger or create capture errors", async () => {
  for (const url of ["chrome://newtab/", "chrome://extensions/", "chrome-extension://other/page.html", "devtools://devtools/bundled/inspector.html"]) {
    const { capture, calls } = fixture();
    capture.api.tabs = { get: async () => ({ id: 2, url }) };
    capture.emit = () => assert.fail("Internal tabs are outside capture.");
    await capture.attachPopup({ tabId: 2, sourceTabId: 1, url });
    assert.equal(calls.length, 0);
    assert.equal(capture.tabs.has(2), false);
  }
});

test("failed attachment does not detach a debugger owned by another client", async () => {
  const { capture, calls } = fixture();
  capture.api.debugger.attach = async () => { throw new Error("Another debugger is already attached"); };
  await assert.rejects(capture.attachTab(2), /Another debugger/);
  assert.ok(!calls.some(call => call.method === "detach"));
  assert.equal(capture.tabs.has(2), false);
});

test("a popup closed before discovery does not produce an unhandled rejection", async () => {
  const { capture, calls } = fixture();
  capture.api.tabs = { get: async () => { throw new Error("No tab with id 2"); } };
  await capture.attachPopup({ tabId: 2, sourceTabId: 1 });
  assert.equal(calls.length, 0);
});
