import assert from "node:assert/strict";
import { test } from "node:test";
import { europePreparationError, europeVerificationAction } from "../src/europe-verification.ts";
import { EUROPE_MERCHANT } from "../src/europe-journey.ts";

test("Visa's returned phase selects an existing passkey or new binding without guessing from errors", () => {
  assert.equal(europeVerificationAction("authentication_ready"), "existing");
  for (const state of ["web_challenge_pending", "registration_ready"]) assert.equal(europeVerificationAction(state), "binding");
  assert.equal(europeVerificationAction("prepared"), "complete");
  for (const state of ["idle", "error", "unsupported_context", "otp_challenge_pending", "unsupported_challenge"]) {
    assert.equal(europeVerificationAction(state), null);
  }
});

test("preparation errors explain recovery without exposing raw provider or transport details", () => {
  assert.match(europePreparationError({ code: "verification_timeout" }), /timed out/);
  assert.match(europePreparationError({ code: "popup_blocked" }), /Allow popups/);
  assert.match(europePreparationError({ status: 403, message: "private-provider-data" }), /HTTP 403/);
  for (const error of [new Error("private-session-token"), { code: "private-provider-data", status: "secret" }, null]) {
    const result = europePreparationError(error);
    assert.match(result, /Could not check the passkey/);
    assert.doesNotMatch(result, /private-|secret/);
  }
});

test("verification and purchase share a public HTTPS merchant instead of the local app origin", () => {
  const url = new URL(EUROPE_MERCHANT.url);
  assert.equal(url.protocol, "https:");
  assert.equal(url.hostname, "www.bestbuy.com");
  assert.equal(EUROPE_MERCHANT.name, "Best Buy");
});
