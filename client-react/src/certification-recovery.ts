import { validVisaCardDisplay } from "./card-art.ts";
import type { EuropeEnrollment } from "./europe-sandbox.ts";

export interface SavedAgentCard {
  cardId: string;
  enrollment: EuropeEnrollment;
  firstName: string;
  lastName: string;
  email: string;
  country: string;
  postalCode: string;
}

export interface RejectedJourney {
  version: 1;
  mode: "sandbox" | "live";
  vaultId: string;
  card: SavedAgentCard;
  threeDsPresentation: "popup" | "iframe";
  rejection: { status: 409; error: "vic_upstream_error"; detail: string };
}

const countryRejection = "Credentials are not available for this card's account country";

function objectWithKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).every((key) => keys.includes(key));
}

function text(value: unknown, max = 255): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= max;
}

export function parseRejectedJourney(raw: string, mode: "sandbox" | "live", vaultId: string): RejectedJourney {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error("Enter valid saved journey JSON."); }
  if (!objectWithKeys(value, ["version", "mode", "vaultId", "card", "threeDsPresentation", "rejection"])
    || value.version !== 1 || value.mode !== mode || value.vaultId !== vaultId
    || !["popup", "iframe"].includes(String(value.threeDsPresentation))) {
    throw new Error("The saved journey must match this server and vault.");
  }
  const { card, rejection } = value;
  if (!objectWithKeys(rejection, ["status", "error", "detail"]) || rejection.status !== 409
    || rejection.error !== "vic_upstream_error" || rejection.detail !== countryRejection) {
    throw new Error("Only an explicit credential country rejection can be restored for retry.");
  }
  if (!objectWithKeys(card, ["cardId", "enrollment", "firstName", "lastName", "email", "country", "postalCode"])
    || ![card.cardId, card.firstName, card.lastName, card.email, card.postalCode].every((value) => text(value))
    || typeof card.country !== "string" || !/^[A-Z]{2}$/.test(card.country)
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(card.email))) {
    throw new Error("The saved journey needs a card ID and complete contact and billing details.");
  }
  const enrollment = card.enrollment;
  if (!objectWithKeys(enrollment, ["tokenId", "deviceId", "consumerId", "provisioningStatus", "cardholderVerification", "cardDisplay"])
    || (enrollment.cardDisplay !== undefined && !validVisaCardDisplay(enrollment.cardDisplay))
    || !text(enrollment.tokenId) || !text(enrollment.deviceId) || !text(enrollment.consumerId)
    || enrollment.provisioningStatus !== "ACTIVE" || enrollment.cardholderVerification !== "passkey") {
    throw new Error("The saved journey needs its active Visa token, consumer ID, and enrolled device ID.");
  }
  return value as unknown as RejectedJourney;
}
