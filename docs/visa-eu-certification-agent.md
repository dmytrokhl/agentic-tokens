# Local Visa EU certification agent

This screen supports sandbox credentials and a production certification run.
Both modes can submit one EUR 25 payment attempt for Fortress Defense Basic through Cleverbridge.
The catalog describes an annual subscription that renews automatically.
Catalog: https://tapkit-demo.cleverbridge.com/mycontent/1736/fortress_defense.html
Checkout: https://tapkit-demo.cleverbridge.com/nbcx/1736/checkout/steps/visa_demo?cart=295360
The existing sandbox screens do not change.

Use the [manual test checklist](visa-eu-certification-test-cases.md) for use cases, button names, expected requests, and evidence checks.

## Choose sandbox or production

For paired local servers, select **Server** before you start a journey.
The selector opens a fresh journey at the selected server's HTTPS origin.
Each server uses its own credentials, vault, callback, and recording directory.
Card IDs, instructions, and payment evidence do not transfer between servers.

During a journey or recording, use **Open Sandbox in a new tab** or **Open Production in a new tab**.
The current journey and recording remain on their server.

Set `AGENTIC_CERTIFICATION_SANDBOX_APP_ORIGIN` and `AGENTIC_CERTIFICATION_LIVE_APP_ORIGIN` on both demo processes.
Use different local HTTPS origins. Set each process's `AGENTIC_CERTIFICATION_APP_ORIGIN` to its own origin.
Keep credentials on the server. These settings contain only the browser addresses.

Both stacks can use the same source checkout with separate runtime settings.
Build the frontend once to update both servers that serve the shared build.
Restart both APIs after Python changes. Restart both demo processes after backend JavaScript changes.
Finish active journeys and stop recording before these restarts.

## Rehearse in sandbox

Use the existing sandbox VGS credentials and vault.
Set `VGS_VAULT_ENV=sandbox` and `VGS_CMP_API_URL=https://sandbox.vgsapi.com`.
Set `VGS_API_URL` to the sandbox gateway or `http://localhost:8081` for the existing local Maranui API.
Set the approved sandbox callback with `AGENTIC_VISA_EU_CALLBACK_URL`.
Enable `AGENTIC_CERTIFICATION_ENABLED=1` and set `AGENTIC_CERTIFICATION_APP_ORIGIN` to the local HTTPS app origin.
Visa's browser frame response permits HTTPS parent pages. An HTTP localhost page cannot embed this frame.
The runner opens a separate Chrome window for checkout.
It does not connect to your regular browser or require remote debugging.
Keep the demo and Visa verification in your regular browser with your password manager.
Local EU verification requests use the demo origin over HTTPS. The demo server forwards them to the local API.
This avoids browser requests from the HTTPS page to an HTTP backend.
The checkout browser uses a temporary profile and does not store card details in a reusable profile.

The screen detects sandbox mode from this configuration.
It opens the existing Collect screen with sandbox test-card presets.
It runs enrollment, device binding, passkey registration, PAYMENT authentication, and credential retrieval.
It then sends the credential to the local checkout runner.
The runner selects EUR and enters the network token, expiry, three-digit DAVV, and billing details in Cleverbridge.
It checks the product, quantity, currency, and EUR 25 total before one payment attempt.
Sandbox credentials do not establish that the merchant will accept or authorize the payment.
Inspect the merchant result before you report an outcome to Visa.

## Prepare the production runtime

Use Node.js 24 and an installed Google Chrome browser.
Install the dependencies from the repository root:

```sh
npm --prefix server ci
npm --prefix client-react ci
npm --prefix tools/certification-agent ci
npm --prefix client-react run build
```

Supply production VGS credentials through your existing environment configuration.
Set these values in the server environment:

```sh
export VGS_API_URL=https://gw-01-live.vgsapi.com
export VGS_CMP_API_URL=https://vgsapi.com
export VGS_VAULT_ENV=live
export AGENTIC_VISA_AGENT=open-source
export AGENTIC_CERTIFICATION_ENABLED=1
export AGENTIC_CERTIFICATION_APP_ORIGIN=https://localhost:4201
```

To use a local Maranui API with Visa production, set `VGS_API_URL=http://localhost:8082` instead.
Keep `VGS_VAULT_ENV=live` and the live CMP URL.
The demo selects the production Visa browser environment and sends verification requests through its local API proxy.
Configure the local API with production provider credentials and the tenant mapping.

