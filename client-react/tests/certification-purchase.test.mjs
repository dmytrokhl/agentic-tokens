import assert from "node:assert/strict";
import { test } from "node:test";
import { CERTIFICATION_PURCHASES } from "../../server/certification-purchase.js";
import { matchesCertificationRequest, selectCertificationPurchase } from "../src/certification-purchase.ts";
import { createEuropePurchase, purchaseMandates, purchaseTransaction, credentialHandoff } from "../src/europe-payment.ts";

for (const [amount, cart, edition] of [["25.00", "295360", "Basic"], ["50.00", "295361", "Professional"], ["300.00", "296507", "Ultimate"]]) {
  test(`EUR ${amount} keeps the selected cart, request, mandate, and credential amount aligned`, () => {
    const selected = selectCertificationPurchase(CERTIFICATION_PURCHASES, amount);
    assert.equal(new URL(selected.checkoutUrl).searchParams.get("cart"), cart);
    assert.equal(selected.productName, `Fortress Defense ${edition}`);
    assert.equal(matchesCertificationRequest(selected.request, selected), true);
    assert.equal(matchesCertificationRequest(`Help me buy ${selected.productName} for ${Number(amount)} EUR.`, selected), true);
    for (const other of CERTIFICATION_PURCHASES.filter((item) => item.amount !== amount)) {
      assert.equal(matchesCertificationRequest(other.request, selected), false);
    }
    const purchase = createEuropePurchase(selected.amount, selected.currency, selected.merchantName, selected.merchantUrl,
      "1", new Date(Date.now() + 3600000).toISOString());
    assert.equal(purchase.amount, amount);
    assert.deepEqual(purchaseMandates(purchase)[0].decline_threshold, { amount: Number(amount), currency_code: "EUR" });
    assert.deepEqual(purchaseTransaction(purchase).transaction_amount, { transaction_amount: amount, transaction_currency_code: "EUR" });
    assert.deepEqual(credentialHandoff(purchase, "credential").encryptedInstructionPayload.transactionAmount,
      { transactionAmount: amount, transactionCurrencyCode: "EUR" });
  });
}

test("unsupported amount selection cannot fall back to another cart", () => {
  for (const amount of ["0.00", "25", "50.01", "100.00"]) {
    assert.throws(() => selectCertificationPurchase(CERTIFICATION_PURCHASES, amount));
  }
});
