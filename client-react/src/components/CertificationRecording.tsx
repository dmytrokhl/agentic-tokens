import { useEffect, useRef, useState } from "react";
import { apiResponse } from "../api";
import { recordingExtension, requireRecorderExtension } from "../certification-recording";

type Recording = { available: boolean; enabled: boolean; file: string | null;
  recordingId?: string; transportToken?: string;
  browser?: { state: string; error?: string | null; events: number; messages: number; gaps: number;
    captureMode?: "manual" | "extension"; incompleteRequests?: number; files: Record<string, string> } | null;
};
const fileLabels: Record<string, string> = { traffic: "Raw browser events", messages: "Browser messages", manifest: "Evidence manifest",
  har: "Combined HAR", popupHar: "Popup HAR", iframeHar: "Iframe HAR", browserText: "Browser TXT" };

export function CertificationRecording({ busy = false, onActiveChange, onBlockingChange }: {
  busy?: boolean; onActiveChange?: (active: boolean) => void; onBlockingChange?: (blocked: boolean) => void;
}) {
  const [recording, setRecording] = useState<Recording>({ available: false, enabled: false, file: null });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [requested, setRequested] = useState(false);
  const [captureMode, setCaptureMode] = useState<"manual" | "extension">("manual");
  const generation = useRef(0);
  const savingRef = useRef(false);

  useEffect(() => {
    onActiveChange?.(requested || saving || recording.enabled);
    const ready = recording.enabled && (recording.browser?.captureMode === "manual" || recording.browser?.state === "recording");
    onBlockingChange?.(saving || ((requested || recording.enabled) && (!ready || Boolean(error))));
  }, [requested, saving, error, recording.enabled, recording.browser?.state, recording.browser?.captureMode, onActiveChange, onBlockingChange]);

  useEffect(() => {
    let cancelled = false;
    async function refresh() {
      if (savingRef.current) return;
      const request = ++generation.current;
      try {
        const response = await apiResponse<Recording>("GET", "/certification/recording");
        if (cancelled || request !== generation.current) return;
        if (!response.ok) throw new Error("Recording status is unavailable.");
        setRecording(response.body);
        if (response.body.enabled) setCaptureMode(response.body.browser?.captureMode || "extension");
      } catch {
        if (!cancelled && request === generation.current) setError("Recording status is unavailable.");
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 3000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, []);

  async function toggle(enabled: boolean) {
    if (savingRef.current) return;
    savingRef.current = true;
    generation.current += 1;
    setSaving(true); setError(""); setRequested(enabled);
    try {
      if (enabled && captureMode === "extension") await requireRecorderExtension();
      if (enabled && recording.enabled) {
        await recordingExtension("stop").catch(() => {});
        const stopped = await apiResponse<Recording>("POST", "/certification/recording", { enabled: false });
        if (!stopped.ok) throw new Error("The previous recording could not be stopped. Check the local recorder before retrying.");
        setRecording(stopped.body);
      }
      if (!enabled && recording.browser?.state === "recording") await recordingExtension("stop").catch(() => {});
      const response = await apiResponse<Recording & { error?: string }>("POST", "/certification/recording", { enabled, captureMode });
      if (!response.ok) throw new Error(response.body?.error || "Recording could not be changed.");
      setRecording(response.body);
      if (enabled && captureMode === "extension") {
        try {
          await recordingExtension("start", { recordingId: response.body.recordingId, transportToken: response.body.transportToken });
          const current = await apiResponse<Recording>("GET", "/certification/recording");
          if (!current.ok || current.body.browser?.state !== "recording") throw new Error("The browser recorder did not activate. Check the evidence manifest.");
          setRecording(current.body);
        } catch (error) {
          const reason = error instanceof Error ? error.message : "Browser recorder setup failed.";
          let failure = error;
          try {
            const aborted = await fetch("/api/certification/recording/abort", { method: "POST",
              headers: { "Content-Type": "application/json", "X-Recording-Token": response.body.transportToken || "" },
              body: JSON.stringify({ recordingId: response.body.recordingId, reason }) });
            if (!aborted.ok) throw new Error("Recorder cleanup failed.");
            setRecording(await aborted.json() as Recording);
          } catch { failure = new Error(`${reason} API recording could not be stopped. Clear the recording checkbox before retrying.`); }
          await recordingExtension("stop").catch(() => {});
          throw failure;
        }
      }
    } catch (error) { setError(error instanceof Error ? error.message : "Recording could not be changed."); }
    finally { savingRef.current = false; setSaving(false); }
  }

  return <div className="certification-verification-settings">
    <label>Browser HAR capture <select aria-label="Browser HAR capture" className="input" value={captureMode}
      disabled={saving || busy || requested || recording.enabled}
      onChange={event => setCaptureMode(event.target.value as "manual" | "extension")}>
      <option value="manual">Manual Chrome DevTools</option>
      <option value="extension">Automatic recorder extension</option>
    </select></label>
    <label><input type="checkbox" aria-label="Record Visa certification requests and responses"
      checked={requested || recording.enabled} disabled={!recording.available || saving || busy}
      onChange={(event) => void toggle(event.target.checked)} /> {captureMode === "manual" ? "Record Maranui → Visa requests and responses" : "Record Visa and browser evidence"}</label>
    {recording.browser?.error && <p role="alert">{recording.enabled ? "API .txt recording is active. Browser capture stopped: " : "Recording stopped: "}{recording.browser.error}</p>}
    {error && <p role="alert">{error}</p>}
    {captureMode === "extension" && (requested || recording.enabled) && recording.browser?.state !== "recording" && !saving && <p role="alert">Browser recording is not ready. Retry recording, or clear the checkbox to continue without browser evidence.</p>}
    {captureMode === "extension" && (requested || recording.enabled) && recording.browser?.state !== "recording" && !saving && <button type="button" disabled={busy} onClick={() => void toggle(true)}>Retry browser recording</button>}
    {captureMode === "manual" ? <>
      <p>The checkbox records direct Maranui → Visa traffic, including available plaintext payloads. Export browser HAR files separately with Chrome DevTools. No recorder extension is required.</p>
      <details><summary>Manual HAR steps</summary><ol>
        <li>Before starting, open this tab's DevTools → Network. Enable Preserve log and recording.</li>
        <li>In DevTools Settings, enable Auto-open DevTools for popups and Allow to generate HAR with sensitive data.</li>
        <li>Each demo popup pauses before navigation. Open its Network panel, then select Continue verification.</li>
        <li>When the demo pauses after verification, export the popup HAR and select HAR saved. Export the main-tab HAR for iframe traffic.</li>
      </ol></details>
    </> : <>
    <p>Includes sensitive headers, card data, available decrypted API payloads, browser response bodies, console and exception records, and delivered postMessage data. Keep the private recording files secure.</p>
    <p>Requires the local Chrome recorder extension. Captures this tab, VPP and issuer frames, and related popup tabs. The separate merchant browser and screen video require separate capture.</p>
    <details><summary>Set up browser recording</summary><p>In Chrome, open chrome://extensions, enable Developer mode, and choose Load unpacked. Select the <code>tools/certification-recorder/extension</code> folder in this project, then reload this demo. Chrome requires debugger permission to observe cross-origin traffic.</p></details>
    </>}
    {saving && <p role="status">{recording.enabled ? "Saving and stopping browser evidence…" : "Connecting the browser recorder…"}</p>}
    {!recording.available && <p>Recording requires a configured local API recorder.</p>}
    {recording.file && <p role="status">{recording.enabled ? "Recording to: " : recording.browser?.state === "starting" ? "Starting recording. File: " : "Recording stopped. File: "}
      <code style={{ overflowWrap: "anywhere" }}>{recording.file}</code></p>}
    {recording.browser && captureMode === "manual" && <p role="status">Maranui API recording: {recording.enabled ? "active" : "stopped"}. Browser HAR export: manual.</p>}
    {recording.browser && captureMode === "extension" && <div role="status">
      <p>Browser recorder: {recording.browser.state}. Events: {recording.browser.events}. Messages: {recording.browser.messages}.</p>
      {recording.browser.gaps > 0 && <p role="alert">Evidence is incomplete: {recording.browser.gaps} capture gaps. Check the private evidence manifest before certification review.</p>}
      {(recording.browser.incompleteRequests ?? 0) > 0 && <p role="alert">HAR data is incomplete for {recording.browser.incompleteRequests} requests. Check each request's missing-data fields before certification review.</p>}
      {Object.entries(recording.browser.files).map(([kind, file]) => <p key={kind}>{fileLabels[kind] || kind}: <code style={{ overflowWrap: "anywhere" }}>{file}</code></p>)}
    </div>}
  </div>;
}
