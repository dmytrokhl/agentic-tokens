import { EUROPE_AGENT } from "../europe-journey";
import { VisaCard } from "./VisaCard";
import type { VisaCardDisplay } from "../card-art";
import { matchesCertificationRequest, selectCertificationPurchase, type CertificationPurchase } from "../certification-purchase";
import { CertificationRecording } from "./CertificationRecording";
import { prepareRecordingPopup } from "../certification-recording";
import { CertificationInstructionLifecycle } from "./CertificationInstructionLifecycle";
import { CertificationServerSelector } from "./CertificationServerSelector";
import { VarsAgentRegistration } from "./VarsAgentRegistration";
import { parseRejectedJourney, type SavedAgentCard } from "../certification-recovery";
import { canReportMerchantOutcome, canReportSimulatedOutcome } from "../certification-lifecycle";
import { caseBDeviceContext, confirmedDeviceDetails, credentialDeviceAttributes, readBrowserDeviceModel } from "../certification-device-diagnostic";
import type { CertificationServer } from "../certification-servers";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { apiResponse, fetchAccessToken, fetchConfig, type AppConfig } from "../api";
import { enrollEuropeCard, prepareEuropeCard, prepareSandboxCard, type EuropeEnrollment } from "../europe-sandbox";
import { continueEuropeSession, createEuropePurchase, credentialSummary, EuropeCredentialRejected, europeDeviceContext, openSourceConsumer, purchaseMandates,
  purchaseTransaction, requireEuropeDeviceContext, requirePaymentEvidence, submitEuropeOperation,
  type EuropeDeviceContext, type PaymentEvidence, type Purchase } from "../europe-payment";
import type { PreparationSession } from "../preparation";
import { Button, Field } from "./ui";
import { UnderTheHood } from "./AgentActivity";
import { describeCall, finishEntry, interceptFetch, maranuiPath, redactTrace, type TraceEntry } from "../agent-trace";
import "./CertificationAgent.css";

type Fields = Record<string, unknown>;
interface CertificationConfig extends CertificationPurchase { purchases: CertificationPurchase[]; mode: "sandbox" | "live"; enabled: boolean; agent: string; reason?: string; servers?: CertificationServer[] }
interface Event { time: string; message: string }
type Outcome = "APPROVED" | "DECLINED" | "CANCELLED";

async function certificationApi<T = Fields>(method: string, path: string, body?: object): Promise<T> {
  const response = await apiResponse<T & { error?: string }>(method, `/certification/${path}`, body);
  if (!response.ok) throw new Error(typeof response.body?.error === "string"
    ? response.body.error : `Certification request failed (HTTP ${response.status}).`);
  return response.body;
}

export function CertificationAgent() {
  const [savedCard, setSavedCard] = useState<SavedAgentCard | null>(null);
  const [order, setOrder] = useState(0);
  function reset(forgetCard: boolean) {
    if (forgetCard) setSavedCard(null);
    setOrder((value) => value + 1);
  }
  return <CertificationAgentOrder key={order} savedCard={savedCard} onSaveCard={setSavedCard}
    onNewOrder={() => reset(false)} onStartOver={() => reset(true)} />;
}

