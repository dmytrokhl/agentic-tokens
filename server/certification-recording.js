import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { constants, mkdirSync, openSync, closeSync, writeFileSync, writeSync, ftruncateSync, renameSync, lstatSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { isLocalVisaApi } from "./europe-config.js";
import { exportBrowserEvidence } from "./certification-har.js";

const LIMITS = [
  "Other configured demo environments and messages from those origins are excluded. Each environment has its own recording session.",
  "Only the selected demo tab, its frames, and related popup tabs are in scope. The separate merchant runner is outside this capture.",
  "postMessage evidence contains delivered Window messages and messages on transferred MessagePorts observed by the recorder. Dropped messages are not observable.",
  "Pre-existing requests and messages before capture starts are outside this capture. Browser-internal traffic and unexposed bodies are unavailable.",
  "Popup tabs already open at recording start are outside this capture. Start recording before opening verification.",
  "CDP can omit multipart file bytes and redirect response bodies. The HAR also lists missing data for each recorded request.",
  "Console and exception records retain arguments and stack traces exposed by Chrome. Object arguments can contain previews or remote references.",
  "The recorder excludes its own transport requests and bridge messages to prevent recursive capture. No other headers or payload fields are redacted.",
];

export function createCertificationRecording({ config, env, enabled, now = Date.now, heartbeatMs = 15000 }) {
  const directory = env.AGENTIC_CERTIFICATION_RECORDING_DIR;
  const available = enabled && isLocalVisaApi(config.apiUrl) && Boolean(directory && isAbsolute(directory));
  let state = { available, enabled: false, recordingId: null, file: null, browser: null };
  let session;
  function writeControl(next = state) {
    const temporary = join(directory, `control-${randomUUID()}.tmp`);
    writeFileSync(temporary, JSON.stringify({ enabled: next.enabled, recording_id: next.recordingId, recording_timestamp: next.recordingTimestamp }), { mode: 0o600, flag: "wx" });
    renameSync(temporary, join(directory, "control.json"));
  }
  function manifest() {
    if (!session) return;
    ftruncateSync(session.manifestFd, 0);
    writeSync(session.manifestFd, JSON.stringify({ ...state, startedAt: session.startedAt, stoppedAt: state.enabled ? null : session.stoppedAt, browserStoppedAt: session.browserStoppedAt,
      coverage: session.manual ? ["The API transcript records direct Maranui-to-Visa traffic and available plaintext copies.",
        "Browser HAR files must be exported manually from Chrome DevTools. No automatic browser capture is active."] : LIMITS,
      gaps: session.gaps, nextSequence: session.nextSequence }, null, 2), 0, "utf8");
  }
  function gap(reason, event = {}) {
    const { source, requestId, url, details } = event;
    session.gaps.push({ at: event.recordedAt || new Date(now()).toISOString(), reason, source, requestId, url, details });
    state.browser.gaps = session.gaps.length;
  }
  function stop(reason, keepApi = false) {
    if (!session || (session.stoppedAt && (keepApi || !state.enabled))) return status();
    if (reason) gap(reason);
    if (state.browser.state === "starting") gap("Browser capture did not complete setup.");
    if (!session.stoppedAt && session.parts.length) gap("An event upload was incomplete at stop.");
    const next = { ...state, enabled: keepApi && state.enabled, browser: { ...state.browser, state: "stopped", error: reason || state.browser.error || null } };
    try { writeControl(next); }
    catch (error) {
      state.browser.error = "The API recorder could not be stopped. Server capture may still be active. Check the local recording directory.";
      try { manifest(); } catch { /* The status endpoint also exposes this failure. */ }
      throw error;
    }
    state = next;
    session.stoppedAt = new Date(now()).toISOString();
    session.browserStoppedAt ??= session.stoppedAt;
    clearInterval(session.timer);
    try { if (!session.manual) {
      const exported = exportBrowserEvidence(state.browser.files.traffic, { ...state, coverage: LIMITS, gaps: session.gaps });
      Object.assign(state.browser.files, exported.files);
      state.browser.harRequests = exported.requests;
      state.browser.unknownContextRequests = exported.unknownContextRequests;
      state.browser.incompleteRequests = exported.incompleteRequests;
    } } catch {
      gap("HAR export failed. The original API, browser, and message logs remain available.");
      state.browser.error = "HAR export failed. Keep the original recording files.";
    }
    let failure;
    try { manifest(); }
    catch (error) {
      failure = error;
      state.browser.error = "Capture stopped, but the final evidence manifest could not be saved.";
      state.browser.gaps++;
    } finally {
      if (!state.enabled) for (const fd of [session.eventsFd, session.messagesFd, session.manifestFd].filter(Number.isInteger)) closeSync(fd);
    }
    if (failure) throw failure;
    return status();
  }
  function checkHeartbeat() {
    if (session && !session.manual && !session.stoppedAt && now() - session.lastSeen > heartbeatMs) {
      try { stop("The browser recorder disconnected or did not complete setup. API .txt recording remains active.", true); } catch { /* A later heartbeat check retries the control update. */ }
    }
  }
  function status() { checkHeartbeat(); return structuredClone(state); }
  function authorize(id, token, allowStopped = false) {
    if (!session || (session.manual && !allowStopped) || (session.stoppedAt && !allowStopped) || id !== state.recordingId || typeof token !== "string"
      || token.length !== session.token.length || !timingSafeEqual(Buffer.from(token), Buffer.from(session.token))) {
      throw new Error("Invalid browser recording session.");
    }
    checkHeartbeat();
    if (session.stoppedAt && !allowStopped) throw new Error("Browser recording session expired.");
  }
  if (available) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077)) throw new Error("Certification recording requires a private directory.");
    writeControl();
  }
  return {
    status,
    setEnabled(value, captureMode = "extension") {
      if (!available) throw new Error("Certification recording is not configured for this local API.");
      if (typeof value !== "boolean") throw new Error("The recording option must be a boolean.");
      if (!value) return stop();
      if (!["manual", "extension"].includes(captureMode)) throw new Error("Invalid browser capture mode.");
      if (state.enabled || (session && !session.stoppedAt)) throw new Error("A recording session is already open.");
      const recordingId = randomUUID();
      const recordingTimestamp = new Date(now()).toISOString().replaceAll(":", "-");
      const prefix = join(directory, `visa-${recordingTimestamp}-${recordingId}`);
      const manual = captureMode === "manual";
      const files = manual ? { manifest: `${prefix}.evidence.json` }
        : { traffic: `${prefix}.browser.jsonl`, messages: `${prefix}.messages.jsonl`, manifest: `${prefix}.evidence.json` };
      const descriptors = [];
      const create = (file) => {
        const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        descriptors.push(fd); return fd;
      };
      try {
        const transcriptFd = create(`${prefix}.txt`);
        const eventsFd = manual ? null : create(files.traffic), messagesFd = manual ? null : create(files.messages), manifestFd = create(files.manifest);
        closeSync(transcriptFd); descriptors.shift();
        state = { available, enabled: true, recordingId, recordingTimestamp, file: `${prefix}.txt`, browser: {
          state: manual ? "manual" : "starting", captureMode, events: 0, messages: 0, gaps: 0, files } };
        session = { manual, token: randomBytes(32).toString("hex"), eventsFd, messagesFd, manifestFd, parts: [], gaps: [],
          startedAt: new Date(now()).toISOString(), stoppedAt: null, lastSeen: now(), nextSequence: 0 };
        writeControl(); manifest();
        if (!manual) { session.timer = setInterval(checkHeartbeat, 2000); session.timer.unref(); }
        return { ...status(), transportToken: session.token };
      } catch (error) {
        for (const fd of descriptors) closeSync(fd);
        session = undefined;
        state = { available, enabled: false, recordingId: null, file: null, browser: null };
        writeControl(); throw error;
      }
    },
    receive({ recordingId, token, sequence, data, final }) {
      authorize(recordingId, token);
      if (!Number.isSafeInteger(sequence) || sequence < 0 || typeof data !== "string" || data.length > 48000
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data) || typeof final !== "boolean") {
        throw new Error("Invalid browser recording packet.");
      }
      const digest = createHash("sha256").update(JSON.stringify({ sequence, data, final })).digest("hex");
      if (sequence === session.nextSequence - 1 && digest === session.lastDigest) return { nextSequence: session.nextSequence };
      if (sequence !== session.nextSequence) throw new Error("Browser recording packets arrived out of order.");
      const part = Buffer.from(data, "base64");
      if (final) {
        const line = Buffer.concat([...session.parts, part]);
        const event = JSON.parse(line.toString("utf8"));
        if (!event || typeof event.type !== "string") throw new Error("Invalid browser recording event.");
        if (event.type === "ready" && env.AGENTIC_CERTIFICATION_SANDBOX_APP_ORIGIN && env.AGENTIC_CERTIFICATION_LIVE_APP_ORIGIN
          && event.protocolVersion !== 2) throw new Error("Paired environments require the updated browser recorder.");
        writeSync(session.eventsFd, line); writeSync(session.eventsFd, "\n");
        if (event.type === "postMessage") {
          writeSync(session.messagesFd, line); writeSync(session.messagesFd, "\n"); state.browser.messages++;
        }
        if (event.type === "gap") gap(event.reason || "The browser reported an unspecified capture gap.", event);
        if (event.type === "ready") {
          if (!event.capabilities?.console || !event.capabilities?.exceptions) gap("This browser recorder does not support console and exception capture. Reload the updated extension.");
          const next = { ...state, enabled: true, browser: { ...state.browser, state: "recording", capabilities: event.capabilities || {},
            startupProbe: event.startupProbe, extensionVersion: event.extensionVersion } };
          writeControl(next); state = next;
        }
        state.browser.events++;
        session.parts = [];
      } else session.parts.push(part);
      session.lastSeen = now(); session.lastDigest = digest; session.nextSequence++;
      return { nextSequence: session.nextSequence };
    },
    heartbeat({ recordingId, token }) {
      authorize(recordingId, token); session.lastSeen = now(); manifest(); return status();
    },
    finish({ recordingId, token, reason }) { authorize(recordingId, token); return stop(reason, true); },
    abort({ recordingId, token, reason }) {
      if (typeof reason !== "string" || !reason.trim() || reason.length > 2000) throw new Error("Invalid recording failure reason.");
      authorize(recordingId, token, true); return stop(reason);
    },
  };
}
