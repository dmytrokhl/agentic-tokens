import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRejectedJourney } from "../src/certification-recovery.ts";

const snapshot = () => ({ version: 1, mode: "live", vaultId: "test-vault", threeDsPresentation: "iframe",
  card: { cardId: "saved-card", firstName: "Test", lastName: "User", email: "user@example.test", country: "DE", postalCode: "10115",
    enrollment: { tokenId: "saved-token", consumerId: "saved-consumer", deviceId: "saved-device", provisioningStatus: "ACTIVE", cardholderVerification: "passkey" } },
  rejection: { status: 409, error: "vic_upstream_error", detail: "Credentials are not available for this card's account country" } });

test("recovery preserves entered details, enrolled identifiers and presentation on the same server and vault", () => {
  const value = snapshot();
  assert.deepEqual(parseRejectedJourney(JSON.stringify(value), "live", "test-vault"), value);
  assert.throws(() => parseRejectedJourney(JSON.stringify(value), "sandbox", "test-vault"), /server and vault/);
  assert.throws(() => parseRejectedJourney(JSON.stringify(value), "live", "other-vault"), /server and vault/);
});

test("recovery rejects unknown outcomes, incomplete cards and credentials instead of replaying them", () => {
  for (const change of [v => { v.rejection.status = 502; }, v => { v.rejection.detail = "Unknown outcome"; },
    v => { v.rejection.error = "upstream_error"; }, v => { delete v.card.enrollment.deviceId; },
    v => { v.card.enrollment.provisioningStatus = "SUSPENDED"; }, v => { v.card.email = "invalid"; },
    v => { v.card.firstName = ""; }, v => { v.card.country = ""; }, v => { v.card.pan = "must-not-import"; },
    v => { v.assurance_data = ["must-not-replay"]; }, v => { v.card.enrollment.cryptogram = "must-not-import"; }]) {
    const value = snapshot(); change(value);
    assert.throws(() => parseRejectedJourney(JSON.stringify(value), "live", "test-vault"));
  }
  for (const raw of ["invalid", "null", "[]", "{}"])
    assert.throws(() => parseRejectedJourney(raw, "live", "test-vault"));
});
