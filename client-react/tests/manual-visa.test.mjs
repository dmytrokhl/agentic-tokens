import assert from "node:assert/strict";
import { test } from "node:test";
import { manualVisaConfirmation, manualVisaCredential, manualVisaCredentialAttributes, manualVisaPurchase,
  manualVisaSessionOptions, manualVisaSteps, MANUAL_VISA_CHECKOUT } from "../src/manual-visa.ts";
import { stepsFor } from "../src/flow.ts";
import { submitEuropeOperation, EuropeOutcomeUnknown } from "../src/europe-payment.ts";

const runtime = { vaultEnv: "live", visaEnvironment: "live", visaLocalApi: true, developerLiveTesting: true };

test("manual v2 follows enrollment verification and skips only the separate intent call", () => {
  for (const verification of ["otp", "passkey", "none"]) {
    const standard = stepsFor("visa", verification, false);
    const manual = manualVisaSteps(standard, true);
    assert.deepEqual(manual, standard.filter((step) => step !== "intent"));
    assert.equal(manual.includes("idv"), verification === "otp");
    assert.equal(manual.includes("deviceBinding"), verification === "passkey");
    assert.deepEqual(manualVisaSteps(standard, false), standard);
  }
});

test("manual live verification cannot fall back to sandbox or another API", () => {
  assert.deepEqual(manualVisaSessionOptions(runtime, "https://localhost:4201"), {
    environment: "live", localApiBase: "https://localhost:4201/api/visa-local",
    authenticationAmount: "25.00", currencyCode: "840", merchantName: "Cleverbridge",
  });
  for (const change of [{ vaultEnv: "sandbox" }, { visaEnvironment: "sandbox" }, { visaLocalApi: false },
    { developerLiveTesting: false }, { mockMode: "vic-v2-europe" }]) {
    assert.throws(() => manualVisaSessionOptions({ ...runtime, ...change }, "https://localhost:4201"));
  }
  assert.throws(() => manualVisaSessionOptions(runtime, "http://localhost:4201"));
});

test("USD 25 instruction, DAVV request, consumer and observed confirmation share the same transaction", async (t) => {
  const purchase = manualVisaPurchase();
  const assurance = [{ verificationMethod: "23", verificationResults: "01", verificationTimestamp: "123", methodResults: { fixture: true } }];
  const attributes = manualVisaCredentialAttributes(purchase, "buyer@example.test", "buyer", "UA", assurance);
  assert.equal(attributes.dynamic_data_type, "DAVV");
  assert.equal(attributes.purchase_type, "PURCHASE_HITL");
  assert.equal(attributes.agent, "open-source");
  assert.equal(attributes.consumer.country_code, "UA");
  assert.deepEqual(attributes.assurance_data, [{ verificationEntity: "10", ...assurance[0] }]);
  assert.equal(Object.hasOwn(assurance[0], "verificationEntity"), false);
  assert.equal(Object.hasOwn(attributes, "encrypted_instruction"), false);
  assert.deepEqual(attributes.transaction.transaction_amount, { transaction_amount: "25.00", transaction_currency_code: "USD" });
  assert.equal(attributes.mandates[0].decline_threshold.amount, 25);
  assert.equal(attributes.transaction.merchant_url, MANUAL_VISA_CHECKOUT);
  assert.equal(attributes.transaction.mandate_id, attributes.mandates[0].mandate_id);
  assert.equal(Object.hasOwn(manualVisaCredentialAttributes(purchase, "buyer@example.test", "buyer", "US", null), "assurance_data"), false);
  assert.throws(() => manualVisaCredentialAttributes(purchase, "", "buyer", "US", null));

  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return Response.json({ data: { id: "instruction", attributes: { intent_id: "instruction" } } }, { status: 201 });
  });
  await submitEuropeOperation("credential", "card", "token", attributes);
  const confirmation = manualVisaConfirmation(purchase, "APPROVED");
  await submitEuropeOperation("confirmation", "card", "token", confirmation, "instruction");
  assert.equal(calls[0].url, "/api/cryptograms?visaFlow=v2&cardId=card&tokenId=token");
  assert.equal(calls[1].url, "/api/confirmations?visaFlow=v2&cardId=card&tokenId=token&intentId=instruction");
  const entry = confirmation.confirmation_data[0];
  assert.equal(entry.mandate_id, purchase.mandateId);
  assert.equal(entry.transaction_reference_id, purchase.referenceId);
  assert.deepEqual(entry.transaction_amount, attributes.transaction.transaction_amount);
  assert.equal(confirmation.instruction_completed, true);
  for (const outcome of ["DECLINED", "CANCELLED"]) {
    const report = manualVisaConfirmation(purchase, outcome);
    assert.equal(report.instruction_completed, false);
    assert.equal(report.confirmation_data[0].mandate_status, "ACTIVE");
  }
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 502 }));
  await assert.rejects(submitEuropeOperation("credential", "card", "token", attributes), EuropeOutcomeUnknown);
});

test("manual handoff requires complete credentials and never treats TAVV as a card security code", () => {
  const result = { status: "COMPLETED", intent_id: "instruction", network_token: "4111111111111111",
    exp_month: 3, exp_year: 2030, cryptogram: { type: "DAVV", value: "012" }, eci: "07" };
  assert.deepEqual(manualVisaCredential(result), { intentId: "instruction", networkToken: result.network_token,
    expiry: "03 / 30", davv: "012", eci: "07" });
  for (const change of [{ status: "CRYPTOGRAM_UNAVAILABLE" }, { exp_month: 0 }, { exp_year: 30 },
    { network_token: "" }, { intent_id: "" }, { cryptogram: { type: "TAVV", value: "012" } },
    { cryptogram: { type: "DAVV", value: "12" } }]) assert.throws(() => manualVisaCredential({ ...result, ...change }));
});
