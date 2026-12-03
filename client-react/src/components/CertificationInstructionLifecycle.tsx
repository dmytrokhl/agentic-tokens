import { useState, useSyncExternalStore } from "react";
import type { AppConfig } from "../api";
import { createCertificationLifecycle, type CertificationOutcome } from "../certification-lifecycle";
import type { EuropeDeviceContext, Purchase } from "../europe-payment";
import type { EuropeEnrollment } from "../europe-sandbox";
import { EuropeInstructionCancellation } from "./EuropeInstructionCancellation";
import { prepareRecordingPopup } from "../certification-recording";
import { Button, Field } from "./ui";

export function CertificationInstructionLifecycle({ config, cardId, enrollment, consumerEmail, purchase, intentId,
  agent, outcome, productionDeclineTest = false, deviceContext, threeDsPresentation, busy, setBusy, log, onActivity }: {
  config: AppConfig; cardId: string; enrollment: EuropeEnrollment; consumerEmail: string; purchase: Purchase;
  intentId: string; agent: string; outcome: CertificationOutcome; threeDsPresentation: "popup" | "iframe";
  productionDeclineTest?: boolean;
  deviceContext: EuropeDeviceContext;
  busy: boolean; setBusy: (value: boolean) => void; log: (message: string) => void; onActivity: () => void;
}) {
  const sandbox = config.vaultEnv === "sandbox";
  const [lifecycle] = useState(() => createCertificationLifecycle({ cardId, tokenId: enrollment.tokenId,
    intentId, agent, purchase, outcome, sandbox, productionDeclineTest, deviceContext }));
  const state = useSyncExternalStore(lifecycle.subscribe, lifecycle.getSnapshot);
  const [cancellation, setCancellation] = useState(false);
  const [reportOutcome, setReportOutcome] = useState<CertificationOutcome>(sandbox || productionDeclineTest ? "DECLINED" : "CANCELLED");
  const [acknowledged, setAcknowledged] = useState(false);
  const locked = busy || state.busy;

  async function retrieve() {
    if (locked || lifecycle.getSnapshot().busy || cancellation || state.status !== "active") return;
    onActivity(); setBusy(true); setAcknowledged(false);
    try {
      await lifecycle.retrieve();
      if (lifecycle.getSnapshot().status === "credential_pending") {
        log("Subsequent credential received for the existing instruction. No merchant payment submitted.");
      }
    } catch { log("Subsequent credential retrieval stopped. Inspect the operation status before continuing."); }
    finally { setBusy(false); }
  }

  async function report() {
    if (locked || lifecycle.getSnapshot().busy || !acknowledged || state.status !== "credential_pending") return;
    onActivity(); setBusy(true);
    try {
      await lifecycle.report(reportOutcome, sandbox || productionDeclineTest ? "simulated" : "unused");
      setAcknowledged(false);
      log(`Visa accepted the ${sandbox ? "simulated sandbox" : productionDeclineTest ? "simulated production" : "unused credential"} ${reportOutcome} report for the subsequent transaction.`);
    } catch { log("Subsequent transaction confirmation stopped. Inspect the operation status before continuing."); }
    finally { setBusy(false); }
  }

  return <section className="certification-outcome certification-instruction-lifecycle" aria-label="Instruction lifecycle">
    <h2>Additional certification checks</h2>
    <p>Retrieve another credential or cancel the existing instruction. These actions do not submit another merchant payment.</p>
    {state.status === "completed" && <p role="status">The instruction was reported complete. Further retrieval and cancellation are disabled.</p>}
    {state.status === "cancelled" && <p role="status">Instruction cancelled. Further credential retrieval is disabled.</p>}
    {state.status === "unknown" && <p role="alert">The operation outcome is unknown. Reconcile the instruction before continuing.</p>}
    {state.credential && <p>Subsequent credential ending {state.credential.tokenLast4}.</p>}
    {state.status === "active" && !cancellation && <div className="certification-chat-actions">
      <Button onClick={retrieve} disabled={locked}>Get subsequent credential</Button>
      <Button variant="secondary" disabled={locked} onClick={() => { onActivity(); setCancellation(true); }}>Cancel this instruction</Button>
    </div>}
    {state.status === "credential_pending" && <div className="certification-outcome">
      <h3>Report the subsequent credential outcome</h3>
      <p>{sandbox ? "Report a simulated sandbox outcome. DECLINED keeps the instruction active, matching the earlier certification sequence."
        : productionDeclineTest ? "Report a simulated DECLINED outcome to production Visa. No merchant payment was submitted and no issuer decline was tested."
          : "No merchant payment was submitted with this credential. Report it as unused before cancelling the instruction."}</p>
      {sandbox && <Field label="Subsequent sandbox outcome"><select aria-label="Subsequent sandbox outcome" className="input" value={reportOutcome}
        disabled={locked} onChange={(event) => { setReportOutcome(event.target.value as CertificationOutcome); setAcknowledged(false); }}>
        <option>DECLINED</option><option>CANCELLED</option><option>APPROVED</option>
      </select></Field>}
      <label className="certification-observed"><input type="checkbox" checked={acknowledged} disabled={locked}
        onChange={(event) => setAcknowledged(event.target.checked)} />
        {sandbox ? "I am reporting a simulated sandbox outcome." : productionDeclineTest
          ? "I am sending a simulated DECLINED report to production Visa, without a merchant payment."
          : "This credential was not used for a merchant payment."}
      </label>
      <Button onClick={report} disabled={locked || !acknowledged}>{sandbox ? "Report subsequent sandbox outcome"
        : productionDeclineTest ? "Report subsequent simulated production decline" : "Report unused credential"}</Button>
    </div>}
    {cancellation && <>
      <EuropeInstructionCancellation key={`${intentId}:${state.purchase.referenceId}`} config={config} cardId={cardId} enrollment={enrollment}
        consumerEmail={consumerEmail} purchase={state.purchase} intentId={intentId} agent={agent} threeDsPresentation={threeDsPresentation}
        eligible={state.status === "active"} busy={locked} setBusy={setBusy} log={log}
        beforePopupNavigate={prepareRecordingPopup}
        onCancelled={() => lifecycle.cancelled()} onUnknown={() => lifecycle.unknown()} />
      {state.status === "active" && <Button variant="secondary" disabled={locked} onClick={() => setCancellation(false)}>Back to credential actions</Button>}
    </>}
    {state.message && <p role="status">{state.message}</p>}
  </section>;
}
