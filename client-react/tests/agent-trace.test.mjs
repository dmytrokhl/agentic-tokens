import assert from "node:assert/strict";
import test from "node:test";
import { describeCall, finishEntry, maranuiPath, redactTrace } from "../src/agent-trace.ts";

test("redacts secrets and card data before they reach the trace", () => {
  const value = redactTrace({
    access_token: "eyJhbGciOi", network_token: "4895370012345678",
    cryptogram: { type: "TAVV", value: "AgAAAAAAAIR8CQrXcIhbQAAAAAA=" },
    data: { attributes: { assurance_data: [{ code: "x".repeat(400) }], amount: { value: "1.00" } } },
  });
  assert.equal(value.access_token, "[redacted]");
  assert.equal(value.network_token, "•••• 5678");
  assert.deepEqual(value.cryptogram, { type: "TAVV", value: "[redacted]" });
  assert.equal(value.data.attributes.assurance_data, "[redacted]");
  assert.equal(value.data.attributes.amount.value, "1.00");
});

test("shows the Agentic API path behind each demo-server proxy", () => {
  const origin = "https://localhost:4201";
  const at = (method, path) => maranuiPath(method, new URL(path, origin), origin);
  assert.equal(at("POST", "/api/cards/CRD1/agentic-tokens"), "/cards/CRD1/agentic-tokens");
  assert.equal(at("POST", "/api/cryptograms?visaFlow=v2&cardId=CRD1&tokenId=tok"), "/agentic-tokens/v2/cards/CRD1/tok/cryptograms");
  assert.equal(at("POST", "/api/confirmations?visaFlow=v2&cardId=CRD1&tokenId=tok&intentId=int"),
    "/agentic-tokens/v2/cards/CRD1/tok/intents/int/confirmations");
  assert.equal(at("DELETE", "/api/intents?visaFlow=v2&cardId=CRD1&tokenId=tok&intentId=int"), "/agentic-tokens/v2/cards/CRD1/tok/intents/int");
  assert.equal(at("POST", "/api/visa-local/agentic-tokens/t/device-attestations"), "/agentic-tokens/t/device-attestations");
  assert.equal(at("POST", "/api/visa-eu-local/agentic-tokens/t/device-attestations"), "/agentic-tokens/t/device-attestations");
  assert.equal(at("DELETE", "/api/device-bindings?tokenId=tok&deviceId=dev"), "/agentic-tokens/tok/device-bindings/dev");
  assert.equal(maranuiPath("POST", new URL("https://gw-01-sandbox.vgsapi.com/agentic-tokens/t/device-attestations"), origin),
    "/agentic-tokens/t/device-attestations");
});

test("leaves out traffic that never reaches the Agentic API", () => {
  const origin = "https://localhost:4201";
  for (const path of ["/api/config", "/api/certification/config", "/api/certification/pay", "/api/sessions/s", "/api/token", "/images/a.png"]) {
    assert.equal(maranuiPath("GET", new URL(path, origin), origin), null, path);
  }
  assert.equal(maranuiPath("GET", new URL("https://js.verygoodvault.com/vgs-collect.js"), origin), null);
});

test("names the agent's steps", () => {
  assert.equal(describeCall("POST", "/cards/card_1/agentic-tokens", {}), "Enroll the card with Visa");
  assert.equal(describeCall("POST", "/agentic-tokens/t/device-attestations",
    { data: { attributes: { auth_type: "AUTHENTICATE", reason_code: "PAYMENT" } } }), "Ask Visa for PAYMENT authentication");
  assert.equal(describeCall("POST", "/agentic-tokens/t/device-attestations",
    { data: { attributes: { continuation: "web_challenge" } } }), "Continue Visa verification (web challenge)");
  assert.equal(describeCall("POST", "/agentic-tokens/v2/cards/c/t/cryptograms", {}), "Request the payment credential");
  assert.equal(describeCall("PATCH", "/unknown", {}), "PATCH /unknown");
});

test("records the outcome and masks the response", () => {
  const entries = [{ id: 1, stage: 1, title: "Enroll", method: "POST", path: "/cards/c/agentic-tokens", startedAt: 0, outcome: "pending" }];
  const [done] = finishEntry(entries, 1, { ok: true, status: 201, response: { network_token: "4111111111111111" } }, 5);
  assert.equal(done.outcome, "ok");
  assert.equal(done.endedAt, 5);
  assert.deepEqual(done.response, { network_token: "•••• 1111" });
  const [failed] = finishEntry(entries, 1, { ok: false, status: 502, response: null }, 5);
  assert.equal(failed.outcome, "error");
});


test("short verification secrets never reach the displayed trace", () => {
  for (const key of ["otp", "otpValue", "issuer_auth_code", "stepupauthcode", "secureToken", "secure_token",
    "authenticationContext", "authenticationRequest", "requestPayload", "assurance_data", "assuranceData",
    "fidoBlob", "fidoAssertionData", "stepUpRequest"]) {
    assert.deepEqual(redactTrace({ [key]: "short-secret" }), { [key]: "[redacted]" });
    assert.deepEqual(redactTrace({ [key]: { proof: "short-secret" } }), { [key]: "[redacted]" });
  }
});
