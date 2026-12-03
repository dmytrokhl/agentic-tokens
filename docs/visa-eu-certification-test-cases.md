# Visa EU certification: manual test checklist

Checked on 23 November 2026 against Visa's email images, the saved sandbox transcripts, and the current dummy-agent controls.
This document defines tests. It does not establish a test result or Visa acceptance.

## Sources and test order

- [Visa email: steps 1–10](../../maranui/vgs-vic-eu-email-ypi8Qg/image_2_.png).
- [Visa email: steps 11–16](../../maranui/vgs-vic-eu-email-ypi8Qg/image_10_.png).
- [Email: browser 3DS conditions and iframe permissions](../../maranui/vgs-vic-eu-email-ypi8Qg/msg-84139-1.txt).
- [Callback URL example](../../maranui/vgs-vic-eu-email-ypi8Qg/image_60_.png) and [callback result fields](../../maranui/vgs-vic-eu-email-ypi8Qg/image_4_.png).
- [Device-binding 3DS diagram](../../maranui/vgs-vic-eu-email-ypi8Qg/image_63_-1.png) and [challenge selection example](../../maranui/vgs-vic-eu-email-ypi8Qg/image_63_.png).
- [Previous new-enrollment transcript](../../maranui/ignore/visa-certification/vgs-visa-certification-eu_new_enrollment_flow.txt).
- [Previous existing-passkey transcript](../../maranui/ignore/visa-certification/vgs-visa-certification-eu_existing_flow.txt).
- [Saved production proving note](../../maranui/docs/visa/vic-v2-europe-plan.html#proving-requirements). This summarizes a later supplied reply, separate from the images.

Run the sandbox cases first.
Use a separate recording for each case.
Run only one recorded journey per environment at a time.
Run subsequent retrieval before cancellation on the same instruction.
Run approval and completion on another instruction.
The images list APIs; their numbering is not an executable lifecycle sequence.

If your sandbox tab is already at purchase confirmation, use Case B action 3 for the remaining lifecycle checks.
A recording that starts there cannot contain the earlier enrollment, issuer, or passkey exchanges.
Keep that tab for practice if the extension needs a page reload.
Use a fresh recorded journey for the complete evidence case.

## Prepare each run

1. Open [Sandbox](https://localhost:4204/?flow=visa-eu-dummy-agent) in your regular Chrome profile.
2. Check that **Server** shows **Sandbox**.
3. Load or reload the local recorder extension, version **1.1.0**.
4. Reload the fresh demo tab after the extension update.
5. Select **3DS presentation → Popup (default)** for the first run.
6. Select **Record Visa and browser evidence** before you press **Send**.
7. Wait for **Browser recorder: recording**.
8. Note the recording ID from the file names.
9. Start your screen recorder for the demo and any issuer windows.
10. Keep **Technical details & demo events** available for progress checks.

If recording does not start, resolve the displayed error before the evidence run.
Do not open DevTools during extension capture. Chrome can detach the recorder.

For a later case, stop recording before you open a fresh journey.
Use another tab if the current journey still has pending work.
There is no saved-card or token import control in this dummy agent.
Each fresh journey starts with card capture, enrollment, and provisioning.

## Case A — New registration, issuer 3DS, first credential, and completion

**Basis:** email steps 1–11, 13–14; previous new-enrollment transcript.
Step 12 is a separate setup check below.

**Precondition:** use a Visa-approved sandbox card and consumer/device state that require registration and browser 3DS.
The sandbox preset identifies an EU 3DS test card. The preset alone does not guarantee Visa's returned challenge.

| Action | What to press or enter | Expected result and evidence |
|---|---|---|
| 1 | Press **Send** beside the prefilled Fortress Defense Basic request. | The secure card form appears. No merchant payment starts. |
| 2 | In **Card selection**, select **Visa EU 3DS — ...0040**, or use the sandbox card specified by Visa. | Collect shows the sandbox card fields. Use sandbox data only. |
| 3 | Complete **Email**, **Postal code**, and **Billing country (two letters)**. Press **Save Card** inside the card form. | The agent saves the card, then automatically enrolls and provisions it. Email steps 1–2. |
| 4 | Wait for Visa preparation. Complete any missing details if the agent requests them. | VPP provides a secure token. Initial options use `PAYMENT / AUTHENTICATE`. For this case, the response must request `REGISTER`. Steps 3–4. |
| 5 | When offered, press **Continue bank verification**. | Device binding must return `method=APP-TO-APP` and `platformType=WEB`. The browser opens the returned issuer source. Steps 5–6. |
| 6 | Complete the issuer's requested authentication in its popup. | Capture the issuer requests and the actual callback or message result. A successful result continues registration. Step 7. |
| 7 | Complete Visa's registration prompts. If **Register passkey** is enabled, press it. Complete the password-manager or device prompt. | The agent can start registration automatically. Logs must show `DEVICE_BINDING / REGISTER` options and VPP registration completion. Steps 8–9. |
| 8 | Press **Authenticate €25 payment** when offered. Complete Visa's passkey prompts. | A separate purchase authentication follows registration. Capture `PAYMENT / AUTHENTICATE` options and the resulting PAYMENT FIDO evidence. Steps 10–11. |
| 9 | At the purchase confirmation, press **Get sandbox credential without checkout**. | Visa returns the instruction and first credential. Merchant checkout does not open. Step 13. |
| 10 | Set **Initial sandbox outcome → APPROVED**. | This selects a simulated API outcome, not a merchant approval. |
| 11 | Check **I am reporting a simulated sandbox outcome for the first credential.** | The report button becomes available. |
| 12 | Press **Report initial sandbox outcome**. | Visa accepts an `APPROVED` confirmation with `instructionCompleted=true`. Further retrieval and cancellation are disabled. Step 14. |
| 13 | Clear **Record Visa and browser evidence**. Save the recording files and screen video. | Review the final manifest and the required requests before marking the case passed. |

**Pass checks**

- [ ] The initial options response actually requested `REGISTER`.
- [ ] Device binding actually produced the email's `APP-TO-APP / WEB` challenge.
- [ ] Issuer success reached the intended callback or message receiver.
- [ ] VPP completed registration.
- [ ] A separate PAYMENT authentication produced the evidence used for the first credential.
- [ ] Visa returned an instruction ID and a usable first credential.
- [ ] Visa accepted the approval report with `instructionCompleted=true`. The UI shows the instruction as reported complete.
- [ ] Retrieval and cancellation are unavailable after completion.
- [ ] The required API and browser evidence is present and attributable to this run.

If Visa returns `AUTHENTICATE` immediately, this run exercises an existing passkey.
If Visa returns OTP, direct approval, or another challenge, record that actual branch.
These results do not establish the email's browser 3DS coverage.

**Register a new passkey** starts the implemented binding path when an existing-passkey attempt needs recovery.
It does not establish that the initial step 4 response requested `REGISTER`.
Use an appropriate Visa fixture or binding state for exact first-registration coverage.

The binding diagram identifies device-binding 3DS as non-payment authentication.
It does not replace the separate purchase PAYMENT authentication.
For a URL return, record the actual `stepupresponse` and any supplied `stepupauthcode`.
The callback image makes the authentication code conditional on the issuer's activation method.
An absent authentication code alone does not establish a failure.
Use the action that the agent currently displays if Visa requests another verification branch.

## Case B — Existing passkey, decline, subsequent credential, and cancellation

**Basis:** email steps 10–11, 13–16; previous existing-passkey transcript.

For an explicitly simulated production run, use [Simulate a decline report in production](visa-eu-certification-agent.md#simulate-a-decline-report-in-production).
That path sends requests to production Visa without merchant checkout. It does not establish an issuer decline or production certification acceptance.

**User scenario:** the user permits a purchase. The first payment fails, and the user permits another attempt under the same instruction.
The second payment also fails. The user then withdraws the instruction and its mandates for future use.

**What this sandbox test actually does:** the operator requests two credentials and manually reports two simulated declines.
The test does not send either credential to a merchant.
Selecting **DECLINED** does not make an issuer decline a transaction.
It selects the outcome that the operator reports through the sandbox confirmation API.
For a real purchase, report the merchant's actual result instead.

An instruction and its mandate connect these requests to the same purchase permission.
A subsequent credential is another credential under that permission, with a different transaction reference.
It is not a second instruction or an additional merchant payment in this test.

**Credential source:** the dummy agent requests it through VGS. VGS calls Visa's `POST /vacp/v2/instructions/{instructionId}/credentials` API.
The request uses the existing Visa token ID. It does not request another VTS token provisioning operation.
Visa supplies the payment-token number, token expiry, and applicable dynamic payment data. VGS maps those fields into its response.
The response field `network_token` contains the payment-token number; it is different from the opaque provisioned-token ID.

In the previous existing-passkey transcript, the first and subsequent responses contained the same payment-token number and token expiry.
The dynamic security code, dynamic-data expiry, dynamic-data ID, and transaction reference changed.
Use the values Visa returns for each request. This recorded example does not guarantee identical values in every future response.

**Why request another credential here?** Visa states that cryptograms are one-time use.
After a failed transaction, report its outcome before you request a fresh credential.
An unexpired dynamic code does not permit another payment attempt.
See [Visa VIC Concepts](https://developer.visa.com/docs/visa-intelligent-commerce/concepts).
Visa's supplied Unified API specification identifies `DYNAMIC_CARD_SECURITY_CODE` as a cryptogram type, including DAVV and DTVV.
See `Visa Intelligent Commerce Unified API_Specifications_V3_8.10.2026.md`, under `dynamicData`.

| Situation | Credential action |
|---|---|
| A payment attempt has a known failed outcome. | Report the outcome. Request another credential under the active instruction and applicable mandate, with a new transaction reference. |
| The credential is definitely unused and unexpired. | Use it for its first payment submission. This follows from the one-time-use rule; it does not authorize a second payment submission. |
| The dynamic data expired, or Visa accepted `transactionStatus=CANCELLED` for this credential. | Obtain a new credential before another payment, if the instruction and mandate still permit it. |
| A payment request timed out, and its outcome is unknown. | Check the outcome with the merchant or processor first. The reviewed Visa documents do not establish a general permission to replay the code. |

Use the dynamic code and `dynamicDataExpiration` that Visa returns together.
The expiration sets a validity deadline. It does not permit multiple uses before that deadline.
Visa distinguishes credential cancellation from instruction cancellation.
See [Visa VIC Workflows](https://developer.visa.com/docs/visa-intelligent-commerce/workflows), under **Confirm transaction events**.

Case B also covers the subsequent-credential API in email step 16.
Its simulated declines test the API sequence. They do not prove cryptogram consumption in a merchant authorization.

**Precondition:** use the card, consumer email, browser, and password manager associated with a usable passkey.
Start a fresh recorded sandbox journey for the complete case.
Repeat Case A actions 1–4 with that identity.

If you are already at purchase confirmation, start at action 3 below.
Recording started at that point covers only the remaining actions.

| Action | What to press or enter | Expected result and evidence |
|---|---|---|
| 1 | Wait for preparation after card capture. | Visa returns `PAYMENT / AUTHENTICATE` context for the existing passkey. New registration is not required for this branch. |
| 2 | Press **Authenticate €25 payment**. Complete the passkey prompt. | The UI reaches **Confirm €25 and request the credential**. PAYMENT evidence exists for this purchase. |
| 3 | Press **Get sandbox credential without checkout**. | Visa creates the instruction and first credential. No merchant checkout starts. |
| 4 | Set **Initial sandbox outcome → DECLINED**. Check the first-credential simulation checkbox. | The operator selects an imagined failure for the first payment. No actual issuer decline occurs. |
| 5 | Press **Report initial sandbox outcome**. | Tell Visa that the first transaction failed, while the instruction remains incomplete. Confirmation contains `transactionStatus=DECLINED` and `instructionCompleted=false`. The mandate remains active for another credential request. |
| 6 | Under **Additional certification checks**, press **Get subsequent credential**. | Represent the user's decision to try again under the same permission. The request reuses the instruction and mandate IDs with a new transaction reference. No merchant payment starts. Email step 16. |
| 7 | Set **Subsequent sandbox outcome → DECLINED**. Check **I am reporting a simulated sandbox outcome.** | The operator selects an imagined failure for the second payment. This credential has a separate pending outcome report. |
| 8 | Press **Report subsequent sandbox outcome**. | Tell Visa that the second transaction also failed. The report leaves the instruction incomplete. It does not cancel the user's permission. |
| 9 | Press **Cancel this instruction**. | Represent the user's decision to stop future use of this instruction. This button opens the cancellation controls; it does not send cancellation yet. |
| 10 | Press **Prepare cancellation verification**. | Start a fresh identity check for cancellation. The agent obtains new Visa verification context instead of reusing the first credential's PAYMENT evidence. |
| 11 | Press **Authenticate cancellation** when offered. Complete the requested passkey prompts. | The user authenticates the cancellation request. This does not submit another merchant payment. If Visa requests another branch, use the displayed cancellation action below. |
| 12 | Press **Cancel instruction and mandates**. | Send the actual sandbox cancellation request to Visa for this instruction and its mandates. Visa must accept that request. Email step 15. |
| 13 | Check the final lifecycle message. | **Instruction cancelled. Further credential retrieval is disabled.** The UI blocks another credential request under this instruction. Neither credential was used for a merchant payment in this test. |
| 14 | Stop recording. Save the evidence pack. | The first credential, subsequent credential, reports, and cancellation refer to the same instruction. |

Possible cancellation verification buttons are:

- **Open cancellation 3DS verification** for a browser challenge.
- **Register passkey for cancellation** if Visa requests registration.
- **Authenticate cancellation** for PAYMENT authentication.

**Pass checks**

- [ ] Existing-passkey authentication completes without an unnecessary registration ceremony.
- [ ] The first decline report leaves the instruction incomplete.
- [ ] Subsequent retrieval preserves the instruction and mandate IDs.
- [ ] The subsequent transaction reference differs from the first reference.
- [ ] Subsequent retrieval does not replay the first PAYMENT evidence.
- [ ] Each credential outcome is reported before another lifecycle action.
- [ ] Cancellation uses fresh authentication evidence and current device context.
- [ ] Visa confirms cancellation, and the UI disables further retrieval.

**Transcript difference:** the previous existing-passkey log contains two initial PAYMENT options calls before the first credential.
The current agent can reuse the initial valid PAYMENT context for the purchase.
Record the actual call sequence. Do not claim literal request-count parity from this checklist.
Confirm that difference with Visa if exact transcript parity is an acceptance condition.

Cancellation does not reverse a merchant payment, remove a passkey, or invalidate credentials that Visa already issued.

## Case C — Iframe browser challenge

**Basis:** the email's iframe permissions and browser callback guidance.
Repeat the registration and authentication coverage with **3DS presentation → Iframe**, selected before **Send**.
Use a fresh recorded journey.

1. Follow Case A through device binding.
2. Press **Continue bank verification** if Visa requests browser 3DS.
3. Complete the issuer challenge in the embedded panel.
4. Complete registration and separate PAYMENT authentication.
5. Use **Get sandbox credential without checkout**.
6. Report the chosen simulated sandbox outcome.
7. Stop recording and inspect the browser evidence.

Check that the challenge iframe permits `payment`, `publickey-credentials-get`, and `publickey-credentials-create`.
The app supplies `payment *; publickey-credentials-get *; publickey-credentials-create *`.
Check the delivered message origin, receiving frame, result, and continuation.
Iframe mode uses `wpcallback=postmessage`; it does not prove hosted callback navigation.
This selection controls bank 3DS presentation. The separate VPP PAYMENT ceremony can still use a Visa popup.
The email provides iframe guidance. It does not establish that every certification journey must use iframe mode.

## Case D — Recovery and environment isolation

These are recommended regression checks. The images do not define them as additional mandatory Visa cases.

| Test | What to do | Expected result |
|---|---|---|
| Cancel a passkey prompt | In a fresh sandbox journey, cancel the device prompt before it succeeds. | No credential or payment follows that failed authentication. Use **Prepare verification again** if the agent offers it. |
| Close issuer verification | Close the bank verification popup before approval in a sandbox journey. | No successful verification or credential follows the close. Use **Prepare verification again** if offered. |
| Issuer declined/failure result | Use Visa's documented sandbox scenario for that result, if available. | Record the actual result. Registration and successful credential issuance must not follow a failed issuer verification. |
| Missing matching passkey | Use a fixture without the expected passkey. If offered, press **Register a new passkey**. | Visa selects the binding branch. Complete registration, then authenticate the purchase separately. |
| Stop cancellation verification | In Case B, press **Stop cancellation verification** while that action is visible. | The instruction is not reported cancelled. Prepare fresh verification before another cancellation attempt. |
| Required outcome report | After subsequent retrieval, leave its report pending. | Another retrieval or cancellation is unavailable until you report that credential's outcome. |
| Uncertain API outcome | If a real operation becomes uncertain, preserve the state and logs. | The UI blocks further lifecycle operations. Reconcile the instruction before retrying. Do not create a deliberate live timeout. |
| Change environments | Before a journey, select **Server → Production**, then return to **Sandbox**. | Each selection opens a fresh journey on that environment's origin. No card, instruction, or PAYMENT evidence transfers. |
| Parallel environments | During sandbox recording, use **Open Production in a new tab**. | Sandbox recording remains active. The other environment has a separate recording session and files. |

For the parallel check, do not start a production purchase.
Confirm the environment labels and recording paths.
Check that sandbox HTTP payloads and messages do not appear in the production recording, or the reverse.

## Case E — Actual production proving

**Basis:** the saved later production proving note, separate from the two summary images.
Sandbox outcomes do not satisfy this case.

1. Open [Production](https://localhost:4201/?flow=visa-eu-dummy-agent) in a fresh tab.
2. Check **Server → Production** and the live environment label.
3. Start recording before **Send**.
4. Enter an approved production EU-issued Visa card and the actual verification details.
5. Complete device-binding 3DS, registration, and separate v2 purchase authentication.
6. Review the merchant, EUR 25 amount, and annual subscription terms.
7. For an authorized real purchase, press **Confirm €25 and pay**.
8. Press **View checkout** to inspect the existing merchant tab.
9. Open **Record the merchant result** after the payment attempt.
10. Select the actual **Observed outcome**.
11. Enter the **Merchant receipt or outcome reference**.
12. For approval, enter `25.00` in **Observed receipt amount (EUR)**.
13. Check **I observed this merchant outcome.**
14. Press **Report observed outcome to Visa**.
15. Stop recording after the required evidence is complete.

**Confirm €25 and pay** authorizes one real checkout attempt for an automatically renewing annual subscription.
It is not an API-only action.
The current production screen has no **Get sandbox credential without checkout** equivalent.
Do not use a simulated sandbox outcome as a production merchant result.

Use **Report unused first credential** only when that control appears and the credential was genuinely unused.
For a subsequent production credential, confirm that it was unused before **Report unused credential**.
Those reports use `CANCELLED`; they do not represent an issuer decline.

**External proving gate**

- [ ] Registration includes the production EU card and actual device-binding 3DS evidence.
- [ ] The same card completes v2 purchase authentication.
- [ ] Visa/acquirer evidence identifies the corresponding ISO `0100/0110` authorization with `ECI=05` in VIP.
- [ ] The authorization evidence correlates with the recorded transaction and merchant outcome.
- [ ] Any optional `0400` reversal has separate processor evidence.

The dummy agent has no VIP inspection or reversal control.
A credential response with `ECI=05` does not alone prove the required VIP authorization.
A merchant approval or successful Visa confirmation also does not establish that requirement.
The checkout form has no explicit ECI field; propagation remains a separate evidence check.
Use the agreed merchant/acquirer process for any reversal or subscription cancellation.

## Step 12 — Agent registration setup

The email image lists VARS/TAP agent registration with the TR TRID in `tokenRequestor`.
It then references that identity as `agentId` for credentials.
Before a purchase journey, **Register agent (VARS)** opens the agent-details form and request preview.
Submission is blocked until the environment endpoint and VARS authentication are verified.
This preview does not exercise step 12 or produce Visa registration evidence.
Neither saved sandbox transcript contains a VARS registration request.

The current demo uses the configured `open-source` agent.
The [saved project note](../../maranui/docs/visa/vic-v2-europe-plan.html#proving-requirements) records acceptance of Visa's open-source agent for proving.
The image itself does not grant that exception.
For a registered customer agent, attach the VARS registration evidence and matching agent configuration.
For the approved open-source identity, attach the applicable approval and matching configuration instead.
Keep this item pending if that evidence is unavailable.
Check that first retrieval, subsequent retrieval, reports, and cancellation use the same configured identity.

## Request checklist for the private logs

These are Visa outbound requests, not the demo's `/api/...` paths.
Identifiers below are placeholders.

| Trigger | Expected Visa request |
|---|---|
| Enrollment | `POST /vts/panEnrollments` |
| Provisioning | `POST /vts/panEnrollments/{enrollmentId}/provisionedTokens` |
| Initial or purchase options | `POST /vts/provisionedTokens/{tokenId}/attestation/options` with `PAYMENT / AUTHENTICATE` |
| Binding when required | `POST /vts/provisionedTokens/{tokenId}/deviceBinding` |
| Registration after binding | `POST /vts/provisionedTokens/{tokenId}/attestation/options` with `DEVICE_BINDING / REGISTER` |
| First instruction and credential | `POST /vacp/v2/credentials-for-instruction` |
| Each transaction outcome | `POST /vacp/v2/instructions/{instructionId}/confirmation` |
| Subsequent credential | `POST /vacp/v2/instructions/{instructionId}/credentials` |
| Cancellation authentication | Fresh `PAYMENT / AUTHENTICATE` options, plus any verification that Visa requests |
| Explicit instruction cancellation | `PUT /vacp/v2/instructions/{instructionId}/cancel` |

The UI's cancellation operation uses HTTP DELETE toward the demo/API and HTTP PUT toward Visa.
The current UI does not expose a request for credentials after cancellation.
Its disabled controls establish the local guard only, not Visa's response to a prohibited request.
Visa-to-issuer messages in the binding diagram require provider evidence. The local recorder does not observe those exchanges.

For first credentials, subsequent credentials, and cancellation, review the device context in the recorded request:

- [ ] The IP address comes from the browser session, not a fixed placeholder or Docker address.
- [ ] The device ID matches the enrolled device.
- [ ] The app-to-API `device_context.user_agent` is the raw browser string.
- [ ] Visa's `appInstance.context.userAgent` decodes once to that string using UTF-8 Base64.
- [ ] The encoded value has no padding and is not URL-escaped or double-encoded.
- [ ] Unknown optional model, manufacturer, and country fields are not invented.
- [ ] Cancellation has freshly collected browser context and fresh PAYMENT evidence.

VPP secure-token commands, registration, FIDO results, issuer traffic, and callbacks require browser evidence as well as server logs.
Do not infer these browser steps from a successful credentials request.

## Email image coverage map

| Email step | Coverage location |
|---|---|
| 1. Enroll PAN | Case A or B card capture and automatic enrollment; server transcript |
| 2. Provision token | Same enrollment action; server transcript |
| 3. VPP secure token | Browser traffic and delivered message evidence during preparation |
| 4. Initial PAYMENT options requesting REGISTER | Case A initial options response; verify the actual action |
| 5. Device binding | Case A binding response |
| 6. 3DS request with return mechanism | Case A popup or Case C iframe; inspect the actual `wpcallback` |
| 7. Issuer result and callback | Browser request/message result and registration continuation |
| 8. DEVICE_BINDING / REGISTER options | Case A server transcript |
| 9. VPP passkey registration | Case A browser evidence and device prompt completion |
| 10. PAYMENT / AUTHENTICATE options | Case A separate purchase authentication; Case B existing-passkey branch |
| 11. VPP authentication and FIDO blob | Cases A and B browser evidence and first-credential request |
| 12. VARS/TAP setup | Separate agent-registration evidence or the applicable open-source approval |
| 13. First instruction and credential | **Get sandbox credential without checkout**, or the authorized production purchase path |
| 14. Confirmation details | Each initial/subsequent report; approval completion is a separate run |
| 15. Cancel instruction | Case B fresh authentication, then **Cancel instruction and mandates** |
| 16. Subsequent credential | Case B **Get subsequent credential**, before cancellation |

**Callback coverage depends on the actual return route.**
The current local production developer flow uses the same-origin callback configuration and `wpcallback=postmessage`.
It does not exercise the hosted production callback URL merely because that URL exists in server configuration.
Sandbox popup mode can exercise the configured sandbox hosted callback.
Iframe mode uses postMessage.
For literal email parity, obtain evidence for the hosted URL-return sequence separately.
The present local production setting does not establish that coverage.
Confirm Visa's acceptance before you substitute a postMessage return for that sequence.

The first image suggests a new secure token after more than eight minutes.
It does not define a guaranteed expiry.
Use fresh verification if the context expires; record any retry as another attempt.

## Close each evidence pack

1. Stop the recording checkbox after the final operation.
2. Save the screen video and the four files with the same recording ID.
3. Save **Export demo events** from **Technical details & demo events** as supplemental progress evidence.
4. Check the manifest's final state, stop time, scope, and gap list.
5. Match requests, responses, decrypted bodies, and browser events to the instruction and transaction references.
6. Check required headers, URLs, body fields, and browser-event metadata.
7. Record the result below.

The four files are `visa-ID.txt`, `visa-ID.browser.jsonl`, `visa-ID.messages.jsonl`, and `visa-ID.evidence.json`.
The demo-event export masks secrets and is not a complete transcript.
The separate merchant runner and screen video require separate evidence.
Keep the complete files in the private recording directory. Do not commit them.

Review popup warnings against the actual required traffic.
If a required request, response body, callback, or browser message is unavailable, mark the evidence incomplete.
An HTTP success code alone is insufficient.
Do not fill gaps with synthetic responses or another instruction's recording.
Arrange an additional browser-capture run if the recorder cannot supply the required evidence.
DevTools can detach the extension, so do not assume both capture methods remain active together.

| Case | Result: pending/pass/fail/blocked | Recording ID | Missing evidence or issue |
|---|---|---|---|
| A — New registration and completion | Pending | | |
| B — Existing passkey and instruction lifecycle | Pending | | |
| C — Iframe challenge | Pending | | |
| D — Recovery and environment isolation | Pending | | |
| Step 12 — Agent setup evidence | Pending | | |
| E — Production proving and VIP authorization | Pending | | |

Button names come from the current implementation. The running sandbox UI also showed the initial purchase-confirmation controls.
Provider-owned issuer and password-manager screens depend on the actual Visa response.
The checklist does not assert that those external steps passed.
