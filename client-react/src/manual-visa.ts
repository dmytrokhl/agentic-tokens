import type { AppConfig } from "./api.ts";
import { createEuropePurchase, openSourceConsumer, purchaseMandates, purchaseTransaction, type Purchase } from "./europe-payment.ts";
import type { StepKey } from "./flow.ts";

export const MANUAL_VISA_CHECKOUT = "https://www.cleverbridge.com/nbcx/1736/checkout/steps/visa_demo?id=kpCNTEKnWt";
export const MANUAL_VISA_AMOUNT = "25.00";
export const MANUAL_VISA_MERCHANT = "Cleverbridge";

export function manualVisaSteps(steps: StepKey[], enabled: boolean): StepKey[] {
  return enabled ? steps.filter((step) => step !== "intent") : steps;
}

export function manualVisaSessionOptions(config: AppConfig, origin: string) {
  if (config.mockMode || config.vaultEnv !== "live" || config.visaEnvironment !== "live"
    || !config.visaLocalApi || !config.developerLiveTesting || new URL(origin).protocol !== "https:") {
    throw new Error("Open the configured local HTTPS production demo with developer live testing enabled.");
  }
  return { environment: "live", localApiBase: `${origin}/api/visa-local`,
    authenticationAmount: MANUAL_VISA_AMOUNT, currencyCode: "840", merchantName: MANUAL_VISA_MERCHANT };
}

export function manualVisaPurchase(): Purchase {
  return createEuropePurchase(MANUAL_VISA_AMOUNT, "USD", MANUAL_VISA_MERCHANT, MANUAL_VISA_CHECKOUT,
    "1", new Date(Date.now() + 30 * 60_000).toISOString());
}

export function manualVisaCredentialAttributes(purchase: Purchase, email: string, username: string,
  country: string, assurance: unknown[] | null) {
  return { agent: "open-source", purchase_type: "PURCHASE_HITL", dynamic_data_type: "DAVV",
    consumer: openSourceConsumer(email, username, country, "en"),
    mandates: purchaseMandates(purchase), transaction: purchaseTransaction(purchase),
    ...(assurance?.length ? { assurance_data: assurance.map((entry) => {
      if (!entry || typeof entry !== "object") throw new Error("The verification result is invalid. Repeat cardholder verification.");
      return { verificationEntity: "10", ...entry };
    }) } : {}) };
}

export interface ManualVisaCredential {
  intentId: string; networkToken: string; expiry: string; davv: string; eci: string | null;
}

export interface ManualVisaPayment {
  purchase: Purchase;
  credential: ManualVisaCredential;
}

export function manualVisaCredential(result: Record<string, unknown>): ManualVisaCredential {
  const cryptogram = result.cryptogram as { type?: string; value?: string } | undefined;
  const month = Number(result.exp_month), year = Number(result.exp_year);
  if (result.status !== "COMPLETED" || typeof result.intent_id !== "string" || !result.intent_id
    || typeof result.network_token !== "string" || !/^\d{13,19}$/.test(result.network_token)
    || !Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(year) || year < 2000 || year > 9999
    || cryptogram?.type !== "DAVV" || !/^\d{3}$/.test(cryptogram.value ?? "")) {
    throw new Error("Visa did not return a complete token and three-digit DAVV. Check the recorded outcome before requesting again.");
  }
  return { intentId: result.intent_id, networkToken: result.network_token,
    expiry: `${String(month).padStart(2, "0")} / ${String(year).slice(-2)}`, davv: cryptogram.value!,
    eci: typeof result.eci === "string" ? result.eci : null };
}

export function manualVisaConfirmation(purchase: Purchase, outcome: "APPROVED" | "DECLINED" | "CANCELLED") {
  return { agent: "open-source", instruction_completed: outcome === "APPROVED", confirmation_data: [{
    mandate_id: purchase.mandateId, mandate_status: outcome === "APPROVED" ? "COMPLETED" : "ACTIVE",
    transaction_reference_id: purchase.referenceId, transaction_status: outcome,
    transaction_timestamp: String(Math.floor(Date.now() / 1000)),
    transaction_amount: purchaseTransaction(purchase).transaction_amount,
    merchant_name: purchase.merchantName, merchant_url: purchase.merchantUrl,
  }] };
}
