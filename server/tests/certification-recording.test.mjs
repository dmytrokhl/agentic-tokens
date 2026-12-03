import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, rmSync, symlinkSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCertificationRecording } from "../certification-recording.js";

function fixture(t, extra = {}) {
  const directory = mkdtempSync(join(tmpdir(), "visa-recording-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const options = { config: { apiUrl: "http://localhost:8082" }, env: { AGENTIC_CERTIFICATION_RECORDING_DIR: directory }, enabled: true, ...extra };
  const recorder = createCertificationRecording(options);
  t.after(() => recorder.setEnabled(false));
  return { directory, recorder, options };
}
function packet(session, event, sequence = 0) {
  if (event.type === "ready") event = { capabilities: { console: true, exceptions: true }, ...event };
  return { recordingId: session.recordingId, token: session.transportToken, sequence, final: true,
    data: Buffer.from(JSON.stringify(event)).toString("base64") };
}

test("API capture starts immediately while browser capture waits for readiness", (t) => {
  const { directory, recorder, options } = fixture(t);
  const first = recorder.setEnabled(true);
  assert.equal(first.enabled, true);
  assert.equal(first.browser.state, "starting");
  assert.equal(JSON.parse(readFileSync(join(directory, "control.json"))).enabled, true);
  for (const file of [first.file, ...Object.values(first.browser.files)]) assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.throws(() => recorder.setEnabled(true));
  recorder.receive(packet(first, { type: "ready" }));
  assert.equal(recorder.status().enabled, true);
  assert.equal(recorder.status().transportToken, undefined);
  assert.equal(JSON.parse(readFileSync(join(directory, "control.json"))).recording_id, first.recordingId);
  assert.equal(recorder.setEnabled(false).enabled, false);
  assert.equal(JSON.parse(readFileSync(join(directory, "control.json"))).enabled, false);
  const second = recorder.setEnabled(true);
  assert.notEqual(second.file, first.file);
  recorder.setEnabled(false);
  assert.equal(createCertificationRecording(options).status().enabled, false);
});

test("large unicode and binary evidence retains all bytes with ordered, idempotent uploads", (t) => {
  const { recorder } = fixture(t);
  const session = recorder.setEnabled(true);
  const event = { type: "postMessage", data: { unicode: "€🙂".repeat(50000), binary: Buffer.from([0, 255, 1]).toString("base64") },
    authorization: "Bearer synthetic-private", url: "https://issuer.example/callback?full=value" };
  const bytes = Buffer.from(JSON.stringify(event)); let sequence = 0;
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    const part = { ...packet(session, {}, sequence++), data: bytes.subarray(offset, offset + 32768).toString("base64"), final: offset + 32768 >= bytes.length };
    assert.throws(() => recorder.receive({ ...part, token: "wrong" }));
    assert.equal(recorder.receive(part).nextSequence, sequence);
    assert.equal(recorder.receive(part).nextSequence, sequence);
    assert.throws(() => recorder.receive({ ...part, sequence: sequence + 1 }));
  }
  const state = recorder.setEnabled(false);
  assert.deepEqual(JSON.parse(readFileSync(state.browser.files.messages)), event);
  assert.equal(readFileSync(state.browser.files.messages, "utf8"), readFileSync(state.browser.files.traffic, "utf8"));
  assert.equal(state.browser.messages, 1);
  assert.throws(() => recorder.receive(packet(session, { type: "ready" }, sequence)));
});

test("heartbeat loss preserves API capture and records incomplete browser evidence", (t) => {
  let clock = 10000;
  const { recorder, directory } = fixture(t, { now: () => clock, heartbeatMs: 5000 });
  const session = recorder.setEnabled(true);
  recorder.receive(packet(session, { type: "ready" }));
  clock += 5001;
  assert.equal(recorder.status().enabled, true);
  assert.equal(recorder.status().browser.gaps, 1);
  assert.match(recorder.status().browser.error, /disconnected/);
  const evidence = JSON.parse(readFileSync(session.browser.files.manifest));
  assert.match(evidence.gaps[0].reason, /disconnected/);
  assert.equal(JSON.parse(readFileSync(join(directory, "control.json"))).enabled, true);
  recorder.setEnabled(false);
  assert.equal(JSON.parse(readFileSync(join(directory, "control.json"))).enabled, false);
});

test("unexpected browser disconnects remain visible until a new recording starts", (t) => {
  const { recorder } = fixture(t);
  const session = recorder.setEnabled(true);
  recorder.receive(packet(session, { type: "ready" }));
  const stopped = recorder.finish({ recordingId: session.recordingId, token: session.transportToken,
    reason: "Chrome detached the recorder: replaced_with_devtools" });
  assert.equal(stopped.enabled, true);
  assert.match(stopped.browser.error, /replaced_with_devtools/);
  assert.equal(recorder.status().browser.error, stopped.browser.error);
  recorder.setEnabled(false);
  const next = recorder.setEnabled(true);
  assert.equal(next.browser.error, undefined);
  recorder.setEnabled(false);
  assert.equal(recorder.status().browser.error, null);
});

test("gaps, partial uploads, and abandoned setup remain explicit", (t) => {
  const { recorder } = fixture(t);
  const session = recorder.setEnabled(true);
  recorder.receive(packet(session, { type: "gap", reason: "Response body unavailable", requestId: "synthetic" }));
  recorder.receive({ ...packet(session, { type: "partial" }, 1), final: false });
  const stopped = recorder.setEnabled(false);
  assert.equal(stopped.browser.gaps, 3);
  const evidence = JSON.parse(readFileSync(stopped.browser.files.manifest));
  assert.equal(evidence.gaps.length, 3);
  assert.ok(evidence.stoppedAt);
  assert.ok(evidence.coverage.some((limit) => limit.includes("separate merchant")));
});

test("recording rejects insecure directories and unavailable environments", (t) => {
  const { directory } = fixture(t);
  const linked = join(directory, "linked"); symlinkSync(directory, linked);
  assert.throws(() => createCertificationRecording({ config: { apiUrl: "http://localhost:8082" }, enabled: true,
    env: { AGENTIC_CERTIFICATION_RECORDING_DIR: linked } }), /private directory/);
  for (const options of [
    { config: { apiUrl: "https://gw-01-live.vgsapi.com" }, enabled: true },
    { config: { apiUrl: "http://localhost:8082" }, enabled: false },
  ]) {
    const recorder = createCertificationRecording({ ...options, env: { AGENTIC_CERTIFICATION_RECORDING_DIR: "/unused" } });
    assert.equal(recorder.status().available, false);
    assert.throws(() => recorder.setEnabled(true));
  }
});


test("a failed stop does not claim that server recording is off", (t) => {
  const { recorder, directory } = fixture(t);
  const session = recorder.setEnabled(true);
  recorder.receive(packet(session, {type:"ready"}));
  const control = join(directory, "control.json");
  rmSync(control); mkdirSync(control);
  try {
    assert.throws(() => recorder.setEnabled(false));
    assert.equal(recorder.status().enabled, true);
    assert.match(recorder.status().browser.error, /could not be stopped/);
  } finally { rmSync(control, {recursive:true}); }
  assert.equal(recorder.setEnabled(false).enabled, false);
});

test("paired stacks reject old browser recorders while preserving API capture", (t) => {
  const {directory,options} = fixture(t);
  const recorder=createCertificationRecording({...options,env:{...options.env,
    AGENTIC_CERTIFICATION_SANDBOX_APP_ORIGIN:'https://localhost:4204',AGENTIC_CERTIFICATION_LIVE_APP_ORIGIN:'https://localhost:4201'}});
  t.after(()=>recorder.setEnabled(false));
  const session=recorder.setEnabled(true);
  assert.throws(()=>recorder.receive(packet(session,{type:'ready'})),/updated browser recorder/);
  assert.equal(recorder.status().enabled,true);
  assert.equal(JSON.parse(readFileSync(join(directory,'control.json'))).enabled,true);
  assert.equal(statSync(session.browser.files.traffic).size,0);
  recorder.receive(packet(session,{type:'ready',protocolVersion:2}));
  assert.equal(recorder.status().enabled,true);
  recorder.setEnabled(false);
});

test("new recordings share a UTC timestamp prefix and leave existing files unchanged", (t) => {
  const timestamp = "2026-11-24T12:34:56.789Z";
  const { recorder, directory } = fixture(t, { now: () => Date.parse(timestamp) });
  const first = recorder.setEnabled(true);
  assert.match(first.file, /visa-2026-11-24T12-34-56\.789Z-[a-f0-9-]{36}\.txt$/);
  const prefix = first.file.slice(0, -4);
  assert.equal(first.browser.files.traffic, `${prefix}.browser.jsonl`);
  assert.equal(first.browser.files.messages, `${prefix}.messages.jsonl`);
  assert.equal(first.browser.files.manifest, `${prefix}.evidence.json`);
  assert.equal(JSON.parse(readFileSync(join(directory, "control.json"))).recording_timestamp, "2026-11-24T12-34-56.789Z");
  recorder.setEnabled(false);
  const previous = readFileSync(first.file);
  const second = recorder.setEnabled(true);
  assert.notEqual(first.file, second.file);
  assert.deepEqual(readFileSync(first.file), previous);
  recorder.setEnabled(false);
});

test("final manifest exposes HAR omissions separately from browser capture gaps", (t) => {
  const { recorder } = fixture(t);
  const session = recorder.setEnabled(true);
  recorder.receive(packet(session, { type: "ready", scope: { tabId: 1 } }));
  recorder.receive(packet(session, { type: "protocol", source: { tabId: 1 }, method: "Network.requestWillBeSent", params: {
    requestId: "uncompleted", request: { url: "https://issuer.test/auth", method: "GET", headers: {} } } }, 1));
  const state = recorder.setEnabled(false);
  assert.equal(state.browser.incompleteRequests, 1);
  const manifest = JSON.parse(readFileSync(state.browser.files.manifest));
  assert.equal(manifest.browser.incompleteRequests, 1);
  assert.equal(manifest.browser.gaps, 0);
  assert.deepEqual(manifest.browser.capabilities, { console: true, exceptions: true });
});

test("gap manifest retains the original timestamp and request metadata", (t) => {
  const { recorder } = fixture(t);
  const session = recorder.setEnabled(true);
  const event = { type: "gap", reason: "Request failed", recordedAt: "2026-11-27T10:25:00Z", source: { tabId: 1, sessionId: "issuer" },
    requestId: "failed", url: "https://issuer.test/auth?session=private", details: { errorText: "net::ERR_ABORTED" } };
  recorder.receive(packet(session, event));
  const state = recorder.setEnabled(false);
  const [gap] = JSON.parse(readFileSync(state.browser.files.manifest)).gaps;
  assert.deepEqual(gap, { at: event.recordedAt, reason: event.reason, source: event.source, requestId: event.requestId,
    url: event.url, details: event.details });
});

test("old extensions cannot silently claim console coverage", (t) => {
  const { recorder } = fixture(t);
  const session = recorder.setEnabled(true);
  recorder.receive(packet(session, { type: "ready", capabilities: {} }));
  assert.equal(recorder.status().browser.gaps, 1);
  const state = recorder.setEnabled(false);
  assert.match(JSON.parse(readFileSync(state.browser.files.manifest)).gaps[0].reason, /does not support console/);
});

test("startup abort preserves the actual error and stops API capture", (t) => {
  const { recorder, directory } = fixture(t);
  const session = recorder.setEnabled(true);
  const reason = "Another debugger is already attached to this tab.";
  assert.throws(() => recorder.abort({ recordingId: session.recordingId, token: "wrong", reason }));
  const result = recorder.abort({ recordingId: session.recordingId, token: session.transportToken, reason });
  assert.equal(result.enabled, false);
  assert.equal(result.browser.error, reason);
  assert.equal(JSON.parse(readFileSync(join(directory, "control.json"))).enabled, false);
  assert.equal(JSON.parse(readFileSync(result.browser.files.manifest)).browser.error, reason);
});

test("startup abort can disable API capture after the browser has already stopped", (t) => {
  const { recorder } = fixture(t);
  const session = recorder.setEnabled(true);
  recorder.finish({ recordingId: session.recordingId, token: session.transportToken, reason: "Setup failed" });
  assert.equal(recorder.status().enabled, true);
  assert.equal(recorder.abort({ recordingId: session.recordingId, token: session.transportToken, reason: "Setup failed" }).enabled, false);
});
