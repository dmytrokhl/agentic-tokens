export interface RecorderExtensionInfo {
  version?: string;
  protocolVersion?: number;
  environmentIsolation?: boolean;
  capabilities?: { console?: boolean; exceptions?: boolean; startupProbe?: boolean; popupBarrier?: boolean };
}

export async function requireRecorderExtension(): Promise<RecorderExtensionInfo> {
  const extension = await recordingExtension("ping") as RecorderExtensionInfo;
  if (extension?.protocolVersion !== 2 || !extension.environmentIsolation || !extension.capabilities?.console
    || !extension.capabilities?.exceptions || !extension.capabilities?.startupProbe || !extension.capabilities?.popupBarrier) {
    throw new Error(`Recorder extension ${extension?.version || "(unknown version)"} is outdated. Reload the recorder extension (version 1.3.0 or later), then reload this demo.`);
  }
  return extension;
}

export async function prepareRecordingPopup(popup: Window): Promise<void> {
  const response = await fetch("/api/certification/recording", { cache: "no-store" });
  if (!response.ok) throw new Error("Browser recording status is unavailable. Popup navigation was stopped.");
  const state = await response.json() as { enabled: boolean; recordingId?: string; browser?: { state: string; captureMode?: string } };
  if (state.enabled === false) return;
  if (state.enabled && state.browser?.captureMode === "manual") return manualHarPause(popup, true);
  if (state.enabled !== true || state.browser?.state !== "recording") throw new Error("Browser recording is not ready. Restart recording before verification.");
  const marker = crypto.randomUUID();
  const send = () => { if (!popup.closed) popup.postMessage({ recorderPopup: marker }, location.origin); };
  const timer = window.setInterval(send, 50);
  send();
  try { await recordingExtension("prepare-popup", { recordingId: state.recordingId, marker }); }
  finally { window.clearInterval(timer); }
}

function manualHarPause(popup: Window, beforeNavigation: boolean): Promise<void> {
  return new Promise(resolve => {
    const doc = beforeNavigation ? popup.document : document;
    const panel = doc.createElement("div");
    panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "Manual popup HAR capture");
    panel.style.cssText = "position:fixed;inset:24px;z-index:2147483647;background:white;color:#111;padding:24px;overflow:auto;font:16px system-ui;box-shadow:0 0 0 100vmax #0008";
    const heading = doc.createElement("h2"), text = doc.createElement("p"), button = doc.createElement("button");
    heading.textContent = beforeNavigation ? "Prepare popup HAR recording" : "Save the popup HAR";
    text.textContent = beforeNavigation
      ? "Open this popup's DevTools → Network. Enable Preserve log and recording, then continue."
      : "Verification has finished. Export the popup's Network log as HAR with sensitive data, then select HAR saved.";
    button.textContent = beforeNavigation ? "Continue verification" : "HAR saved — close popup";
    button.style.cssText = "font:inherit;padding:12px";
    const done = () => { clearInterval(timer); panel.remove(); resolve(); };
    button.addEventListener("click", done, { once: true }); panel.append(heading, text, button); doc.body.append(panel);
    const timer = setInterval(() => { if (popup.closed) done(); }, 200);
  });
}

export async function finishRecordingPopup(popup: Window): Promise<void> {
  const response = await fetch("/api/certification/recording", { cache: "no-store" });
  if (!response.ok) return;
  const state = await response.json() as { enabled: boolean; browser?: { captureMode?: string } };
  if (state.enabled && state.browser?.captureMode === "manual" && !popup.closed) await manualHarPause(popup, false);
}

export function recordingExtension(command: "start" | "stop" | "ping" | "prepare-popup", payload?: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const timer = window.setTimeout(() => {
      window.removeEventListener("message", receive);
      reject(new Error("Load the local certification recorder extension in Chrome, then reload this demo. Browser capture has not started."));
    }, command === "ping" ? 1500 : 30000);
    function receive(event: MessageEvent) {
      if (event.source !== window || event.origin !== location.origin || event.data?.channel !== "vgs-certification-recorder"
        || event.data.direction !== "response" || event.data.requestId !== requestId) return;
      window.clearTimeout(timer); window.removeEventListener("message", receive);
      if (event.data.error) reject(new Error(event.data.error)); else resolve(event.data.result);
    }
    window.addEventListener("message", receive);
    window.postMessage({ channel: "vgs-certification-recorder", direction: "request", requestId, command, payload }, location.origin);
  });
}
