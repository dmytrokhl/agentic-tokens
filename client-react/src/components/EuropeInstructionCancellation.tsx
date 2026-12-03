import { useEffect, useRef, useState } from "react";
import { fetchAccessToken, type AppConfig } from "../api";
import { continueEuropeSession, europeDeviceContext, EuropeOutcomeUnknown, parseAgentInputs, requireEuropeDeviceContext, submitEuropeOperation,
  type EuropeDeviceContext, type PaymentEvidence, type Purchase } from "../europe-payment";
import { prepareEuropeCard, prepareSandboxCard, type EuropeEnrollment } from "../europe-sandbox";
import type { PreparationSession } from "../preparation";
import { Button, Field } from "./ui";

export function EuropeInstructionCancellation({ config, cardId, enrollment, consumerEmail, purchase, intentId,
  agent, eligible, busy, setBusy, onCancelled, onUnknown, log, threeDsPresentation = "iframe", beforePopupNavigate }: {
  config: AppConfig; cardId: string; enrollment: EuropeEnrollment; consumerEmail: string; purchase: Purchase;
  intentId: string; agent: string; eligible: boolean; busy: boolean; setBusy: (value: boolean) => void;
  onCancelled: () => void; onUnknown: () => void; log: (message: string) => void;
  threeDsPresentation?: "popup" | "iframe";
  beforePopupNavigate?: (popup: Window) => Promise<void>;
}) {
  const [phase, setPhase] = useState("idle");
  const [inputs, setInputs] = useState("");
  const [message, setMessage] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const session = useRef<PreparationSession | null>(null);
  const evidence = useRef<PaymentEvidence | null>(null);
  const deviceContext = useRef<EuropeDeviceContext | null>(null);
  const generation = useRef(0);
  const submitting = useRef(false);
  const context = JSON.stringify([cardId, enrollment.tokenId, intentId, agent, purchase, "cancel"]);
  const currentContext = useRef(context);
  useEffect(() => { currentContext.current = context; }, [context]);
  useEffect(() => () => { generation.current += 1; session.current?.destroy(); evidence.current = null; deviceContext.current = null; }, []);

  function resetVerification() {
    generation.current += 1;
    session.current?.destroy(); session.current = null; evidence.current = null; deviceContext.current = null;
    setPhase("idle"); setInputs(""); setBusy(false);
  }

  async function prepare() {
    if (!eligible || busy || !container.current) return;
    resetVerification();
    const attempt = generation.current;
    setBusy(true);
    try {
      const accessToken = await fetchAccessToken();
      const { VgsAgenticAuth } = await import("../vgs-agentic-auth.js");
      if (attempt !== generation.current || !container.current) return;
      const prepareCard = config.vaultEnv === "live" ? prepareEuropeCard : prepareSandboxCard;
      const prepared = await prepareCard(enrollment, consumerEmail, config, window.location.origin,
        container.current, accessToken, (options) => new VgsAgenticAuth({ ...options, beforePopupNavigate }), () => currentContext.current,
        { amount: purchase.amount, currencyCode: purchase.currencyCode, merchantName: purchase.merchantName, merchantUrl: purchase.merchantUrl },
        false, false, false, threeDsPresentation);
      if (attempt !== generation.current) { prepared.destroy(); return; }
      session.current = prepared;
      setPhase(prepared.preparationState ?? "unsupported_context");
      setMessage("Complete the verification requested by Visa, then cancel this instruction.");
    } catch {
      if (attempt === generation.current) {
        resetVerification(); setMessage("Cancellation verification could not start. Prepare a fresh attempt.");
      }
    } finally { if (attempt === generation.current) setBusy(false); }
  }

  async function verify() {
    if (!eligible || busy || !session.current) return;
    const attempt = generation.current;
    setBusy(true);
    try {
      const result = await continueEuropeSession(session.current);
      if (attempt !== generation.current) return;
      setPhase(result.phase);
      if (result.evidence) {
        deviceContext.current = europeDeviceContext(session.current, enrollment.deviceId);
        evidence.current = result.evidence;
        session.current.destroy(); session.current = null;
        setMessage("Verification complete. Cancel the instruction when ready.");
      }
    } catch {
      if (attempt === generation.current) {
        resetVerification(); setMessage("Cancellation verification stopped. Prepare a fresh attempt.");
      }
    } finally { if (attempt === generation.current) setBusy(false); }
  }

  async function cancel() {
    if (!eligible || busy || submitting.current || !evidence.current || phase !== "complete") return;
    submitting.current = true;
    const attempt = generation.current;
    setBusy(true);
    try {
      const supplied = agent === "open-source" ? { agent } : parseAgentInputs(inputs, "cancel");
      if (supplied.agent !== agent) throw new Error("Use the same agent as the credential request.");
      await submitEuropeOperation("cancel", cardId, enrollment.tokenId,
        { ...supplied, assurance_data: evidence.current, device_context: requireEuropeDeviceContext(deviceContext.current) }, intentId);
      if (attempt !== generation.current) return;
      evidence.current = null; deviceContext.current = null; setInputs(""); setPhase("cancelled");
      setMessage("Visa confirmed cancellation of this instruction and its mandates.");
      log("Visa cancelled the instruction and its mandates."); onCancelled();
    } catch (error) {
      if (attempt !== generation.current) return;
      if (error instanceof EuropeOutcomeUnknown) {
        evidence.current = null; deviceContext.current = null; setInputs(""); setPhase("unknown"); onUnknown();
      } else {
        resetVerification();
      }
      setMessage((error as Error).message);
    } finally { submitting.current = false; if (attempt === generation.current) setBusy(false); }
  }

  const waiting = ["web_challenge_pending", "registration_ready", "authentication_ready", "awaiting_payment"].includes(phase);
  const action = phase === "web_challenge_pending" ? "Open cancellation 3DS verification"
    : phase === "registration_ready" ? "Register passkey for cancellation" : "Authenticate cancellation";
  return <>
    <p className="text-sm">Cancellation permanently cancels this instruction and all its mandates. Already issued credentials remain valid.</p>
    <Button onClick={prepare} disabled={!eligible || busy || phase === "complete" || waiting}>Prepare cancellation verification</Button>
    {waiting && <Button onClick={verify} disabled={!eligible || busy}>{action}</Button>}
    {busy && waiting && <Button variant="secondary" onClick={() => { resetVerification(); setMessage("Verification stopped. The instruction was not cancelled."); }}>Stop cancellation verification</Button>}
    <div ref={container} />
    {phase === "complete" && agent !== "open-source" && <Field label="Agent cancellation inputs (JSON)">
      <textarea aria-label="Agent cancellation inputs" className="input min-h-24" value={inputs} disabled={!eligible || busy}
        placeholder={'{"agent":"<same-agent>","agent_signature":{...}}'} onChange={(event) => setInputs(event.target.value)} />
    </Field>}
    <Button variant="secondary" onClick={cancel} disabled={!eligible || busy || phase !== "complete"}>Cancel instruction and mandates</Button>
    {message && <p role="status" className="text-sm my-3">{message}</p>}
  </>;
}