Set `VGS_VAULT_ID`, `VGS_CLIENT_ID`, and `VGS_CLIENT_SECRET` to the production values.
Set `AGENTIC_VISA_EU_CALLBACK_URL` to the approved production HTTPS callback.
The callback must permit the exact local app origin.
The API deployment must support instruction encryption with its configured Visa public certificate.
The tenant configuration selects the wallet/TRID. The agent identity matches the sandbox EU sample.

Start the server on the host, not in Docker:

```sh
node server/server.js
```

Configure a trusted local HTTPS proxy to forward `https://localhost:4201` to the server's HTTP port.
Open `https://localhost:4201/?flow=visa-eu-dummy-agent`.
In certification mode, the server listens only on `127.0.0.1` and serves the built client.
Set the exact HTTPS origin above. Keep the browser on that origin throughout verification.
Do not bypass certificate warnings.

## Run the journey

Send the prefilled **Help me buy Fortress Defense Basic for €25.** message in the chat.
The start check verifies the local configuration.
A previous payment outcome does not block a new demo journey.
The demo does not save a persistent payment lock or require an archive action.
Card capture and Visa verification stay in the current tab without a runner connection.
The demo supports one test scenario: Fortress Defense Basic at EUR 25 per year through Cleverbridge.
The agent shows the verification details and VGS Collect card form in the conversation.
Sandbox mode uses the EU demo identity and test-card preset.
Save your Visa card. The agent continues when the card and verification details are ready.
The merchant requires a first name, last name, and billing country.
Supply a postal code for checkout forms that require it.
Sandbox checkout uses the approved dummy name `Test User`.
The sidebar shows each step. Open **Technical details & demo events** to inspect the event log.
Complete the issuer and passkey prompts when they appear.
The screen starts passkey registration when Visa returns the registration context.
Visa can still require its Continue button before the device prompt.
Initial preparation uses the manual sample's stored-passkey default. Visa can request registration when necessary.
If Visa returns PAYMENT context, the agent uses that context for the current purchase.
The screen ends the registration session before it prepares a separate purchase verification session.
PAYMENT verification uses the existing Visa popup flow.
Registration completion does not establish that the passkey can authenticate a payment.
Sandbox certification uses the existing Europe sample helper and its three-minute verification timeout.
Visa can also expire its own verification context.
If verification fails, use **Prepare verification again**. This keeps the existing card and token.
If your password manager has no matching passkey, select **Register a new passkey**.
This starts the existing EU device-binding path with the saved card and enrollment.
Visa selects any required issuer challenge. Registration is followed by separate PAYMENT authentication.
After PAYMENT authentication, review the merchant, EUR 25 amount, and annual subscription terms.
For sandbox API certification without checkout, select **Get sandbox credential without checkout**.
Report a simulated `DECLINED` outcome to keep the instruction active for subsequent credentials and explicit instruction cancellation.
This choice does not open merchant checkout or submit a payment.
Select **Confirm €25 and pay** to authorize one checkout payment attempt.
The agent opens its own blank Chrome window to check browser availability.
The demo retains the card, enrollment, and PAYMENT evidence if the browser cannot start.
No credential request or merchant navigation occurs until this check succeeds.
The agent sends the PAYMENT evidence, mandate, and transaction to Visa for the instruction and first credential.
After Visa returns a usable credential and instruction ID, the agent opens the Fortress Defense Basic checkout in that window.
The agent selects EUR and verifies one Basic subscription at EUR 25.
For countries with a separate review page, the agent selects **Next** before it verifies the final total.
It uses the returned token number, token expiry, and three-digit DAVV in the merchant card form.
It rejects other credential formats. It does not use the original card as a fallback.

Each runner permits one payment button click. A new demo journey gets a fresh runner.
The runner brings the merchant tab to the front during checkout.
Use **View checkout** to show the existing tab without another payment attempt.
If the result is uncertain, inspect the merchant page and receipt before you report an outcome.
Do not report approval from a successful credential request or a successful submit click.
The screen distinguishes a manually observed merchant outcome from an automatically verified result.
An accepted Visa confirmation does not establish settlement.
If checkout stops before the demo sends a payment request, select **Report unused first credential** to continue the instruction checks.

After Visa accepts a `DECLINED` or `CANCELLED` report, the instruction remains available for additional certification checks.
Select **Get subsequent credential** to request another credential under the same instruction and mandate.
Each request uses a new transaction reference. It does not submit another merchant payment.
Report each credential outcome before another request or instruction cancellation.
In sandbox mode, select **DECLINED** to repeat the previous certification sequence with a simulated outcome.
In the normal live flow, confirm that the credential was not used, then select **Report unused credential**.
This sends a `CANCELLED` transaction report and leaves the instruction incomplete.
An `APPROVED` report completes the instruction and disables these actions.

