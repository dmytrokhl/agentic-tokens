import assert from "node:assert/strict";
import { test } from "node:test";
import { canReportMerchantOutcome, canReportSimulatedOutcome, createCertificationLifecycle } from "../src/certification-lifecycle.ts";
import { createEuropePurchase, europeDeviceContext } from "../src/europe-payment.ts";

const deviceContext = () => europeDeviceContext({ browserContext: {
  ipAddress: "203.0.113.42", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X) Test/é",
}, destroy() {} }, "enrolled-device");

function setup(t, { outcome = "DECLINED", sandbox = true, productionDeclineTest = false, response, context = deviceContext() } = {}) {
  const calls = [];
  const purchase = createEuropePurchase("25", "EUR", "Cleverbridge", "https://merchant.example", "1",
    new Date(Date.now() + 3600000).toISOString());
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const call = { url, method: options.method, attributes: JSON.parse(options.body).data.attributes };
    calls.push(call);
    if (response) return response(call);
    return Response.json({ data: { id: "response-reference", attributes: url.startsWith("/api/cryptograms")
      ? { intent_id: "existing-instruction", status: "COMPLETED", network_token: "synthetic-private-token-1234",
        cryptogram: { type: "DAVV", value: "private-credential" }, eci: "07" }
      : { intent_id: "existing-instruction" } } }, { status: 201 });
  });
  const controller = createCertificationLifecycle({ cardId: "card", tokenId: "token", intentId: "existing-instruction",
    agent: "open-source", purchase, outcome, sandbox, productionDeclineTest, deviceContext: context });
  return { controller, calls, purchase };
}

test("retrieval reuses the instruction and mandate with a fresh transaction and no replayed PAYMENT evidence", async (t) => {
  const { controller, calls, purchase } = setup(t);
  await controller.retrieve();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/cryptograms?visaFlow=v2&cardId=card&tokenId=token&intentId=existing-instruction");
  assert.equal(calls[0].method, "POST");
  const attrs = calls[0].attributes;
  assert.equal(attrs.agent, "open-source");
  assert.equal(attrs.mandates[0].mandate_id, purchase.mandateId);
  assert.equal(attrs.transaction.mandate_id, purchase.mandateId);
  assert.notEqual(attrs.transaction.transaction_reference_id, purchase.referenceId);
  assert.deepEqual(attrs.transaction.transaction_amount, { transaction_amount: "25.00", transaction_currency_code: "EUR" });
  assert.equal(Object.hasOwn(attrs, "assurance_data"), false);
  assert.equal(Object.hasOwn(attrs, "encrypted_instruction"), false);
  assert.deepEqual(attrs.device_context, deviceContext());
  assert.equal(attrs.device_context.user_agent.startsWith("Mozilla/5.0"), true);
  const state = controller.getSnapshot();
  assert.equal(state.status, "credential_pending");
  assert.equal(state.credential.tokenLast4, "1234");
  assert.equal(JSON.stringify(state).includes("private-credential"), false);
  assert.equal(JSON.stringify(state).includes("synthetic-private-token"), false);
});

test("retrieval keeps a copy of the authenticated device context", async (t) => {
  const context = deviceContext();
  const expected = { ...context };
  const { controller, calls } = setup(t, { context });
  context.ip_address = "192.168.1.1";
  context.device_id = "different-device";
  await controller.retrieve();
  assert.deepEqual(calls[0].attributes.device_context, expected);
});

test("missing device context blocks lifecycle creation instead of using server defaults", (t) => {
  for (const context of [null, {}, { ...deviceContext(), user_agent: " " }, { ...deviceContext(), device_id: "" }]) {
    assert.throws(() => setup(t, { context }), /browser context and enrollment device ID are required/);
  }
});

