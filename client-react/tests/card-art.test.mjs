import assert from "node:assert/strict";
import { test } from "node:test";
import { readVisaCardDisplay, validVisaCardDisplay, fetchVisaCardImage } from "../src/card-art.ts";
import { enrollEuropeCard } from "../src/europe-sandbox.ts";
import { parseRejectedJourney } from "../src/certification-recovery.ts";

const guid = "a".repeat(32);
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const metadata = { backgroundColor: "0x7aff54", foregroundColor: "0xffffff", labelColor: "0x7aff54",
  contactName: "Issuer", shortDescription: "Visa Debit", cardData: [
    { guid: "symbol", contentType: "cardSymbol" }, { guid, contentType: "digitalCardArt" },
  ] };
const expected = { artGuid: guid, backgroundColor: "#7aff54", foregroundColor: "#ffffff", labelColor: "#7aff54",
  issuerName: "Issuer", description: "Visa Debit", lastFour: "1234" };

test("enrollment retains artwork and FPAN last four without storing credentials", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: { id: "token", attributes: {
    enrollment: { cardMetaData: metadata, paymentInstrument: { last4: "1234", accountNumber: "must-not-store" } },
    provision: { tokenInfo: { tokenStatus: "ACTIVE", last4: "9999", encTokenInfo: "must-not-store" } },
  } } }));
  const enrollment = await enrollEuropeCard("card", "buyer@example.test");
  assert.deepEqual(enrollment.cardDisplay, expected);
  assert.equal(JSON.stringify(enrollment).includes("must-not-store"), false);
});

test("metadata without art retains issuer colors, and unsafe fields cannot reach the renderer", () => {
  assert.equal(readVisaCardDisplay(null, undefined), undefined);
  assert.deepEqual(readVisaCardDisplay({ cardMetaData: { backgroundColor: "0x123456" } }), { backgroundColor: "#123456" });
  assert.deepEqual(readVisaCardDisplay({ cardMetaData: { backgroundColor: "url(https://evil.test)",
    cardData: [{ contentType: "digitalCardArt", guid: "../../secrets" }] }, paymentInstrument: { last4: "123456789" } }), undefined);
  assert.equal(validVisaCardDisplay(expected), true);
  for (const value of [null, [], { ...expected, imageUrl: "https://evil.test" }, { ...expected, artGuid: "../" },
    { ...expected, foregroundColor: "red" }, { ...expected, lastFour: "123456" }]) assert.equal(validVisaCardDisplay(value), false);
});

test("artwork is requested from the local backend and only PNG data URLs can be returned", async (t) => {
  const signal = new AbortController().signal;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    return Response.json({ data: { attributes: { mime_type: "image/png", encoded_data: png } } });
  });
  assert.equal(await fetchVisaCardImage(guid, signal), `data:image/png;base64,${png}`);
  assert.equal(calls[0].url, `/api/card-art?guid=${guid}`);
  assert.equal(calls[0].options.signal, signal);
  await assert.rejects(fetchVisaCardImage("https://evil.test", signal));
  assert.equal(calls.length, 1);
  for (const attributes of [{ mime_type: "text/html", encoded_data: png }, { mime_type: "image/png", encoded_data: "bad" }]) {
    t.mock.method(globalThis, "fetch", async () => Response.json({ data: { attributes } }));
    await assert.rejects(fetchVisaCardImage(guid, signal), /Invalid card artwork/);
  }
});

test("saved journey recovery retains display metadata and rejects injected credential fields", () => {
  const value = { version: 1, mode: "live", vaultId: "vault", threeDsPresentation: "popup",
    card: { cardId: "card", firstName: "Test", lastName: "User", email: "user@example.test", country: "DE", postalCode: "10115",
      enrollment: { tokenId: "token", deviceId: "device", consumerId: "consumer", provisioningStatus: "ACTIVE",
        cardholderVerification: "passkey", cardDisplay: expected } },
    rejection: { status: 409, error: "vic_upstream_error", detail: "Credentials are not available for this card's account country" } };
  assert.deepEqual(parseRejectedJourney(JSON.stringify(value), "live", "vault").card.enrollment.cardDisplay, expected);
  value.card.enrollment.cardDisplay = { ...expected, pan: "must-not-import" };
  assert.throws(() => parseRejectedJourney(JSON.stringify(value), "live", "vault"));
});