Select **Cancel this instruction** to start explicit instruction cancellation.
Prepare cancellation verification, then complete the requested Visa authentication.
Select **Cancel instruction and mandates** to send the cancellation request.
Cancellation is permanent. It does not reverse a payment or invalidate credentials that Visa already issued.
An uncertain retrieval, confirmation, or cancellation outcome disables further operations until you reconcile the instruction.

## Simulate a decline report in production

This test sends real credential requests and simulated `DECLINED` reports to production Visa.
It does not submit a merchant payment or establish an issuer decline.
Visa acceptance of this test sequence remains unverified.

1. Open a fresh Production journey. Enable **Record Visa and browser evidence** before card enrollment.
2. Complete the card, device, and PAYMENT authentication steps.
3. At purchase confirmation, select the simulated production decline acknowledgment.
4. Select **Get production credential without checkout**. The payment button is disabled while simulation is selected.
5. Select the acknowledgment for the simulated report to production Visa.
6. Select **Report simulated production decline**.
7. After Visa accepts the report, select **Get subsequent credential** under **Additional certification checks**.
8. Select the new production simulation acknowledgment. Select **Report subsequent simulated production decline**.
9. Complete instruction cancellation if required. Stop recording after the final operation.

Production simulation permits only `DECLINED`. Sandbox simulation retains its existing outcome choices.
The event log identifies these reports as **Simulated production**.
Keep the logs classified as a simulation. Do not present them as merchant or issuer decline evidence.

### Compare Friday's appInstance

Use this diagnostic to investigate the current `ACCOUNT_COUNTRY_NOT_ALLOWED` response.
Before a fresh Production journey, select **Device-context test** in the left menu.
Select **Case A · Friday exact (US)** or **Case B · Real device + country UA**.
Case A uses the legacy server defaults from Friday's successful recording for the first credential.
The baseline test checks those defaults against the recorded values.
Case B supplies actual browser and enrollment device context, with `countryCode=UA` explicitly included.
Before **Send**, select **Read browser model** to request the model through browser Client Hints.
If the browser returns no model, get it from the device's About or System information screen.
Enter the actual manufacturer. The browser does not provide a manufacturer field.
Confirm both values with the device-details checkbox. Case B cannot start with either field missing or unconfirmed.
The demo sends them as `deviceData.model` and `deviceData.manufacturer`.
Case B retains the country, model, and manufacturer for subsequent credential requests and cancellation.
This is the confirmed access country for this diagnostic. The browser does not determine it automatically.
Both cases keep merchant checkout disabled.
**Previous real device (country/details omitted)** retains the earlier request behavior for comparison.
Keep the card, consumer country, and purchase consistent across the two journeys. Complete fresh PAYMENT authentication for each journey.
After authentication, confirm the production simulation acknowledgment. Select **Get production credential without checkout**.

Keep recording enabled for this request. Export the demo events to retain the diagnostic label.
A difference between the results suggests that `appInstance` affects the result. It does not identify the responsible field.
A repeated country rejection does not establish a Visa configuration cause by itself.
Use a fresh journey and fresh authentication for each comparison. Do not replay Friday's authentication evidence.

## Record evidence

Record the demo and merchant tabs with your screen recorder.
The screen's exported event log contains progress and outcome references. It is not a complete API transcript.
Use **Record Visa and browser evidence** for API traffic, browser traffic, and delivered `postMessage` data.
Load the local Chrome extension before you start the flow. See the setup instructions below.
Keep those logs in the approved private certification location. Do not commit them.
Merchant card fields contain payment credentials. Do not include those values in a shared progress log.

## Verification limits

The card-form mapping requires a completed credential with a three-digit DAVV and valid token expiry.
Observe Cleverbridge acceptance separately from Visa credential issuance.
Browser inspection reached the review page with public test data. No payment was submitted during this update.
The card form has no explicit ECI field. This tool does not establish that ECI reaches the payment network.
Live callback approval, issuer behavior, authorization, and Visa certification acceptance require separate evidence.

## Record Visa and browser evidence

Load `tools/certification-recorder/extension` through **Load unpacked** on Chrome's `chrome://extensions` page.
Enable **Developer mode** to show this control. Reload the demo after you load the extension.
Chrome requires debugger permission to observe cross-origin response bodies and frames.
The extension permits `https://localhost:4201` and `https://localhost:4204` by default.
For another local origin, update `extension/configuration.js` and reload the extension.

