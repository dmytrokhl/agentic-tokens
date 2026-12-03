import { useRef, useState } from "react";
import { EuropeOutcomeUnknown, submitEuropeOperation } from "../europe-payment";
import { MANUAL_VISA_CHECKOUT, manualVisaConfirmation, manualVisaCredential,
  manualVisaCredentialAttributes, manualVisaPurchase } from "../manual-visa";
import { useAppState } from "../useAppState";
import { Step } from "./Step";
import { Button, Field, Row } from "./ui";

export function ManualVisaPayment() {
  const { state, setState, log, completeStep } = useAppState();
  const [username, setUsername] = useState("");
  const [country, setCountry] = useState("");
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [message, setMessage] = useState("");
  const attempted = useRef(false);
  const payment = state.manualVisaPayment;

  async function requestCredential() {
    if (attempted.current || !state.cardId || !state.tokenId) return;
    setBusy(true);
    setMessage("");
    try {
      const purchase = manualVisaPurchase();
      const attributes = manualVisaCredentialAttributes(purchase, state.consumerEmail, username, country, state.assuranceData);
      attempted.current = true;
      setLocked(true);
      const result = await submitEuropeOperation("credential", state.cardId, state.tokenId, attributes);
      let credential;
      try { credential = manualVisaCredential(result); }
      catch (error) { throw new EuropeOutcomeUnknown((error as Error).message); }
      setState((previous) => ({ ...previous, intentId: credential.intentId, manualVisaPayment: { purchase, credential } }));
      log("Visa v2 returned the manual checkout credential. No merchant payment was submitted.");
      completeStep("cryptogram");
    } catch (error) {
      if (!(error instanceof EuropeOutcomeUnknown)) {
        attempted.current = false;
        setLocked(false);
      }
      setMessage((error as Error).message);
    } finally { setBusy(false); }
  }

  return <>
    <Step stepKey="cryptogram" title="Get Visa v2 token + DAVV — USD 25.00">
      <p>This request creates the instruction and returns one payment credential. It does not submit a merchant payment.</p>
      <Row>
        <Field label="Amount"><input className="input" readOnly value="25.00" /></Field>
        <Field label="Currency"><input className="input" readOnly value="USD" /></Field>
      </Row>
      <Field label="Merchant"><input className="input" readOnly value="Cleverbridge" /></Field>
      <Field label="Consumer username">
        <input className="input" value={username} disabled={locked || busy} onChange={(event) => setUsername(event.target.value)} />
      </Field>
      <Field label="Consumer country (two letters)">
        <input className="input" value={country} maxLength={2} placeholder="US" disabled={locked || busy}
          onChange={(event) => setCountry(event.target.value.toUpperCase())} />
      </Field>
      <p>Enter the consumer’s actual country. Card issuance country does not determine this field.</p>
      <Button onClick={requestCredential} disabled={locked || busy || !username.trim() || country.length !== 2}>
        {busy ? "Requesting credential…" : "Get USD 25 token + DAVV"}
      </Button>
      {message && <p role="alert">{message}</p>}
    </Step>
    {payment && <section className="bg-white border rounded-lg p-4 mb-3" aria-label="Manual Cleverbridge payment details">
      <h2 className="font-semibold">Manual Cleverbridge checkout — USD 25.00</h2>
      <p>Enter these token details in <a className="text-blue-700 underline" href={MANUAL_VISA_CHECKOUT} target="_blank" rel="noreferrer">Cleverbridge checkout</a>.</p>
      <Field label="Network token number"><input className="input" readOnly autoComplete="off" value={payment.credential.networkToken} /></Field>
      <Row>
        <Field label="Token expiration"><input className="input" readOnly value={payment.credential.expiry} /></Field>
        <Field label="DAVV — enter as CVC"><input className="input" readOnly autoComplete="off" value={payment.credential.davv} /></Field>
      </Row>
      <p>ECI: {payment.credential.eci ?? "not returned"}. Credential issuance does not confirm payment approval.</p>
      <p>Use this credential for one checkout attempt. Report the observed result below. Start Over begins another test.</p>
    </section>}
  </>;
}

export function ManualVisaConfirmation() {
  const { state, completeStep, log } = useAppState();
  const [outcome, setOutcome] = useState<"" | "APPROVED" | "DECLINED" | "CANCELLED">("");
  const [observed, setObserved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [message, setMessage] = useState("");
  const attempted = useRef(false);

  async function confirm() {
    const payment = state.manualVisaPayment;
    if (attempted.current || !payment || !outcome || !observed || !state.cardId || !state.tokenId) return;
    attempted.current = true;
    setLocked(true);
    setBusy(true);
    try {
      const result = await submitEuropeOperation("confirmation", state.cardId, state.tokenId,
        manualVisaConfirmation(payment.purchase, outcome), payment.credential.intentId);
      if (result.intent_id !== payment.credential.intentId) throw new EuropeOutcomeUnknown("Unexpected instruction in the confirmation response. Reconcile before another request.");
      setMessage(`Visa recorded the ${outcome} report. This report does not charge or refund the card.`);
      log(`Visa v2 accepted the manually reported ${outcome} outcome.`);
      completeStep("confirm");
    } catch (error) {
      if (!(error instanceof EuropeOutcomeUnknown)) {
        attempted.current = false;
        setLocked(false);
      }
      setMessage((error as Error).message);
    } finally { setBusy(false); }
  }

  return <Step stepKey="confirm" title="Report the manual checkout result">
    <p>After the Cleverbridge attempt, select its actual outcome. Select CANCELLED if you did not use the credential.</p>
    <Field label="Observed checkout outcome">
      <select className="input" value={outcome} disabled={locked} onChange={(event) => { setOutcome(event.target.value as typeof outcome); setObserved(false); }}>
        <option value="">Select the observed result</option><option value="APPROVED">APPROVED</option>
        <option value="DECLINED">DECLINED</option><option value="CANCELLED">CANCELLED / unused</option>
      </select>
    </Field>
    <label className="flex gap-2"><input type="checkbox" checked={observed} disabled={locked}
      onChange={(event) => setObserved(event.target.checked)} />I checked the merchant result, or I did not use the credential.</label>
    <Button onClick={confirm} disabled={locked || busy || !outcome || !observed || !state.manualVisaPayment}>Report outcome to Visa</Button>
    {message && <p role="status">{message}</p>}
  </Step>;
}
