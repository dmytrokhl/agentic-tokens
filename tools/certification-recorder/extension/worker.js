import { BrowserCapture } from "./capture.js";
import { allowedDemoOrigins } from "./configuration.js";

const recordings = new Map();
function demoURL(url) {
  const parsed = new URL(url);
  if (!allowedDemoOrigins.includes(parsed.origin) || !["localhost", "127.0.0.1"].includes(parsed.hostname) || !["http:", "https:"].includes(parsed.protocol)
    || parsed.pathname !== "/" || parsed.searchParams.get("flow") !== "visa-eu-dummy-agent") throw new Error("Open the local Visa certification demo first.");
  return parsed;
}
chrome.runtime.onInstalled.addListener(() => {
  void chrome.tabs.query({}).then((tabs) => Promise.allSettled(tabs.map(async (tab) => {
    try { demoURL(tab.url); } catch { return; }
    await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, files: ["bridge.js"] });
  }))).catch(() => {});
});
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  (async () => {
    if (sender.frameId !== 0 || !sender.tab) throw new Error("Use the top-level certification demo tab.");
    const url = demoURL(sender.url);
    if (message.command === "ping") return { version: chrome.runtime.getManifest().version, protocolVersion: 2,
      environmentIsolation: true, capabilities: { console: true, exceptions: true, startupProbe: true, popupBarrier: true } };
    if (message.command === "prepare-popup") {
      const capture = recordings.get(sender.tab.id);
      if (!capture || capture.recordingId !== message.payload?.recordingId) throw new Error("Browser recording is not active for this tab.");
      return capture.preparePopup(message.payload.marker);
    }
    if (message.command === "start") {
      const previous = recordings.get(sender.tab.id);
      if (previous) {
        if (!previous.stopping) throw new Error("This tab already has a recorder. Stop it first.");
        await previous.stopPromise;
        if (!await previous.cleanupDebugger()) throw new Error("Chrome still has a recorder attached to this tab. Reload the demo before retrying.");
      }
      const { recordingId, transportToken } = message.payload || {};
      if (!/^[\da-f-]{36}$/.test(recordingId) || !/^[\da-f]{64}$/.test(transportToken)) throw new Error("Invalid recording session.");
      for (const capture of recordings.values()) if (capture.tabId !== sender.tab.id) await capture.releasePeerTab(sender.tab.id);
      const capture = new BrowserCapture(chrome, { tabId: sender.tab.id, origin: url.origin, recordingId, token: transportToken,
        demoOrigins: allowedDemoOrigins, extensionVersion: chrome.runtime.getManifest().version,
        onStopped: () => { if (recordings.get(sender.tab.id) === capture) recordings.delete(sender.tab.id); } });
      recordings.set(sender.tab.id, capture);
      try { await capture.start(); } catch (error) { await capture.stop(`Browser setup failed: ${error.message}`); throw error; }
      return { started: true };
    }
    if (message.command === "stop") {
      const capture = recordings.get(sender.tab.id);
      if (capture) await capture.stop();
      return { stopped: true };
    }
    throw new Error("Unknown recorder command.");
  })().then((result) => respond({ result }), (error) => respond({ error: error.message }));
  return true;
});