Select **Record Visa and browser evidence** before enrollment.
The checkbox first checks the loaded extension version and capture features.
If this check fails, the demo does not create a recording.
The recorder tests HTTP response bodies, console messages, and delivered messages before it reports that browser capture is ready.
If setup fails after file creation, the demo stops API capture and keeps the failure reason in the manifest.
While recording is selected, the demo blocks journey actions until browser capture is ready.
Use **Retry browser recording** after you correct the setup. Clear the checkbox to continue without browser evidence.
The checkbox requires a local API recorder and `AGENTIC_CERTIFICATION_RECORDING_DIR` on the demo server.
Mount that directory into Maranui and set `VISA_CERTIFICATION_CONTROL_FILE` to its `control.json` path.
Set `VISA_CERTIFICATION_TENANT_ID` to the demo vault. Live capture also requires `VISA_CERTIFICATION_ALLOW_LIVE=1`.
Each activation creates four private source files with the same recording ID. The screen shows their paths:

- `visa-ID.txt` contains server-to-Visa exchanges and available decrypted payloads.
- `visa-ID.browser.jsonl` contains browser protocol events, headers, request data, available response bodies, console messages, and JavaScript exceptions.
- `visa-ID.messages.jsonl` contains delivered messages, source origins, frame references, timestamps, and message data.
- `visa-ID.evidence.json` contains capture status, counts, scope, and known gaps.

When browser capture stops, new recordings also save these files:

- `visa-ID.har` contains all captured HTTP requests and available response bodies.
- `visa-ID.popup.har` contains requests from related popup tabs, including frames inside those tabs.
- `visa-ID.iframe.har` contains requests from identified frames inside the demo tab.
- `visa-ID.browser.txt` contains the full recorded browser events in readable JSON blocks.

The manifest lists these files and the HAR request count. Requests with unknown frame identity remain in the combined HAR.
Each HAR includes capture gaps and per-request missing-data fields. An empty popup or iframe HAR does not prove a complete capture.
The screen and manifest also show the number of requests with missing HAR data.
This count is separate from browser capture gaps. Check both before certification review.
HAR export keeps available bodies when an iframe navigation changes the frame process.
These exports do not change earlier recordings. They do not restore missing requests or bodies.

Console and exception records include the available execution context, arguments, timestamp, and stack trace.
Object arguments can contain Chrome previews or remote references. The recorder does not copy every property of those objects.
Reload extension version 1.3.0 or later before a new recording. The demo shows the loaded version if the extension is outdated.
The manifest records the extension version and startup test results.

The directory uses mode `0700`. The files use mode `0600`. Keep these files private and out of source control.
The recorder does not remove sensitive headers, URL parameters, or payload fields.
It excludes its own upload requests and control messages to prevent recursive capture.
It also excludes the other configured demo environment and messages from that environment.
The other environment requires its own recording session and directory.
Binary response bodies use base64. Typed message data includes a type tag.
For streamed bodies, decode each `chunks` entry from base64 and join the bytes in array order.
The recorder captures the selected tab, its frames, and related popup tabs. This includes VPP, issuer, and callback traffic within that scope.
The separate merchant runner and screen video require separate capture.

Clear the checkbox to stop capture and save the final manifest.
API requests already in progress finish in their original transcript.
A lost browser connection stops browser capture after the heartbeat timeout. API `.txt` capture stays active until you clear the checkbox.
Check the manifest for gaps before you use the evidence for certification.
An active manifest without `stoppedAt` does not establish a completed capture.

The certification flow holds issuer and payment verification popups at a blank page until the recorder confirms attachment.
Instruction cancellation uses the same attachment check.
If attachment fails, the popup does not navigate to Visa.
Other popup flows can start navigation before attachment. The recorder reports this risk.
Popup tabs already open at recording start are outside the capture. Start recording before you open verification.
The recorder does not replay requests to recover missing evidence.
If Chrome cannot release the debugger, the recorder reports the failure and keeps its attachment reference for cleanup before the next recording.
Other reported gaps include unavailable bodies, redirect response bodies, unsupported message types, and requests in progress at stop.
Messages sent to an invalid target origin are not delivered and are outside this capture.
The recorder observes transferred MessagePorts after it receives them. Earlier port traffic and ports that it never receives are outside this capture.
Browser response bodies contain Chrome's decoded content. TLS records and compressed wire bytes are outside this capture.
This option does not establish issuer approval, payment settlement, or Visa acceptance.
