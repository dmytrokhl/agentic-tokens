import assert from "node:assert/strict";
import { test } from "node:test";
import subscriptions from "../../netlify/functions/subscriptions.js";
import paymentRequests from "../../netlify/functions/payment-requests.js";

test("hosted wallet and request handlers read predecessor writes through the uncached strong endpoint", async (t) => {
  const previous = globalThis.netlifyBlobsContext;
  globalThis.netlifyBlobsContext = Buffer.from(JSON.stringify({ siteID: "synthetic-site", token: "synthetic-token",
    edgeURL: "https://eventual.invalid", uncachedEdgeURL: "https://strong.invalid" })).toString("base64");
  t.after(() => { if (previous === undefined) delete globalThis.netlifyBlobsContext; else globalThis.netlifyBlobsContext = previous; });
  const current = new Map([
    ["/synthetic-site/site:agentic-subscriptions/buyer", { buyerId: "buyer", cardId: "card", tokenId: "token", intentId: "fresh-instruction", status: "active" }],
    ["/synthetic-site/site:agentic-payment-requests/request", { id: "request", buyerId: "buyer", amount: 5, status: "completed", intentId: "fresh-instruction", confirmationId: "confirmed" }],
  ]);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (input, options = {}) => {
    const url = new URL(input); const method = (options.method ?? "GET").toUpperCase();
    calls.push({ origin: url.origin, method });
    if (method === "PUT") {
      current.set(url.pathname, JSON.parse(options.body));
      return new Response(null, { status: 200, headers: { etag: "synthetic-etag" } });
    }
    if (method === "DELETE") { current.delete(url.pathname); return new Response(null, { status: 204 }); }
    const result = url.origin === "https://strong.invalid" ? current.get(url.pathname)
      : { status: "pending", intentId: "stale-instruction" };
    return result ? Response.json(result) : new Response(null, { status: 404 });
  });
  const invoke = (handler, path, method = "GET", body) => handler(new Request(`https://merchant.invalid/api/${path}`, {
    method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  }));
  const wallet = await (await invoke(subscriptions, "subscriptions/buyer")).json();
  assert.equal(wallet.subscription.intentId, "fresh-instruction");
  const request = await (await invoke(paymentRequests, "payment-requests/request")).json();
  assert.equal(request.status, "completed"); assert.equal(request.confirmationId, "confirmed");
  const mergedWallet = await (await invoke(subscriptions, "subscriptions/buyer", "POST", { mandateUsed: 1 })).json();
  assert.equal(mergedWallet.subscription.intentId, "fresh-instruction");
  assert.equal(mergedWallet.subscription.tokenId, "token");
  const mergedRequest = await (await invoke(paymentRequests, "payment-requests/request", "PUT", { redeemed: true })).json();
  assert.equal(mergedRequest.confirmationId, "confirmed");
  assert.equal(mergedRequest.status, "completed");
  await invoke(subscriptions, "subscriptions/buyer", "DELETE");
  const canceled = await (await invoke(subscriptions, "subscriptions/buyer")).json();
  assert.equal(canceled.subscription.active, false);
  await invoke(paymentRequests, "payment-requests/request", "DELETE");
  assert.equal((await invoke(paymentRequests, "payment-requests/request")).status, 404);
  assert.ok(calls.length > 5);
  assert.ok(calls.every((call) => call.origin === "https://strong.invalid"));
});