test("each credential must be reported before another retrieval or cancellation", async (t) => {
  const { controller, calls } = setup(t);
  await controller.retrieve();
  const reference = controller.getSnapshot().purchase.referenceId;
  await controller.retrieve();
  controller.cancelled();
  assert.equal(controller.getSnapshot().status, "credential_pending");
  assert.equal(calls.length, 1);
  await controller.report("DECLINED", "simulated");
  assert.equal(calls[1].url, "/api/confirmations?visaFlow=v2&cardId=card&tokenId=token&intentId=existing-instruction");
  assert.equal(calls[1].attributes.instruction_completed, false);
  const confirmation = calls[1].attributes.confirmation_data[0];
  assert.equal(confirmation.transaction_reference_id, reference);
  assert.equal(confirmation.transaction_status, "DECLINED");
  assert.equal(confirmation.mandate_status, "ACTIVE");
  assert.equal(controller.getSnapshot().status, "active");
  await controller.report("DECLINED", "simulated");
  assert.equal(calls.length, 2);
  await controller.retrieve();
  assert.notEqual(controller.getSnapshot().purchase.referenceId, reference);
});

test("live retrieval without simulation opt-in only reports an unused credential as CANCELLED", async (t) => {
  const { controller, calls } = setup(t, { sandbox: false });
  await controller.retrieve();
  for (const [outcome, source] of [["DECLINED", "simulated"], ["APPROVED", "unused"], ["CANCELLED", "simulated"]]) {
    await assert.rejects(controller.report(outcome, source), /Live certification/);
  }
  assert.equal(calls.length, 1);
  await controller.report("CANCELLED", "unused");
  assert.equal(calls[1].attributes.confirmation_data[0].transaction_status, "CANCELLED");
  assert.equal(calls[1].attributes.instruction_completed, false);
  assert.equal(controller.getSnapshot().status, "active");
});

test("explicit production simulation reports DECLINED and permits another retrieval without checkout", async (t) => {
  const { controller, calls } = setup(t, { sandbox: false, productionDeclineTest: true });
  await controller.retrieve();
  for (const outcome of ["APPROVED", "CANCELLED"]) {
    await assert.rejects(controller.report(outcome, "simulated"), /Live certification/);
  }
  assert.equal(calls.length, 1);
  await controller.report("DECLINED", "simulated");
  assert.equal(calls[1].attributes.confirmation_data[0].transaction_status, "DECLINED");
  assert.equal(calls[1].attributes.confirmation_data[0].mandate_status, "ACTIVE");
  assert.equal(calls[1].attributes.instruction_completed, false);
  assert.equal(controller.getSnapshot().status, "active");
  await controller.retrieve();
  assert.equal(calls[2].method, "POST");
  assert.notEqual(calls[2].attributes.transaction.transaction_reference_id, calls[0].attributes.transaction.transaction_reference_id);
});

test("initial simulation policy requires explicit prod opt-in and only permits DECLINED in prod", () => {
  for (const outcome of ["APPROVED", "DECLINED", "CANCELLED"]) {
    assert.equal(canReportSimulatedOutcome(false, false, outcome), false);
    assert.equal(canReportSimulatedOutcome(false, true, outcome), outcome === "DECLINED");
    assert.equal(canReportSimulatedOutcome(true, false, outcome), true);
  }
});

test("completed, cancelled and uncertain instructions block further operations", async (t) => {
  for (const status of ["completed", "cancelled", "unknown"]) {
    const { controller, calls } = setup(t, { outcome: status === "completed" ? "APPROVED" : "DECLINED" });
    if (status === "cancelled") controller.cancelled();
    if (status === "unknown") controller.unknown();
    await controller.retrieve();
    await controller.report("DECLINED", "simulated");
    assert.equal(controller.getSnapshot().status, status);
    assert.equal(calls.length, 0);
  }
});

test("an APPROVED sandbox report completes the instruction", async (t) => {
  const { controller, calls } = setup(t);
  await controller.retrieve();
  await controller.report("APPROVED", "simulated");
  assert.equal(controller.getSnapshot().status, "completed");
  assert.equal(calls[1].attributes.instruction_completed, true);
  assert.equal(calls[1].attributes.confirmation_data[0].mandate_status, "COMPLETED");
  await controller.retrieve();
  controller.cancelled();
  assert.equal(calls.length, 2);
  assert.equal(controller.getSnapshot().status, "completed");
});

