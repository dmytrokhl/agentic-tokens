import assert from "node:assert/strict";
import { test } from "node:test";
import { collectValidationMessage, collectFailureMessage } from "../src/collect/collect-errors.ts";

test("Collect field rejection displays messages without serializing field state", () => {
  assert.equal(collectValidationMessage({ pan: { errorMessages: ["Card number is invalid"], value: "must-not-display" },
    cvc: { errorMessages: ["Security code is required"] } }), "Card number: Card number is invalid CVV: Security code is required");
});
test("unknown or transport errors are not classified as safe validation retries", () => {
  for (const value of [undefined, null, {}, [], { pan: { errorMessages: [] } }, new Error("Network unavailable")]) {
    assert.equal(collectValidationMessage(value), null);
    assert.ok(collectFailureMessage(value).length > 0);
  }
  assert.equal(collectFailureMessage(new Error("The card was created. Do not save again.")), "The card was created. Do not save again.");
});