function CertificationAgentOrder({ savedCard, onSaveCard, onNewOrder, onStartOver }: {
  savedCard: SavedAgentCard | null;
  onSaveCard: (card: SavedAgentCard) => void;
  onNewOrder: () => void;
  onStartOver: () => void;
}) {
  const [request, setRequest] = useState("");
  const [selectedAmount, setSelectedAmount] = useState("300.00");
  const [sentRequest, setSentRequest] = useState("");
  const [requestError, setRequestError] = useState("");
  const [recoveryInput, setRecoveryInput] = useState("");
  const [recoveryError, setRecoveryError] = useState("");
  const [config, setConfig] = useState<CertificationConfig | null>(null);
  const [runtime, setRuntime] = useState<AppConfig | null>(null);
  const selectedPurchase = config?.purchases.find((item) => item.amount === selectedAmount) ?? null;
  const productName = selectedPurchase?.productName ?? "Fortress Defense";
  const amount = selectedPurchase?.amount ?? selectedAmount;
  const amountLabel = String(Number(amount));
  const supportedRequest = selectedPurchase?.request ?? "";
  const [phase, setPhase] = useState("setup");
  const [cardDisplay, setCardDisplay] = useState<VisaCardDisplay | undefined>(savedCard ? savedCard.enrollment.cardDisplay ?? {} : undefined);
  const [busy, setBusy] = useState(false);
  const [recordingActive, setRecordingActive] = useState(false);
  const [recordingBlocked, setRecordingBlocked] = useState(false);
  const [agentSetupOpen, setAgentSetupOpen] = useState(false);
  const [threeDsPresentation, setThreeDsPresentation] = useState<"popup" | "iframe">("iframe");
  const [message, setMessage] = useState("Getting your agent ready…");
  const [firstName, setFirstName] = useState(savedCard?.firstName ?? "");
  const [lastName, setLastName] = useState(savedCard?.lastName ?? "");
  const [email, setEmail] = useState(savedCard?.email ?? "");
  const [country, setCountry] = useState(savedCard?.country ?? "DE");
  const [postalCode, setPostalCode] = useState(savedCard?.postalCode ?? "");
  const [events, setEvents] = useState<Event[]>([]);
  const [runner, setRunner] = useState<Fields | null>(null);
  const [receipt, setReceipt] = useState("");
  const [manualOutcome, setManualOutcome] = useState<Outcome>("APPROVED");
  const [sandboxOutcome, setSandboxOutcome] = useState<Outcome>("DECLINED");
  const [sandboxOutcomeAcknowledged, setSandboxOutcomeAcknowledged] = useState(false);
  const [productionDeclineTest, setProductionDeclineTest] = useState(false);
  const [deviceCase, setDeviceCase] = useState<"current" | "friday-us" | "real-ua">("current");
  const fridayAppInstance = deviceCase === "friday-us";
  const [deviceModel, setDeviceModel] = useState("");
  const [deviceManufacturer, setDeviceManufacturer] = useState("");
  const [deviceDetailsConfirmed, setDeviceDetailsConfirmed] = useState(false);
  const [deviceModelSource, setDeviceModelSource] = useState("not supplied");
  const [readingDevice, setReadingDevice] = useState(false);
  const [deviceReadMessage, setDeviceReadMessage] = useState("");
  const caseBReady = deviceCase !== "real-ua" || (deviceDetailsConfirmed && Boolean(deviceModel.trim())
    && Boolean(deviceManufacturer.trim()) && deviceModel.trim().length <= 255 && deviceManufacturer.trim().length <= 255);
  const [observedAmount, setObservedAmount] = useState("");
  const [observed, setObserved] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [reportedOutcome, setReportedOutcome] = useState<Outcome | null>(null);
  const [issued, setIssued] = useState(false);
  const [credentialInfo, setCredentialInfo] = useState<ReturnType<typeof credentialSummary> | null>(null);
  const [collectUrl, setCollectUrl] = useState("");
  const [cardCaptured, setCardCaptured] = useState(false);
  const [checkoutPrepared, setCheckoutPrepared] = useState(false);
  const [tokenEnrolled, setTokenEnrolled] = useState(false);
  const [bindingPrepared, setBindingPrepared] = useState(false);
  const [paymentAuthenticated, setPaymentAuthenticated] = useState(false);
  const [checkoutBlocked, setCheckoutBlocked] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const session = useRef<PreparationSession | null>(null);
  const enrollment = useRef<EuropeEnrollment | null>(null);
  const enrollmentAttempted = useRef(false);
  const preparationActive = useRef(false);
  const ceremonyActive = useRef(false);
  const verificationPurpose = useRef(true);
  const registrationAttempts = useRef(new WeakSet<PreparationSession>());
  const credentialAttempted = useRef(false);
  const paymentEvidence = useRef<PaymentEvidence | null>(null);
  const paymentDeviceContext = useRef<EuropeDeviceContext | null>(null);
  const purchase = useRef<Purchase | null>(null);
  const cardId = useRef("");
  const credential = useRef<Fields | null>(null);
  const intentId = useRef("");
  const confirmationStarted = useRef(false);
  const paymentStarted = useRef(false);
  const merchantPaymentRequested = useRef(false);
  const started = useRef(false);
  const consumerId = useRef<string | undefined>(undefined);
  const [trace, setTrace] = useState<TraceEntry[]>([]);
  const traceEntries = useRef<TraceEntry[]>([]);
  const traceStage = useRef(-1);
  const traceId = useRef(0);

  function updateTrace(change: (entries: TraceEntry[]) => TraceEntry[]) {
    traceEntries.current = change(traceEntries.current);
    if (mounted.current) setTrace(traceEntries.current);
  }
  function log(message: string) { if (mounted.current) setEvents((value) => [...value, { time: new Date().toISOString(), message }]); }

  // Record every Agentic API (Maranui) call the agent makes while this screen is open, so each
  // assistant message can show the requests and responses behind it.
  useEffect(() => interceptFetch(({ method, url, request }) => {
    const path = maranuiPath(method, url, window.location.origin);
    if (!path) return null;
    const id = ++traceId.current;
    updateTrace((entries) => [...entries, { id, stage: traceStage.current, title: describeCall(method, path, request),
      method, path, startedAt: Date.now(), outcome: "pending", request: redactTrace(request) }]);
    return (end) => updateTrace((entries) => finishEntry(entries, id, end, Date.now()));
  }), []);
  function fail(error: unknown) {
    const text = error instanceof Error ? error.message : "The operation stopped.";
    if (mounted.current) { setMessage(text); setBusy(false); }
    log(text);
  }

  useEffect(() => {
    mounted.current = true;
    Promise.all([certificationApi<CertificationConfig>("GET", "config"), fetchConfig()]).then(([value, app]) => {
      if (!mounted.current) return;
      setConfig(value); setRuntime(app);
      setSelectedAmount(value.amount); setRequest(value.request);
      if (value.mode === "sandbox") {
        setEmail((current) => current || "user@example.com");
        setFirstName((current) => current || "Test");
        setLastName((current) => current || "User");
        setPostalCode((current) => current || "10115");
      }
      setMessage(value.enabled && value.agent ? value.mode === "sandbox"
        ? `Ready to buy ${value.productName} for EUR ${Number(value.amount)} with a sandbox credential. Annual subscription; renews automatically.`
        : `Ready to buy ${value.productName} for EUR ${Number(value.amount)}. Annual subscription; renews automatically.` : value.reason || "Configure the certification agent before starting.");
    }).catch((error) => { if (mounted.current) setMessage(error instanceof Error ? error.message : "Configuration unavailable."); });
    return () => { mounted.current = false; session.current?.destroy(); };
  }, []);

  async function prepare(registrationOnly: boolean, forceNewBinding = false) {
    if (!runtime || !config || !container.current || !enrollment.current || !purchase.current) return;
    verificationPurpose.current = registrationOnly;
    traceStage.current = registrationOnly ? 2 : 3;
    paymentEvidence.current = null;
    paymentDeviceContext.current = null;
    setPaymentAuthenticated(false);
    setBusy(true);
    setPhase(`${registrationOnly ? "binding" : "payment"}:preparing`);
    setMessage(registrationOnly ? "I’m preparing your card verification with Visa." : `I’m preparing verification for your €${amountLabel} purchase.`);
    const current = purchase.current;
    const token = await fetchAccessToken();
    const { VgsAgenticAuth } = await import("../vgs-agentic-auth.js");
    if (!mounted.current || !container.current) return;
    session.current?.destroy();
    const prepareCard = config.mode === "sandbox" ? prepareSandboxCard : prepareEuropeCard;
    session.current = await prepareCard(enrollment.current, email.trim(), runtime, window.location.origin,
      container.current, token, (options) => new VgsAgenticAuth({ ...options, beforePopupNavigate: prepareRecordingPopup }), () => JSON.stringify([cardId.current, current.referenceId]),
      { amount: current.amount, currencyCode: current.currencyCode, merchantName: registrationOnly ? EUROPE_AGENT.name : current.merchantName,
        merchantUrl: registrationOnly ? EUROPE_AGENT.url : current.merchantUrl },
      forceNewBinding, registrationOnly, false, threeDsPresentation);
    if (!mounted.current) { session.current.destroy(); return; }
    const next = session.current.preparationState;
    log(`${registrationOnly ? "Device binding" : "Purchase"} preparation: ${next ?? "unsupported"}.`);
    if (registrationOnly && next === "authentication_ready") {
      setBindingPrepared(true);
      log("Visa returned an existing-passkey option. Preparing authentication for the purchase merchant.");
      await prepare(false);
      return;
    }
    if (!["web_challenge_pending", "registration_ready", "authentication_ready", "awaiting_payment"].includes(next ?? "")) {
      throw new Error(`Visa returned unsupported verification state: ${next ?? "unknown"}. No credential was requested.`);
    }
    setPhase(`${["authentication_ready", "awaiting_payment"].includes(next ?? "") ? "payment" : "binding"}:${next}`);
    setMessage(next === "web_challenge_pending"
      ? `Continue bank verification in the ${threeDsPresentation === "iframe" ? "panel below" : "popup window"}.`
      : "Continue the verification action requested by Visa.");
    setBusy(false);
  }

  async function start(paymentMethod?: "saved" | "new") {
    if (!config?.enabled || !selectedPurchase || !config.agent || !runtime || (started.current && phase !== "payment_method") || busy) return;
    if (window.location.protocol !== "https:") {
      fail(new Error("Open this demo over HTTPS. Visa blocks its verification frame on HTTP pages.")); return;
    }
    const sandbox = config.mode === "sandbox";
    const validRuntime = sandbox
      ? runtime.vaultEnv === "sandbox" && ["sandbox", "dev", "local"].includes(runtime.visaEnvironment ?? "")
      : config.mode === "live" && runtime.vaultEnv === "live" && runtime.visaEnvironment === "live";
    if (runtime.mockMode || !validRuntime) {
      fail(new Error(`This screen requires the configured ${sandbox ? "sandbox" : "live"} Visa API and VGS vault.`)); return;
    }
    try {
      if (deviceCase === "real-ua") confirmedDeviceDetails(deviceModel, deviceManufacturer, deviceDetailsConfirmed);
      setBusy(true); setPhase("setup_checking");
      setSentRequest((current) => current || request.trim()); setRequest("");
      setMessage("I’m checking the demo configuration for your new order.");
      await certificationApi("POST", "preflight", {});
      if (!mounted.current) return;
      const selected = selectCertificationPurchase(config.purchases, selectedAmount);
      if (selected.currency !== "EUR" || selected.merchantName !== "Cleverbridge") {
        throw new Error("The demo checkout configuration is invalid. Restart the local server.");
      }
      traceStage.current = 0;
      purchase.current ??= createEuropePurchase(selected.amount, selected.currency, selected.merchantName, selected.merchantUrl, "1", new Date(Date.now() + 3600000).toISOString());
      started.current = true; setBusy(false);
      if (savedCard && !paymentMethod) {
        setPhase("payment_method");
        setMessage("Use your saved card and existing agentic token, or add a new card for this order.");
        return;
      }
      if (savedCard && paymentMethod === "saved") {
        cardId.current = savedCard.cardId;
        enrollment.current = { ...savedCard.enrollment };
        setCardDisplay(savedCard.enrollment.cardDisplay ?? {});
        enrollmentAttempted.current = true;
        consumerId.current = savedCard.enrollment.consumerId;
        setCardCaptured(true); setTokenEnrolled(true);
        log("Reusing the saved card and existing Visa enrollment. Preparing fresh purchase verification.");
        try { await prepare(true); }
        catch (error) { setPhase("verification_failed"); fail(error); }
        return;
      }
      setCardDisplay(undefined);
      setPhase("collect");
      log(`3DS presentation: ${threeDsPresentation}.`);
      const id = `certification-${crypto.randomUUID()}`;
      const url = new URL("/collect.html", window.location.origin);
      url.search = new URLSearchParams({ sessionId: id, embedded: "1", ...(sandbox ? {} : { certification: "1" }) }).toString();
      setCollectUrl(url.href);
      setMessage("Let’s add a new card for this order.");
      log(sandbox ? `Started EUR ${amountLabel} ${productName} checkout with sandbox credentials. Waiting for VGS Collect.`
        : `Started EUR ${amountLabel} ${productName} checkout with live credentials. Waiting for VGS Collect.`);
      const deadline = Date.now() + 15 * 60_000;
      let captured: Fields | null = null;
      while (mounted.current && Date.now() < deadline) {
        const response = await apiResponse<Fields>("GET", `/sessions/${encodeURIComponent(id)}`);
        if (response.ok && typeof response.body.cardId === "string") { captured = response.body; break; }
        if (!response.ok && response.status !== 404) throw new Error("Card session lookup failed.");
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      if (!mounted.current) return;
      if (!captured) throw new Error("Card capture timed out. Reload this screen to start a new journey.");
      const brand = typeof captured.brand === "string" ? captured.brand.toUpperCase() : null;
      if (brand && brand !== "VISA") throw new Error("This journey requires a Visa card. No token was enrolled.");
      setCardDisplay(typeof captured.lastFour === "string" && /^\d{4}$/.test(captured.lastFour) ? { lastFour: captured.lastFour } : {});
      cardId.current = String(captured.cardId); setCollectUrl(""); setCardCaptured(true); setPhase("details");
      log("VGS Collect saved the card.");
      setMessage("The card is saved in my wallet. I’ll continue as soon as your details are ready.");
    } catch (error) {
      if (!started.current) {
        setPhase("setup_blocked");
      } else setPhase("card_failed");
      fail(error);
    }
  }

  async function beginEnrollment() {
    if (!cardId.current || enrollment.current || enrollmentAttempted.current || preparationActive.current) return;
    try {
      openSourceConsumer(email, email, country, "en");
      if (!postalCode.trim()) throw new Error("Add your billing postal code to continue.");
      if (config?.mode !== "sandbox" && (!firstName.trim() || !lastName.trim())) throw new Error("Add your first and last name to continue.");
    } catch (error) { setPhase("details"); fail(error); return; }
    let enrollmentReady = false;
    preparationActive.current = true;
    traceStage.current = 1;
    setBusy(true); setPhase("enrolling");
    setMessage("Your card is saved. I’m enrolling it with Visa.");
    try {
      log("Enrolling Visa v2 before payment approval and merchant checkout.");
      enrollmentAttempted.current = true;
      enrollment.current = await enrollEuropeCard(cardId.current, email.trim());
      setCardDisplay(enrollment.current.cardDisplay ?? {});
      if (enrollment.current.provisioningStatus && enrollment.current.provisioningStatus !== "ACTIVE") {
        throw new Error(`Visa token provisioning status is ${enrollment.current.provisioningStatus}. Verification stopped.`);
      }
      if (enrollment.current.cardholderVerification && enrollment.current.cardholderVerification !== "passkey") {
        throw new Error(`Visa returned ${enrollment.current.cardholderVerification} verification. This journey requires the passkey flow.`);
      }
      consumerId.current = enrollment.current.consumerId;
      enrollmentReady = true; setTokenEnrolled(true);
      onSaveCard({ cardId: cardId.current, enrollment: { ...enrollment.current },
        firstName, lastName, email, country, postalCode });
      log("Visa v2 enrollment returned. Preparing device binding.");
      await prepare(true);
    } catch (error) {
      if (enrollmentReady) { session.current?.destroy(); session.current = null; }
      setPhase(enrollmentReady ? "verification_failed" : "enrollment_stopped");
      fail(error);
    } finally { preparationActive.current = false; }
  }

  async function ceremony() {
    if (!session.current || busy || ceremonyActive.current || credentialAttempted.current) return;
    ceremonyActive.current = true;
    if (phase.endsWith(":registration_ready")) registrationAttempts.current.add(session.current);
    setBusy(true);
    try {
      const registration = phase.startsWith("binding:");
      const result = await continueEuropeSession(session.current);
      if (!mounted.current) return;
      if (result.evidence) {
        const actualContext = europeDeviceContext(session.current, enrollment.current?.deviceId);
        const deviceContext = deviceCase === "real-ua"
          ? caseBDeviceContext(actualContext, deviceModel, deviceManufacturer, deviceDetailsConfirmed) : actualContext;
        session.current.destroy(); session.current = null;
        setPaymentAuthenticated(true);
        paymentEvidence.current = result.evidence;
        paymentDeviceContext.current = deviceContext;
        log("Fresh PAYMENT authentication evidence received. Waiting for user confirmation before requesting the Visa instruction and credential.");
        setPhase("purchase_confirmation"); setBusy(false);
        setMessage(`Visa authentication is complete. Confirm ${productName} at €${amount} through Cleverbridge. This is an annual subscription that renews automatically. I’ll request the payment credential from Visa, open checkout, fill the form, and press Buy now once.`);
      } else if (registration && ["prepared", "awaiting_payment"].includes(result.phase)) {
        session.current.destroy(); session.current = null;
        setBindingPrepared(true);
        log("Visa reported registration browser completion. Preparing separate PAYMENT verification; passkey usability remains unverified.");
        await prepare(false);
      } else {
        setPhase(`${registration ? "binding" : "payment"}:${result.phase}`);
        setMessage(result.phase === "registration_ready" ? "Complete passkey registration." : `Authenticate the EUR ${amountLabel} purchase with your passkey.`);
        setBusy(false);
      }
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : null;
      if (code) log(`Verification error code: ${code}.`);
      session.current?.destroy(); session.current = null;
      setPhase(credentialAttempted.current ? "credential_outcome_unknown" : "verification_failed");
      fail(error);
    } finally { ceremonyActive.current = false; }
  }

  async function retryVerification(registrationOnly = verificationPurpose.current) {
    if (busy || credentialAttempted.current || !enrollment.current) return;
    try { await prepare(registrationOnly); }
    catch (error) {
      session.current?.destroy(); session.current = null;
      setPhase("verification_failed"); fail(error);
    }
  }

  async function registerNewPasskey() {
    if (busy || ceremonyActive.current || credentialAttempted.current || !enrollment.current
      || !(phase === "verification_failed" || phase.endsWith(":authentication_ready") || phase.endsWith(":awaiting_payment"))) return;
    setBindingPrepared(false);
    log("User requested registration of a new passkey for the saved card. Existing card and Visa enrollment retained.");
    try { await prepare(true, true); }
    catch (error) {
      session.current?.destroy(); session.current = null;
      setPhase("verification_failed"); fail(error);
    }
  }

  async function backToAuthentication() {
    if (phase !== "credential_rejected" || busy || ceremonyActive.current || !enrollment.current || !purchase.current
      || credential.current || intentId.current || merchantPaymentRequested.current || paymentStarted.current) return;
    const previous = purchase.current;
    purchase.current = createEuropePurchase(previous.amount, previous.currency, previous.merchantName, previous.merchantUrl,
      String(previous.quantity), new Date(Date.now() + 3600000).toISOString());
    credentialAttempted.current = false;
    paymentEvidence.current = null;
    paymentDeviceContext.current = null;
    setPaymentAuthenticated(false);
    setProductionDeclineTest(false);
    setSandboxOutcomeAcknowledged(false);
    setDeviceCase("current");
    setCheckoutBlocked(false);
    log("Returned to purchase authentication after Visa rejected the credential. Card, enrollment, and entered details retained. Normal checkout selected.");
    await retryVerification(false);
  }

  function credentialFailed(error: unknown) {
    setPhase(error instanceof EuropeCredentialRejected ? "credential_rejected" : "credential_outcome_unknown");
    fail(error);
  }

  function restoreRejectedJourney() {
    if (!config?.enabled || !selectedPurchase || !runtime || started.current || busy) return;
    try {
      const recovered = parseRejectedJourney(recoveryInput, config.mode, runtime.vaultId);
      const card = recovered.card;
      cardId.current = card.cardId;
      enrollment.current = { ...card.enrollment };
      enrollmentAttempted.current = true;
      consumerId.current = card.enrollment.consumerId;
      purchase.current = createEuropePurchase(amount, selectedPurchase.currency, selectedPurchase.merchantName, selectedPurchase.merchantUrl,
        "1", new Date(Date.now() + 3600000).toISOString());
      setFirstName(card.firstName); setLastName(card.lastName); setEmail(card.email);
      setCountry(card.country); setPostalCode(card.postalCode);
      setThreeDsPresentation(recovered.threeDsPresentation);
      onSaveCard(card);
      setCardDisplay(card.enrollment.cardDisplay ?? {});
      credentialAttempted.current = true;
      started.current = true;
      setCardCaptured(true); setTokenEnrolled(true); setBindingPrepared(true);
      setSentRequest(supportedRequest); setRequest("");
      setRecoveryInput(""); setRecoveryError("");
      setPhase("credential_rejected");
      setMessage("Your saved card, Visa enrollment, and entered details are restored. Return to authentication to continue with normal checkout.");
      log("Restored a rejected credential journey on the same server and vault. Fresh purchase authentication is required.");
    } catch (error) {
      setRecoveryError(error instanceof Error ? error.message : "The saved journey could not be restored.");
    }
  }

  const detailsValid = !!postalCode.trim() && (config?.mode === "sandbox" || (!!firstName.trim() && !!lastName.trim()))
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && /^[A-Z]{2}$/.test(country);
  const continueWithCard = useEffectEvent(() => { void beginEnrollment(); });
  useEffect(() => {
    if (cardCaptured && detailsValid && phase === "details" && !preparationActive.current && !enrollmentAttempted.current) {
      continueWithCard();
    }
  }, [cardCaptured, detailsValid, phase]);

  const initiateRegistration = useEffectEvent(() => {
    log("Initiating the Visa passkey registration ceremony.");
    void ceremony();
  });
  useEffect(() => {
    const current = session.current;
    if (!busy && phase.endsWith(":registration_ready") && current && !registrationAttempts.current.has(current)) {
      registrationAttempts.current.add(current);
      initiateRegistration();
    }
  }, [phase, busy]);

  async function confirmPurchase() {
    if (productionDeclineTest || deviceCase !== "current") return;
    if (phase !== "purchase_confirmation" || busy || !paymentEvidence.current || credentialAttempted.current) return;
    setBusy(true); setCheckoutBlocked(false);
    traceStage.current = 4;
    setMessage(`You confirmed the €${amountLabel} purchase. I’m checking that the checkout runner is ready before requesting the payment credential.`);
    try {
      const result = await certificationApi("POST", "browser/check", { amount });
      if (result.ready !== true) throw new Error(String(result.detail || "The checkout browser connection is not ready."));
    } catch (error) {
      setCheckoutBlocked(true);
      setPhase("purchase_confirmation"); fail(error);
      return;
    }
    if (!mounted.current) return;
    const evidence = paymentEvidence.current;
    paymentEvidence.current = null;
    log(`User confirmed one EUR ${amountLabel} checkout payment for ${productName} through Cleverbridge, an automatically renewing annual subscription. Checkout browser ready. Requesting the Visa instruction and credential.`);
    try { await issueCredential(evidence); }
    catch (error) { credentialFailed(error); }
  }

  async function requestCertificationCredential() {
    if (!config || (config.mode !== "sandbox" && !productionDeclineTest)
      || phase !== "purchase_confirmation" || busy || !paymentEvidence.current || credentialAttempted.current) return;
    const evidence = paymentEvidence.current;
    paymentEvidence.current = null;
    setBusy(true); traceStage.current = 4;
    try { await issueCredential(evidence, false); }
    catch (error) { credentialFailed(error); }
  }

  async function issueCredential(evidence: PaymentEvidence, checkout = true) {
    if (!config || !enrollment.current || !purchase.current || credential.current || credentialAttempted.current) return;
    const deviceContext = requireEuropeDeviceContext(paymentDeviceContext.current);
    const deviceAttributes = credentialDeviceAttributes(deviceContext, { fridayAppInstance,
      realDeviceCountry: deviceCase === "real-ua" ? "UA" : undefined, mode: config.mode,
      productionDeclineTest, checkout });
    credentialAttempted.current = true;
    setPhase("credential");
    const current = purchase.current;
    log(fridayAppInstance
      ? "DIAGNOSTIC Case A: first credential uses Friday's exact legacy appInstance with countryCode US and historical device placeholders. Fresh PAYMENT evidence is retained. Merchant checkout is disabled."
      : deviceCase === "real-ua" ? `DIAGNOSTIC Case B: actual browser and enrollment device context with countryCode UA and confirmed model/manufacturer included. Model source: ${deviceModelSource}; manufacturer: user confirmed. Fresh PAYMENT evidence is retained.`
        : "First credential uses current browser and enrollment device context.");
    const result = await submitEuropeOperation("credential", cardId.current, enrollment.current.tokenId, {
      agent: config.agent, consumer: openSourceConsumer(email, email, country, "en"),
      ...(consumerId.current ? { consumer_id: consumerId.current } : {}), purchase_type: "PURCHASE_HITL",
      assurance_data: requirePaymentEvidence(evidence), mandates: purchaseMandates(current), transaction: purchaseTransaction(current),
      ...deviceAttributes,
    });
    const summary = credentialSummary(result);
    if (!summary.usable || typeof summary.intentId !== "string") throw new Error("Visa did not return a usable credential and instruction. Inspect the provider result before another attempt.");
    credential.current = result; intentId.current = summary.intentId; setIssued(true); setCredentialInfo(summary);
    log("Credential received. Instruction created.");
    if (!checkout) {
      setPhase("certification_credential"); setBusy(false);
      setMessage(`${config.mode === "sandbox" ? "Sandbox" : "Production"} credential received without merchant checkout. Report a simulated ${config.mode === "live" ? "DECLINED " : ""}outcome to continue instruction lifecycle checks.`);
      return;
    }
    if (!firstName.trim() || !lastName.trim() || !postalCode.trim()) {
      setPhase("checkout_details"); setBusy(false);
      setMessage("The payment credential is ready. Add the billing details required by the merchant to continue checkout.");
      return;
    }
    await pay();
  }

  async function pay() {
    if (!config || !credential.current || !purchase.current || paymentStarted.current || confirmationStarted.current) return;
    if (!firstName.trim() || !lastName.trim() || !postalCode.trim()) {
      setPhase("checkout_details"); setBusy(false);
      setMessage("Add your first name, last name, and postal code to continue checkout.");
      return;
    }
    paymentStarted.current = true; setPhase("merchant_preparation");
    traceStage.current = 5;
    setBusy(true);
    setMessage(`You approved the payment. I’m opening a separate checkout window and preparing the €${amountLabel} payment.`);
    let merchantReady = false;
    try {
      const preparedRunner = await certificationApi("POST", "prepare", { amount });
      setRunner(preparedRunner);
      if (preparedRunner.phase !== "ready") {
        if (preparedRunner.phase === "blocked" && preparedRunner.paymentAttempted === false && preparedRunner.paymentSubmitted === false) {
          paymentStarted.current = false;
          setPhase("merchant_preparation_failed"); setBusy(false);
          setMessage(String(preparedRunner.detail || "The merchant checkout could not be prepared. No payment was submitted."));
          return;
        }
        throw new Error(String(preparedRunner.detail || "The merchant checkout could not be prepared. Check its status before another action."));
      }
      merchantReady = true; setCheckoutPrepared(true); setPhase("checkout");
      traceStage.current = 6;
      log("Merchant checkout verified after payment approval. Handing the credential to the checkout runner once.");
      merchantPaymentRequested.current = true;
      const result = await certificationApi("POST", "pay", { amount, credential: credential.current,
        donor: { firstName: firstName.trim(), lastName: lastName.trim(), email: email.trim(), country, postalCode: postalCode.trim() }, transactionReferenceId: purchase.current.referenceId });
      setRunner(result);
      setMessage(result.phase === "rejected" ? String(result.detail || "The merchant rejected the checkout form. No payment approval was verified.")
        : result.phase === "blocked" ? String(result.detail || "The merchant checkout is blocked. Inspect the browser runner before reporting any outcome.")
        : result.phase === "submitted" ? `I filled the merchant checkout in the separate checkout window and clicked the €${amountLabel} payment button. View checkout for the result.`
          : "The merchant checkout needs attention. View checkout to see its current state.");
      setPhase("merchant"); setBusy(false);
    } catch (error) { setPhase(merchantReady ? "merchant_outcome_unknown" : "merchant_preparation_failed"); fail(error); }
  }

  async function showCheckout() {
    try { setRunner(await certificationApi("POST", "show", {})); }
    catch (error) { setMessage(error instanceof Error ? error.message : "The checkout tab is unavailable."); }
  }

  async function confirm(outcome: Outcome, reference: string, source: string) {
    const unused = source === "Unused credential" && outcome === "CANCELLED" && !merchantPaymentRequested.current;
    const simulated = config && source === (config.mode === "sandbox" ? "Simulated sandbox" : "Simulated production")
      && canReportSimulatedOutcome(config.mode === "sandbox", productionDeclineTest, outcome)
      && phase === "certification_credential" && sandboxOutcomeAcknowledged && !merchantPaymentRequested.current;
    const merchantObserved = source === "User-observed"
      && canReportMerchantOutcome(phase, issued, confirmed, merchantPaymentRequested.current, runner)
      && observed && !!reference.trim()
      && (outcome !== "APPROVED" || observedAmount === purchase.current?.amount);
    if (!config || !purchase.current || !enrollment.current || !intentId.current || confirmationStarted.current
      || busy || !(unused || simulated || merchantObserved)) return;
    confirmationStarted.current = true; setBusy(true);
    traceStage.current = 7;
    try {
      const current = purchase.current;
      const completed = outcome === "APPROVED";
      await submitEuropeOperation("confirmation", cardId.current, enrollment.current.tokenId, { agent: config.agent,
        instruction_completed: completed, confirmation_data: [{ mandate_id: current.mandateId,
          mandate_status: completed ? "COMPLETED" : "ACTIVE", transaction_reference_id: current.referenceId,
          transaction_status: outcome, transaction_timestamp: String(Math.floor(Date.now() / 1000)),
          transaction_amount: purchaseTransaction(current).transaction_amount }] }, intentId.current);
      log(`${source} transaction outcome ${outcome}; receipt/reference: ${reference}; observed amount: ${observedAmount || "not applicable"} EUR. Visa accepted the confirmation report.`);
      setReportedOutcome(outcome); setConfirmed(true); setPhase("done");
      setMessage(merchantObserved ? "Visa accepted the merchant outcome report. Review the recording and evidence before certification submission."
        : "Visa accepted the certification outcome report. No merchant payment was submitted. Continue with the instruction lifecycle checks below.");
      setBusy(false);
    } catch (error) { setPhase("confirmation_outcome_unknown"); fail(error); }
  }

  useEffect(() => {
    if (!["merchant", "merchant_outcome_unknown"].includes(phase)) return;
    let cancelled = false;
    const timer = setInterval(() => {
      certificationApi("GET", "status").then((value) => {
        if (cancelled) return;
        setRunner(value);
        if (phase === "merchant_outcome_unknown" && ["submitting", "submitted", "unknown", "blocked", "rejected"].includes(String(value.phase))) {
          setPhase("merchant");
          setMessage(value.phase === "submitted" || value.phase === "unknown"
            ? "Inspect the merchant’s receipt or failure, then report the observed outcome to Visa. Do not submit another purchase."
            : `The browser runner is processing the EUR ${amountLabel} purchase. Check its tab for the current checkout status.`);
        }
        if (value.phase === "rejected") setMessage(String(value.detail || "The merchant rejected the checkout form. No payment approval was verified."));
        if (value.phase === "blocked") setMessage(String(value.detail || "The merchant checkout is blocked. Inspect the browser runner before reporting any outcome."));
      }).catch((error) => { if (!cancelled) setMessage((error as Error).message); });
    }, 2000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [phase, amountLabel]);

  function exportEvents() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ kind: "demo-events-and-redacted-calls", events,
      calls: traceEntries.current }, null, 2)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = "visa-certification-demo-events.json"; link.click(); URL.revokeObjectURL(url);
  }

  const ceremonyPhase = phase.includes(":");
  const needsCard = ["collect", "details", "card_failed"].includes(phase);
  const donorLocked = !needsCard || enrollmentAttempted.current || preparationActive.current;
  const isSandbox = config?.mode === "sandbox";
  const blocked = phase === "setup_blocked" || phase === "credential_rejected" || phase.endsWith("failed") || phase.endsWith("stopped") || phase.endsWith("unknown")
    || (phase === "merchant" && ["blocked", "unknown", "rejected"].includes(String(runner?.phase)));
  const bankChallenge = phase.endsWith(":web_challenge_pending");
  const registrationReady = phase.endsWith(":registration_ready");
  const merchantOutcomeReady = phase === "merchant" && ["submitted", "unknown"].includes(String(runner?.phase))
    && (runner?.paymentSubmitted === true || runner?.paymentAttempted === true);
  const verificationActionPending = ceremonyPhase && !phase.endsWith(":preparing");
  const waitingForUser = verificationActionPending || (!busy && (phase === "payment_method" || needsCard || merchantOutcomeReady || ["checkout_details", "purchase_confirmation", "certification_credential"].includes(phase)));
  const stageLabels = [phase === "payment_method" ? "Choose a payment card" : cardCaptured && phase === "details" ? "Complete your details" : "Add a card to the wallet", "Connect your card to Visa",
    phase.startsWith("binding:") && bankChallenge ? "Verify with your bank"
      : phase.startsWith("binding:") && registrationReady ? "Register your passkey" : "Prepare Visa verification",
    phase.startsWith("payment:") && bankChallenge ? "Verify the purchase with your bank" : `Authenticate €${amountLabel} with Visa`,
    phase === "purchase_confirmation" ? `Confirm €${amountLabel} and request the credential` : "Receive a payment credential",
    confirmed && !merchantPaymentRequested.current ? "Merchant checkout skipped" : "Open merchant checkout",
    confirmed && !merchantPaymentRequested.current ? "No merchant payment submitted" : reportedOutcome === "APPROVED" ? "Purchase approved"
      : reportedOutcome === "DECLINED" ? "Purchase declined" : reportedOutcome === "CANCELLED" ? "Purchase cancelled" : `Make the €${amountLabel} purchase`,
    phase === "certification_credential" || (confirmed && !merchantPaymentRequested.current) ? "Report the certification outcome" : "Report the merchant outcome"];
  const completedStages = [cardCaptured && detailsValid, tokenEnrolled, bindingPrepared,
    paymentAuthenticated, issued, checkoutPrepared, confirmed && reportedOutcome === "APPROVED" && merchantPaymentRequested.current, confirmed];
  let activeStage = 0;
  if (phase === "enrolling" || phase === "enrollment_stopped") activeStage = 1;
  else if (phase.startsWith("binding:") || (phase === "verification_failed" && verificationPurpose.current)) activeStage = 2;
  else if (phase.startsWith("payment:") || phase === "verification_failed") activeStage = 3;
  else if (["purchase_confirmation", "credential", "credential_rejected", "credential_outcome_unknown"].includes(phase)) activeStage = 4;
  else if (["merchant_preparation", "merchant_preparation_failed", "checkout_details"].includes(phase)) activeStage = 5;
  else if (phase === "merchant" && confirmationStarted.current) activeStage = 7;
  else if (["checkout_details", "checkout", "merchant", "merchant_outcome_unknown"].includes(phase)) activeStage = 6;
  else if (["done", "confirmation_outcome_unknown", "certification_credential"].includes(phase)) activeStage = 7;
  const journeyComplete = phase === "done";
  const journeyStages = stageLabels.map((label, index) => {
    const skippedCheckout = confirmed && !merchantPaymentRequested.current && (index === 5 || index === 6);
    const resolvedPurchase = skippedCheckout || (index === 6 && confirmed && reportedOutcome !== "APPROVED");
    const status = completedStages[index] ? "done" : resolvedPurchase ? "resolved"
      : activeStage === index ? blocked ? "blocked" : waitingForUser ? "waiting" : "active" : "pending";
    const detail = status === "done" ? "Completed" : skippedCheckout ? "Skipped for certification" : status === "resolved" ? "No purchase paid"
      : status === "blocked" ? "Needs attention" : status === "waiting" ? "Your action needed"
      : status === "active" ? "Agent is working" : "Up next";
    return { label, index, status, detail };
  });
  const resolvedCount = journeyStages.filter(({ status }) => status === "done" || status === "resolved").length;
  const progressPercent = Math.round((resolvedCount / journeyStages.length) * 100);
  const callsFor = (stage: number) => trace.filter((entry) => entry.stage === stage);
  const runningCall = [...trace].reverse().find((entry) => entry.outcome === "pending");
  // What the assistant says about each step once it is behind us; the current step speaks through `message`.
  const stageRecaps = ["", "Your card is connected to Visa. Visa issued an agentic token for it, so I never handle the card number.",
    "Your card is verified with Visa, and your passkey is set up on this device.",
    `You approved the €${amountLabel} purchase with your passkey.`,
    `Visa issued a one-time payment credential for this €${amountLabel} purchase.`,
    merchantPaymentRequested.current ? "I opened the Cleverbridge checkout in a separate window." : "Merchant checkout was skipped for this certification sequence.",
    !merchantPaymentRequested.current ? "No merchant payment was submitted. The credential outcome was reported for certification."
      : reportedOutcome === "APPROVED" ? `Your €${amountLabel} purchase went through.`
      : reportedOutcome === "DECLINED" ? "The merchant declined the purchase, so no money was taken."
        : reportedOutcome === "CANCELLED" ? "The purchase was cancelled, so no money was taken." : `I filled in the checkout and submitted the €${amountLabel} purchase.`];
  const pastStages = journeyStages.filter(({ index, status }) => index > 0 && index < activeStage
    && (status === "done" || status === "resolved" || callsFor(index).length > 0));
  function sendRequest() {
    if (!selectedPurchase || !matchesCertificationRequest(request, selectedPurchase)) {
      setRequestError(`This test assistant supports one request: “${supportedRequest}” Use that request to continue.`);
      return;
    }
    setRequestError("");
    void start();
  }

  return <div className="certification-agent">
    <aside className="certification-sidebar" aria-label="Assistant and progress">
      <a className="certification-brand" href="?" aria-label="Agentic Tokens sample home"><span className="certification-brand-icon">VGS</span> agentic tokens</a>
      <div className="certification-agent-profile"><span className="certification-avatar" aria-hidden="true"><img src="/images/donation-agent.png" alt="" /></span>
        <div><strong>Your assistant</strong><span>Here to help, step by step</span></div></div>
      <div className="certification-mode"><span className="certification-status-dot" />{config ? isSandbox ? "Sandbox checkout" : "Live test" : "Connecting"}</div>
      {config && <CertificationServerSelector servers={config.servers || []} mode={config.mode} locked={busy || started.current || recordingActive} />}
      <div className="certification-verification-settings">
        <Field label="3DS presentation"><select className="input" aria-label="3DS presentation" aria-describedby="certification-3ds-help"
          value={threeDsPresentation} disabled={busy || started.current}
          onChange={(event) => setThreeDsPresentation(event.target.value as "popup" | "iframe")}>
          <option value="iframe">Iframe (default)</option>
          <option value="popup">Popup</option>
        </select></Field>
        <p id="certification-3ds-help">{started.current ? "Selected for this journey. " : "Choose before starting. "}
          {threeDsPresentation === "iframe" ? "Bank verification appears inside the demo." : "Allow popups for bank verification."}</p>
      </div>
      <CertificationRecording busy={busy} onActiveChange={setRecordingActive} onBlockingChange={setRecordingBlocked} />
      <div className="certification-progress-card">
        <div className="certification-progress-label">{started.current ? "Your progress" : "Your purchase plan"}<span>{started.current ? `${progressPercent}%` : `${journeyStages.length} steps`}</span></div>
        <div className="certification-progress-bar" role="progressbar" aria-label="Journey progress" aria-valuemin={0} aria-valuemax={journeyStages.length} aria-valuenow={resolvedCount}>
          <span style={{ width: `${started.current ? Math.max(progressPercent, 4) : 0}%` }} />
        </div>
        <p className="certification-progress-summary">{!started.current
          ? phase === "setup_blocked" ? "Checkout setup needs attention. Your request is saved." : busy ? "Checking the demo configuration…" : `${productName}, €${amountLabel} per year. I’ll guide you through checkout.`
          : journeyComplete ? merchantPaymentRequested.current ? "Merchant outcome reported" : "Certification outcome reported"
            : blocked ? "Paused for your attention" : waitingForUser ? "Ready for your next action" : "Your agent is on it"}</p>
      </div>
      <ol className={`certification-progress${started.current ? "" : " certification-progress-preview"}`}>{journeyStages.map(({ label, index, status, detail }) => {
        const shown = started.current ? status : "pending";
        const calls = callsFor(index).length;
        const live = shown === "active" && runningCall?.stage === index ? `${runningCall.title}…` : null;
        return <li key={index} className={`certification-progress-${shown}`} aria-current={["active", "waiting", "blocked"].includes(shown) ? "step" : undefined}>
          <span className="certification-step-icon" aria-hidden="true">{shown === "done"
            ? <svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7" /></svg>
            : shown === "blocked" ? "!" : shown === "resolved" ? "–" : shown === "active" || shown === "waiting" ? null : index + 1}</span>
          <span className="certification-step-text">{label}
            <small>{started.current ? live ?? detail : "Up next"}{calls && (shown === "done" || shown === "resolved" || !live) ? <em>{calls} {calls === 1 ? "call" : "calls"}</em> : null}</small>
          </span>
        </li>;
      })}</ol>
      <div className="certification-sidebar-note"><span aria-hidden="true">◇</span><div>Your card stays with VGS.<br />The agent receives a saved card ID.</div></div>
      <a className="certification-back" href="?">← Back to sample</a>
      {config?.mode === "live" && <div className="certification-verification-settings">
        <Field label="Device-context test"><select className="input" aria-label="Device-context test" value={deviceCase}
          disabled={busy || started.current} onChange={(event) => {
            const value = event.target.value as typeof deviceCase;
            setDeviceCase(value); setProductionDeclineTest(value !== "current"); setSandboxOutcomeAcknowledged(false);
          }}>
          <option value="current">Previous real device (country/details omitted)</option>
          <option value="friday-us">Case A · Friday exact (US)</option>
          <option value="real-ua">Case B · Real device + country UA</option>
        </select></Field>
        <p>{fridayAppInstance ? "Case A: Friday's exact historical device values with app country US; no merchant payment."
          : deviceCase === "real-ua" ? "Case B: same physical device, with real browser/IP/device ID, explicit UA, and confirmed model/manufacturer; no merchant payment."
            : "Normal requests use actual browser and device context. Select a diagnostic before starting."}</p>
        {deviceCase === "real-ua" && <fieldset disabled={busy || started.current || readingDevice}>
          <legend>Real device details for Case B</legend>
          <p>Browsers may return a model, but do not expose a reliable manufacturer field. On desktop, check your computer’s About or System information.</p>
          <Button variant="secondary" disabled={busy || started.current || readingDevice} onClick={() => {
            setReadingDevice(true); setDeviceReadMessage("");
            void readBrowserDeviceModel().then((model) => {
              if (!mounted.current || started.current) return;
              if (model) { setDeviceModel(model); setDeviceModelSource("browser Client Hints, user confirmed"); setDeviceDetailsConfirmed(false); }
              setDeviceReadMessage(model ? "Browser model loaded. Verify it and enter the actual manufacturer."
                : "The browser did not return a model. Enter your actual model and manufacturer from device information.");
            }).finally(() => { if (mounted.current) setReadingDevice(false); });
          }}>{readingDevice ? "Reading browser model…" : "Read browser model"}</Button>
          <Field label="Actual device model"><input className="input" aria-label="Actual device model" value={deviceModel} maxLength={255}
            onChange={(event) => { setDeviceModel(event.target.value); setDeviceModelSource("user entered and confirmed"); setDeviceDetailsConfirmed(false); }} /></Field>
          <Field label="Actual device manufacturer"><input className="input" aria-label="Actual device manufacturer" value={deviceManufacturer} maxLength={255}
            onChange={(event) => { setDeviceManufacturer(event.target.value); setDeviceDetailsConfirmed(false); }} /></Field>
          <label><input type="checkbox" checked={deviceDetailsConfirmed} onChange={(event) => setDeviceDetailsConfirmed(event.target.checked)} />
            I confirm these are my actual device model and manufacturer.</label>
          {deviceReadMessage && <p role="status">{deviceReadMessage}</p>}
          {!caseBReady && <p>Supply and confirm both fields before pressing Send. Case B will not omit either field.</p>}
        </fieldset>}
        {fridayAppInstance && <details><summary>Preview diagnostic appInstance</summary>
          <pre style={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap", fontSize: 11 }}>{JSON.stringify({ countryCode: "US",
            clientDeviceId: "000b2767814e4416999f4ee2b099491d2087", ipAddress: "192.168.1.1", applicationName: "My Magic App",
            userAgent: "Mozilla/5.0", deviceData: { model: "iPhone 16 Pro Max", type: "Mobile", brand: "Apple", manufacturer: "Apple" } }, null, 2)}</pre>
        </details>}
        <p>UA is an explicit test value. Browsers do not directly report a reliable access country. This is separate from Billing country.</p>
      </div>}
      {config && <nav className="certification-agent-setup" aria-label="Agent setup">
        <span>Agent setup</span>
        <button type="button" aria-expanded={agentSetupOpen} aria-controls="vars-agent-setup"
          onClick={() => setAgentSetupOpen(!agentSetupOpen)}>Register agent (VARS)</button>
        <small>One-time agent onboarding · Step 12</small>
      </nav>}
    </aside>
    <main className="certification-workspace" inert={recordingBlocked}>
      <header className="certification-topbar"><span>YOUR ASSISTANT</span>
        <div className="certification-chat-actions">
          <Button variant="secondary" onClick={onNewOrder} disabled={busy || recordingActive || (!journeyComplete && (!tokenEnrolled || credentialAttempted.current))}>New order</Button>
          <Button variant="secondary" onClick={onStartOver} disabled={busy || recordingActive}>Start over</Button>
        </div><span className="certification-mode-pill">{isSandbox ? "Sandbox" : config ? "Live test" : "Loading"}</span></header>
      <div className="certification-content">
        {!started.current && config?.enabled && <details>
          <summary>Restore saved journey</summary>
          <p>Restore the card and entered details from a rejected credential attempt on this server. Authentication must be completed again.</p>
          <Field label="Saved journey JSON"><textarea className="input" aria-label="Saved journey JSON" value={recoveryInput}
            onChange={(event) => setRecoveryInput(event.target.value)} /></Field>
          {recoveryError && <p role="alert">{recoveryError}</p>}
          <Button onClick={restoreRejectedJourney} disabled={busy || !recoveryInput.trim()}>Restore card and details</Button>
        </details>}
        {config && <VarsAgentRegistration mode={config.mode} agent={config.agent} locked={busy || started.current}
          open={agentSetupOpen} onClose={() => setAgentSetupOpen(false)} />}
        {!sentRequest && <div className="certification-verification-settings">
          <Field label="Purchase amount"><select className="input" aria-label="Purchase amount"
            value={selectedAmount} disabled={busy || started.current || !config?.enabled}
            onChange={(event) => {
              if (!config || started.current) return;
              const selected = selectCertificationPurchase(config.purchases, event.target.value);
              setSelectedAmount(selected.amount); setRequest(selected.request); setRequestError("");
              setMessage(`Ready to buy ${selected.productName} for €${Number(selected.amount)}. Annual subscription; renews automatically.`);
            }}>
            {(config?.purchases || []).map((purchase) => <option key={purchase.amount} value={purchase.amount}>
              €{Number(purchase.amount)} EUR · {purchase.productName}
            </option>)}
          </select></Field>
        </div>}
        <div className="certification-chat-heading"><h1>{sentRequest ? "Let’s work on that." : "What can I help you with?"}</h1></div>
        <div className="certification-chat" role="log" aria-label="Conversation">
          <div className="certification-chat-turn certification-chat-assistant">
            <span className="certification-small-avatar" aria-hidden="true"><img src="/images/donation-agent.png" alt="" /></span>
            <div className="certification-chat-bubble"><strong>Your assistant</strong><p>Hi! Send the request below and I’ll guide you through it.</p></div>
          </div>
          {sentRequest && <>
            <div className="certification-chat-turn certification-chat-user"><div className="certification-chat-bubble"><strong>You</strong><p>{sentRequest}</p></div></div>
            <div className="certification-request-context"><a href={"https://tapkit-demo.cleverbridge.com/mycontent/1736/fortress_defense.html"} target="_blank" rel="noreferrer">{productName} · Cleverbridge</a><span>€{amount} EUR · Annual subscription · Renews automatically</span></div>
          </>}
          {started.current && <>
            <div className="certification-chat-turn certification-chat-assistant">
              <span className="certification-small-avatar" aria-hidden="true"><img src="/images/donation-agent.png" alt="" /></span>
              <div className="certification-chat-bubble"><strong>Your assistant</strong>
                <span className="certification-step-tag">Step 1 · Choose a payment card</span>
                <p>{phase === "payment_method" ? "Your saved card and agentic token are ready to use. Choose how to pay for this order." : needsCard ? "Add a card below. VGS Collect keeps the card number, and I only get a card ID."
                  : "Your card is saved in your wallet. VGS Collect keeps the card number; I only see a card ID."}</p>
                {cardDisplay && <VisaCard card={cardDisplay} />}
                {phase === "payment_method" && <div className="certification-chat-actions" aria-label="Payment method">
                  <Button onClick={() => { void start("saved"); }} disabled={busy}>Use saved card</Button>
                  <Button variant="secondary" onClick={() => { void start("new"); }} disabled={busy}>Add a new card</Button>
                </div>}
                {needsCard && <section className="certification-card-step" aria-label="Add a card to the wallet">
                  <div className="certification-section-heading"><h2>Your details</h2><span>For verification</span></div>
                  <div className="certification-donor-grid">
                    {!isSandbox && <><Field label="First name"><input aria-label="First name" autoComplete="given-name" className="input" value={firstName} disabled={donorLocked} onChange={(e) => setFirstName(e.target.value)} /></Field>
                    <Field label="Last name"><input aria-label="Last name" autoComplete="family-name" className="input" value={lastName} disabled={donorLocked} onChange={(e) => setLastName(e.target.value)} /></Field></>}
                    <Field label="Email"><input aria-label="Email" autoComplete="email" className="input" type="email" value={email} disabled={donorLocked} onChange={(e) => setEmail(e.target.value)} /></Field>
                    <Field label="Postal code"><input aria-label="Postal code" autoComplete="postal-code" className="input" maxLength={20} value={postalCode} disabled={donorLocked} onChange={(event) => setPostalCode(event.target.value)} /></Field>
                    <Field label="Billing country (two letters)"><input aria-label="Consumer country" autoComplete="country" className="input" maxLength={2} value={country} disabled={donorLocked} onChange={(e) => setCountry(e.target.value.toUpperCase())} /></Field>
                  </div>
                  {collectUrl && <div className="certification-collect-wrap"><div className="certification-section-heading"><h2>Payment card</h2><span>Secured by VGS Collect</span></div><iframe title="Secure Visa card entry with VGS Collect" src={collectUrl} className="certification-collect-frame" /></div>}
                  {cardCaptured && <div className="certification-card-saved"><span aria-hidden="true">✓</span> Your card is saved securely.</div>}
                  {cardCaptured && !detailsValid && <Button onClick={beginEnrollment} disabled={busy}>Continue</Button>}
                </section>}
              </div>
            </div>
            {pastStages.map(({ index, label }) => <div key={index} className="certification-chat-turn certification-chat-assistant">
              <span className="certification-small-avatar" aria-hidden="true"><img src="/images/donation-agent.png" alt="" /></span>
              <div className="certification-chat-bubble"><strong>Your assistant</strong>
                <span className="certification-step-tag">Step {index + 1} · {label}</span>
                <p>{stageRecaps[index]}</p>
                <UnderTheHood entries={callsFor(index)} current={false} />
              </div>
            </div>)}
          </>}
          <div className={`certification-chat-turn certification-chat-assistant${blocked ? " certification-message-blocked" : ""}`} hidden={!sentRequest || phase === "collect"}>
            <span className="certification-small-avatar" aria-hidden="true"><img src="/images/donation-agent.png" alt="" /></span>
            <div className="certification-chat-bubble"><strong>Your assistant</strong>
              {started.current && activeStage > 0 && <span className="certification-step-tag">Step {activeStage + 1} · {stageLabels[activeStage]}</span>}
              {(phase === "purchase_confirmation" || phase === "done" || confirmed) && cardDisplay && <VisaCard card={cardDisplay} />}
              <p role="status">{message}</p>{busy && <span className="certification-working">{verificationActionPending ? "Waiting for your verification…" : "Working on this step…"}</span>}
              {started.current && <UnderTheHood key={activeStage} entries={callsFor(activeStage)} current />}
              {phase === "setup_blocked" && <p className="certification-boundary">Your request is saved. No card capture or Visa verification has started. Resolve the setup issue, then check again here.</p>}
              {phase === "credential_rejected" && <p className="certification-boundary">Your card and entered details are retained. Return to authentication to try normal checkout. Fresh authentication does not guarantee Visa will accept the next credential request.</p>}
              {phase === "purchase_confirmation" && checkoutBlocked && <p className="certification-boundary">Resolve the checkout error above, then confirm again here. The runner will open a separate checkout window. Your card and Visa authentication are retained; no payment credential was requested.</p>}
              {phase === "merchant" && runner?.phase === "rejected" && <p className="certification-boundary">The merchant form validation failed. This does not establish an issuer decline or an approval. No automatic payment retry will run.</p>}
              <div className="certification-chat-actions">
                {phase === "setup_blocked" && <Button onClick={start} disabled={busy}>Check setup again</Button>}
                {phase === "credential_rejected" && <Button onClick={backToAuthentication} disabled={busy}>Back to authentication</Button>}
                {phase === "merchant_preparation_failed" && !paymentStarted.current && runner?.paymentAttempted === false && runner?.paymentSubmitted === false && <Button onClick={pay} disabled={busy}>Retry checkout</Button>}
                {phase === "purchase_confirmation" && <Button onClick={confirmPurchase} disabled={busy || productionDeclineTest || deviceCase !== "current"}>Confirm €{amountLabel} and pay</Button>}
                {phase === "purchase_confirmation" && <section className={`certification-credential-alternative${isSandbox ? "" : " certification-outcome"}`} aria-label="Simulated certification test">
                  {!isSandbox && <label className="certification-observed"><input type="checkbox" disabled={busy} checked={productionDeclineTest}
                    onChange={(event) => { setProductionDeclineTest(event.target.checked); setSandboxOutcome("DECLINED"); setSandboxOutcomeAcknowledged(false); }} />
                    I am running a simulated DECLINED API test against production Visa. No merchant payment will be submitted.
                  </label>}
                  {!isSandbox && productionDeclineTest && <div>
                    <p>{deviceCase !== "current" ? `Selected diagnostic: ${fridayAppInstance ? "Case A · Friday exact (US)" : "Case B · Real device + country UA"}.`
                      : "Current browser/device context selected. Choose a diagnostic in the left menu before a fresh journey."}</p>
                    {fridayAppInstance && <p>This deliberately uses historical device placeholders, including an explicit app country and an unencoded user agent.
                      The current card, consumer country, purchase, and fresh authentication stay unchanged.
                      Subsequent credentials and cancellation still use actual device context. This is diagnostic evidence.</p>}
                  </div>}
                  <Button variant="secondary" onClick={requestCertificationCredential} disabled={busy || (!isSandbox && !productionDeclineTest)}>
                    {isSandbox ? "Get sandbox credential without checkout" : "Get production credential without checkout"}
                  </Button>
                </section>}
                {phase === "verification_failed" && verificationPurpose.current && !credentialAttempted.current && <Button onClick={() => { void retryVerification(); }} disabled={busy}>Prepare verification again</Button>}
                {!credentialAttempted.current && !verificationPurpose.current
                  && (phase === "verification_failed" || (phase.startsWith("payment:") && !phase.endsWith(":preparing")))
                  && <Button variant="secondary" onClick={() => { void retryVerification(false); }} disabled={busy}>Retry authentication</Button>}
                {!busy && !credentialAttempted.current && enrollment.current && (phase === "verification_failed" || phase.endsWith(":authentication_ready") || phase.endsWith(":awaiting_payment")) && <Button onClick={registerNewPasskey}>Register a new passkey</Button>}
                {["merchant", "merchant_outcome_unknown"].includes(phase) && <Button onClick={showCheckout}>View checkout</Button>}
                {ceremonyPhase && <Button onClick={ceremony} disabled={busy}>
                  {phase.endsWith("web_challenge_pending") ? "Continue bank verification" : phase.endsWith("registration_ready") ? "Register passkey" : `Authenticate €${amountLabel} payment`}
                </Button>}
              </div>
              <section className="certification-visa-panel" aria-label="Visa verification" hidden={!started.current || (!ceremonyPhase && !busy)}><div ref={container} /></section>
              {phase === "checkout_details" && <section className="certification-card-step" aria-label="Merchant checkout details">
                <div className="certification-section-heading"><h2>Billing details</h2><span>Required by the merchant</span></div>
                {credentialInfo && <p>Credential ending {credentialInfo.tokenLast4} is ready for checkout.</p>}
                <div className="certification-donor-grid">
                  <Field label="First name"><input aria-label="Checkout first name" autoComplete="given-name" className="input" value={firstName} disabled={busy} onChange={(e) => setFirstName(e.target.value)} /></Field>
                  <Field label="Last name"><input aria-label="Checkout last name" autoComplete="family-name" className="input" value={lastName} disabled={busy} onChange={(e) => setLastName(e.target.value)} /></Field>
                  <Field label="Postal code"><input aria-label="Checkout postal code" autoComplete="postal-code" className="input" maxLength={20} value={postalCode} disabled={busy} onChange={(event) => setPostalCode(event.target.value)} /></Field>
                </div>
                <Button onClick={pay} disabled={busy || !firstName.trim() || !lastName.trim() || !postalCode.trim()}>Continue checkout</Button>
              </section>}
              {canReportMerchantOutcome(phase, issued, confirmed, merchantPaymentRequested.current, runner) && <details className="certification-outcome">
                <summary>Record the merchant result</summary><p>If you completed checkout manually, enter its observed result and order reference here. This reports the result to Visa; it does not make another payment.</p>
                <Field label="Observed outcome"><select aria-label="Observed outcome" className="input" value={manualOutcome} onChange={(e) => setManualOutcome(e.target.value as Outcome)}><option>APPROVED</option><option>DECLINED</option><option>CANCELLED</option></select></Field>
                <Field label="Merchant receipt or outcome reference"><input aria-label="Merchant receipt or outcome reference" className="input" value={receipt} onChange={(e) => setReceipt(e.target.value)} /></Field>
                {manualOutcome === "APPROVED" && <Field label="Observed receipt amount (EUR)"><input aria-label="Observed receipt amount (EUR)" className="input" inputMode="decimal" value={observedAmount} onChange={(e) => setObservedAmount(e.target.value)} /></Field>}
                <label className="certification-observed"><input type="checkbox" checked={observed} onChange={(e) => setObserved(e.target.checked)} /> I observed this merchant outcome.</label>
                <Button disabled={busy || !observed || !receipt.trim() || (manualOutcome === "APPROVED" && observedAmount !== purchase.current?.amount)} onClick={() => void confirm(manualOutcome, receipt.trim(), "User-observed")}>Report observed outcome to Visa</Button>
              </details>}
              {phase === "certification_credential" && issued && !confirmed && <section className="certification-outcome" aria-label={isSandbox ? "Sandbox certification outcome" : "Production simulated decline"}>
                <p>No merchant payment was submitted. This reports a simulated {isSandbox ? "sandbox outcome" : "DECLINED outcome to production Visa"}; it does not test an issuer decline. DECLINED leaves the instruction active for the next credential.</p>
                {isSandbox ? <Field label="Initial sandbox outcome"><select aria-label="Initial sandbox outcome" className="input" value={sandboxOutcome} disabled={busy}
                  onChange={(event) => { setSandboxOutcome(event.target.value as Outcome); setSandboxOutcomeAcknowledged(false); }}>
                  <option>DECLINED</option><option>CANCELLED</option><option>APPROVED</option>
                </select></Field> : <p>Initial production test outcome: <strong>DECLINED (simulated)</strong>.</p>}
                <label className="certification-observed"><input type="checkbox" checked={sandboxOutcomeAcknowledged} disabled={busy}
                  onChange={(event) => setSandboxOutcomeAcknowledged(event.target.checked)} /> {isSandbox ? "I am reporting a simulated sandbox outcome for the first credential." : "I am sending a simulated DECLINED report to production Visa, without a merchant payment."}</label>
                <Button disabled={busy || !sandboxOutcomeAcknowledged} onClick={() => void confirm(isSandbox ? sandboxOutcome : "DECLINED", purchase.current!.referenceId, isSandbox ? "Simulated sandbox" : "Simulated production")}>
                  {isSandbox ? "Report initial sandbox outcome" : "Report simulated production decline"}
                </Button>
              </section>}
              {issued && !confirmed && !busy && !merchantPaymentRequested.current && phase !== "certification_credential"
                && phase !== "confirmation_outcome_unknown" && <section className="certification-outcome" aria-label="Unused first credential">
                <p>The demo has not sent this credential to merchant checkout. Report it as unused to continue with instruction cancellation or another credential.</p>
                <Button onClick={() => void confirm("CANCELLED", purchase.current!.referenceId, "Unused credential")}>Report unused first credential</Button>
              </section>}
              {confirmed && reportedOutcome && config && runtime && enrollment.current && purchase.current && intentId.current && paymentDeviceContext.current &&
                <CertificationInstructionLifecycle key={intentId.current} config={runtime} cardId={cardId.current} enrollment={enrollment.current}
                  consumerEmail={email.trim()} purchase={purchase.current} intentId={intentId.current} agent={config.agent} outcome={reportedOutcome}
                  deviceContext={paymentDeviceContext.current} productionDeclineTest={productionDeclineTest && !merchantPaymentRequested.current}
                  threeDsPresentation={threeDsPresentation} busy={busy} setBusy={setBusy} log={log} onActivity={() => { traceStage.current = 7; }} />}
            </div>
          </div>
        </div>
        <div className="certification-chat-controls">
        <form className="certification-chat-composer" onSubmit={(event) => { event.preventDefault(); sendRequest(); }}>
          <textarea aria-label="Message your assistant" aria-describedby="certification-composer-note" placeholder={sentRequest ? "Complete the current task above" : "Message your assistant"} value={request} disabled={!!sentRequest} onChange={(event) => { setRequest(event.target.value); setRequestError(""); }} rows={2} />
          <button type="submit" aria-label="Send message" disabled={!!sentRequest || busy || readingDevice || !caseBReady || !config?.enabled || !config.agent || !runtime || !request.trim()}>Send <span aria-hidden="true">↑</span></button>
        </form>
        <p id="certification-composer-note" className="certification-chat-composer-note">{sentRequest ? "Follow the actions in the conversation to continue this request." : `Demo scenario: ${productName} at €${amountLabel} per year through Cleverbridge. Renews automatically. This assistant supports this request only.`}</p>
        {requestError && <p className="certification-setup-status" role="alert">{requestError}</p>}
        {!sentRequest && <p className="certification-setup-status" role="status">{message}</p>}
        </div>
        <details className="certification-evidence"><summary>Technical details & demo events <span aria-hidden="true">＋</span></summary>
          <p>Agent: {config?.agent || "Not configured"} · Stage: {phase}. The export holds these events plus the calls shown in the conversation, with secrets masked. Record video and full API evidence separately.</p>
          {runner && <pre>{JSON.stringify(runner, null, 2)}</pre>}
          <Button variant="secondary" onClick={exportEvents} disabled={!events.length}>Export demo events</Button>
          <ol>{events.map((event, index) => <li key={index}><time>{event.time}</time> {event.message}</li>)}</ol>
        </details>
        <footer className="certification-footer">Powered by VGS · {isSandbox ? "Sandbox credential, merchant checkout attempt; the merchant may decline" : "One authorized purchase, no automatic retries"}</footer>
      </div>
    </main>
  </div>;
}
