import { credentialSummary, EuropeOutcomeUnknown, nextEuropePurchase, purchaseMandates, purchaseTransaction,
  requireEuropeDeviceContext, submitEuropeOperation, type EuropeDeviceContext, type Purchase } from "./europe-payment.ts";

export type CertificationOutcome = "APPROVED" | "DECLINED" | "CANCELLED";
type Status = "active" | "credential_pending" | "completed" | "cancelled" | "unknown";
type ReportSource = "simulated" | "unused";
export function canReportSimulatedOutcome(sandbox: boolean, productionDeclineTest: boolean, outcome: CertificationOutcome) {
  return sandbox || (productionDeclineTest && outcome === "DECLINED");
}

export function canReportMerchantOutcome(phase: string, issued: boolean, confirmed: boolean,
  merchantRequested: boolean, runner: Record<string, unknown> | null) {
  return ["merchant", "merchant_outcome_unknown"].includes(phase) && issued && !confirmed && merchantRequested
    && !!runner && ["submitted", "unknown", "blocked", "rejected"].includes(String(runner.phase));
}
interface Snapshot {
  status: Status; busy: boolean; purchase: Purchase;
  credential: ReturnType<typeof credentialSummary> | null; message: string;
}

export function createCertificationLifecycle({ cardId, tokenId, intentId, agent, purchase, outcome, sandbox, productionDeclineTest = false, deviceContext,
  send = submitEuropeOperation }: {
  cardId: string; tokenId: string; intentId: string; agent: string; purchase: Purchase;
  outcome: CertificationOutcome; sandbox: boolean; productionDeclineTest?: boolean; deviceContext: EuropeDeviceContext; send?: typeof submitEuropeOperation;
}) {
  const context = requireEuropeDeviceContext(deviceContext);
  let state: Snapshot = { status: outcome === "APPROVED" ? "completed" : "active", busy: false,
    purchase, credential: null, message: "" };
  const listeners = new Set<() => void>();
  function update(change: Partial<Snapshot>) {
    state = { ...state, ...change };
    listeners.forEach((listener) => listener());
  }
  function failed(error: unknown) {
    update({ busy: false, ...(error instanceof EuropeOutcomeUnknown ? { status: "unknown" as const } : {}),
      message: error instanceof Error ? error.message : "The operation stopped. Check its outcome before continuing." });
  }
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async retrieve() {
      if (state.status !== "active" || state.busy) return;
      update({ busy: true, message: "Requesting another credential under the same instruction. No merchant payment will be submitted." });
      try {
        const next = nextEuropePurchase(state.purchase);
        const result = await send("retrieve", cardId, tokenId, {
          agent, mandates: purchaseMandates(next), transaction: purchaseTransaction(next), device_context: { ...context },
        }, intentId);
        const credential = credentialSummary(result);
        if (!credential.usable || credential.intentId !== intentId) {
          throw new EuropeOutcomeUnknown("The subsequent credential could not be verified for this instruction. Reconcile before another operation.");
        }
        update({ status: "credential_pending", busy: false, purchase: next, credential,
          message: "Subsequent credential received. Report its outcome before another retrieval or instruction cancellation." });
      } catch (error) { failed(error); throw error; }
    },
    async report(outcome: CertificationOutcome, source: ReportSource) {
      if (state.status !== "credential_pending" || state.busy) return;
      if (!(canReportSimulatedOutcome(sandbox, productionDeclineTest, outcome) && source === "simulated")
        && !(source === "unused" && outcome === "CANCELLED")) {
        throw new Error("Live certification requires an explicit production decline test for a simulated DECLINED report. Otherwise report the unused credential as CANCELLED.");
      }
      update({ busy: true, message: "Reporting the subsequent credential outcome to Visa." });
      try {
        const completed = outcome === "APPROVED";
        const current = state.purchase;
        const result = await send("confirmation", cardId, tokenId, {
          agent, instruction_completed: completed, confirmation_data: [{
            mandate_id: current.mandateId, mandate_status: completed ? "COMPLETED" : "ACTIVE",
            transaction_reference_id: current.referenceId, transaction_status: outcome,
            transaction_timestamp: String(Math.floor(Date.now() / 1000)),
            transaction_amount: purchaseTransaction(current).transaction_amount,
          }],
        }, intentId);
        if (result.intent_id !== intentId) throw new EuropeOutcomeUnknown("The outcome report returned an unexpected instruction. Reconcile before continuing.");
        update({ status: completed ? "completed" : "active", busy: false,
          message: `Visa accepted the ${source === "simulated" ? "simulated" : "unused credential"} ${outcome} report.` });
      } catch (error) { failed(error); throw error; }
    },
    cancelled() {
      if (state.status === "active" && !state.busy) update({ status: "cancelled", message: "Visa confirmed instruction cancellation." });
    },
    unknown() { update({ status: "unknown", busy: false, message: "The cancellation outcome is unknown. Reconcile before another operation." }); },
  };
}
