const merchant = Object.freeze({
  merchantName: "Cleverbridge",
  merchantUrl: "https://tapkit-demo.cleverbridge.com/mycontent/1736/fortress_defense.html",
  currency: "EUR",
  billingModel: "Annual subscription · renews automatically",
});

export const CERTIFICATION_PURCHASES = Object.freeze([
  ["25.00", "Basic", "295360"],
  ["50.00", "Professional", "295361"],
  ["300.00", "Ultimate", "296507"],
].map(([amount, edition, cart]) => Object.freeze({
  ...merchant,
  amount,
  productName: `Fortress Defense ${edition}`,
  checkoutUrl: `https://tapkit-demo.cleverbridge.com/nbcx/1736/checkout/steps/visa_demo?cart=${cart}`,
  request: `Help me buy Fortress Defense ${edition} for €${Number(amount)}.`,
})));

export const CERTIFICATION_PURCHASE = CERTIFICATION_PURCHASES[2];

export function certificationPurchase(amount = CERTIFICATION_PURCHASE.amount) {
  const purchase = CERTIFICATION_PURCHASES.find((item) => item.amount === amount);
  if (!purchase) throw Object.assign(new Error("Choose EUR 25, 50, or 300 before starting checkout."), { status: 400 });
  return purchase;
}
