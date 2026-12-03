export interface CertificationPurchase {
  productName: string;
  merchantName: string;
  merchantUrl: string;
  checkoutUrl: string;
  amount: string;
  currency: string;
  billingModel: string;
  request: string;
}

export function selectCertificationPurchase(purchases: CertificationPurchase[], amount: string): CertificationPurchase {
  const purchase = purchases.find((item) => item.amount === amount && item.currency === "EUR");
  if (!purchase) throw new Error("Choose EUR 25, 50, or 300 before starting checkout.");
  return purchase;
}

export function matchesCertificationRequest(request: string, purchase: CertificationPurchase): boolean {
  const normalize = (value: string) => value.trim().replace(/\s+/g, " ").replace(/\.$/, "").toLowerCase();
  return [purchase.request, `Help me buy ${purchase.productName} for ${Number(purchase.amount)} EUR.`]
    .some((example) => normalize(request) === normalize(example));
}