test("concurrent clicks send at most one retrieval and one confirmation", async (t) => {
  let release;
  const pending = () => new Promise((resolve) => { release = resolve; });
  const { controller, calls } = setup(t, { response: async (call) => {
    await pending();
    return Response.json({ data: { id: "reference", attributes: call.url.startsWith("/api/cryptograms")
      ? { intent_id: "existing-instruction", status: "COMPLETED", network_token: "synthetic-1234", cryptogram: { type: "DAVV", value: "value" } }
      : { intent_id: "existing-instruction" } } });
  } });
  const retrieving = controller.retrieve();
  await controller.retrieve();
  assert.equal(calls.length, 1);
  release(); await retrieving;
  const reporting = controller.report("DECLINED", "simulated");
  await controller.report("DECLINED", "simulated");
  assert.equal(calls.length, 2);
  release(); await reporting;
  assert.equal(controller.getSnapshot().status, "active");
});

test("transport failures and invalid credentials require reconciliation without retries", async (t) => {
  for (const response of [
    () => { throw new Error("private-upstream-material"); },
    () => Response.json({}, { status: 502 }),
    () => Response.json({ data: { id: "ref", attributes: { intent_id: "other-instruction", status: "COMPLETED" } } }),
    () => Response.json({ data: { id: "ref", attributes: { intent_id: "existing-instruction", status: "CRYPTOGRAM_UNAVAILABLE" } } }),
  ]) {
    const { controller, calls } = setup(t, { response });
    await assert.rejects(controller.retrieve());
    assert.equal(controller.getSnapshot().status, "unknown");
    assert.equal(controller.getSnapshot().busy, false);
    assert.equal(controller.getSnapshot().message.includes("private-upstream-material"), false);
    await controller.retrieve();
    assert.equal(calls.length, 1);
  }
});

test("confirmation uncertainty prevents cancellation or further retrieval", async (t) => {
  const { controller, calls } = setup(t);
  await controller.retrieve();
  t.mock.method(globalThis, "fetch", async () => Response.json({}, { status: 502 }));
  await assert.rejects(controller.report("DECLINED", "simulated"));
  assert.equal(controller.getSnapshot().status, "unknown");
  controller.cancelled();
  await controller.retrieve();
  assert.equal(controller.getSnapshot().status, "unknown");
  assert.equal(calls.length, 1);
});

test("rejected retrieval preserves the active instruction and an expired mandate sends no request", async (t) => {
  const { controller, calls, purchase } = setup(t, { response: () => Response.json({}, { status: 422 }) });
  await assert.rejects(controller.retrieve(), /HTTP 422/);
  assert.equal(controller.getSnapshot().status, "active");
  assert.equal(controller.getSnapshot().purchase.referenceId, purchase.referenceId);
  purchase.effectiveUntil = "2000-01-01T00:00:00Z";
  await assert.rejects(controller.retrieve(), /expired/);
  assert.equal(calls.length, 1);
  assert.equal(controller.getSnapshot().busy, false);
});


test("manual checkout reporting remains available after automation could not verify or submit the form", () => {
  for (const phase of ["merchant", "merchant_outcome_unknown"]) {
    for (const runnerPhase of ["submitted", "unknown", "blocked", "rejected"]) {
      assert.equal(canReportMerchantOutcome(phase, true, false, true,
        { phase: runnerPhase, paymentAttempted: false, paymentSubmitted: false }), true);
    }
  }
});

test("manual reporting requires an issued credential and checkout handoff and cannot repeat confirmation", () => {
  const runner = { phase: "blocked", paymentAttempted: false, paymentSubmitted: false };
  assert.equal(canReportMerchantOutcome("merchant", false, false, true, runner), false);
  assert.equal(canReportMerchantOutcome("merchant", true, true, true, runner), false);
  assert.equal(canReportMerchantOutcome("merchant", true, false, false, runner), false);
  assert.equal(canReportMerchantOutcome("confirmation_outcome_unknown", true, false, true, runner), false);
  assert.equal(canReportMerchantOutcome("merchant", true, false, true, null), false);
  for (const phase of ["idle", "preparing", "prepared", "submitting"])
    assert.equal(canReportMerchantOutcome("merchant", true, false, true, {phase}), false);
});
