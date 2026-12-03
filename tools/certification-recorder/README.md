# Local browser evidence recorder

This Chrome extension adds browser evidence to the dummy agent's recording checkbox.
It uses the current Chrome profile, including its existing passkeys.
It does not change Visa requests or bypass certificate checks.

## Setup

1. Open `chrome://extensions` in Google Chrome 125 or later.
2. Enable **Developer mode**.
3. Select **Load unpacked**.
4. Select this directory's `extension` folder.
5. Reload `https://localhost:4201/?flow=visa-eu-dummy-agent`.
6. Select **Record Visa and browser evidence** before enrollment.

Use **Server** to select Sandbox or Production before you start a journey.
The default addresses are `https://localhost:4204` for Sandbox and `https://localhost:4201` for Production.
Reload the extension after you update its source or origin list.

Chrome requires debugger permission for cross-origin traffic and frame access.
The extension restricts control to the exact origins in `extension/configuration.js`.
For another local origin, update that file and reload the extension.
The server must also use that origin as `AGENTIC_CERTIFICATION_APP_ORIGIN`.

The checkbox first checks the loaded extension version and capture features.
If this check fails, the demo does not create a recording.
The extension then tests HTTP response bodies, console messages, and delivered messages before it reports that browser capture is ready.
If setup fails after file creation, the demo stops API capture and keeps the failure reason in the manifest.
While recording is selected, the demo blocks journey actions until browser capture is ready.
Use **Retry browser recording** after you correct the setup.
Clear the checkbox to continue without browser evidence.
The screen shows the shared recording ID through the file names.
Clear the checkbox to stop capture and save the final evidence manifest.
New recordings also save a combined HAR, a popup HAR, an iframe HAR, and a readable browser `.txt` log.
The manifest lists these files. Requests with unknown frame identity remain in the combined HAR.
HAR export preserves captured headers and bodies, including requests that move between frame processes.
The screen and manifest show the number of HAR requests with missing data.
HAR export cannot restore traffic that Chrome did not expose.
If Chrome disconnects the browser recorder, API `.txt` capture stays active until you clear the checkbox.
Opening DevTools can disconnect a debugger session. Check recorder status after browser changes.
Chrome can block debugging of a whole tab when another extension adds a restricted iframe.
The recorder keeps the session active and retries until Chrome restores access.
The manifest records the interruption. Traffic during the interruption remains unavailable.
For uninterrupted HAR capture, prevent other extensions from adding frames to the demo and issuer pages.
After you update this recorder, reload the extension and start a new recording.

## Evidence and limits

See [the certification guide](../../docs/visa-eu-certification-agent.md#record-visa-and-browser-evidence) for file formats, scope, and known gaps.
Keep the files private. They contain full sensitive headers and payload data exposed by Chrome.
The recorder reports unavailable data in the manifest and on the screen.
A capture with gaps does not establish complete certification evidence.
Browser logs include console messages, JavaScript exceptions, and Chrome diagnostic records from accessible frames and popup tabs.
Each console or exception record keeps the available execution context, arguments, timestamp, and stack trace.
Object arguments can contain Chrome previews or remote references. The recorder does not copy every property of those objects.
Reload extension version 1.3.0 or later before a new recording. The demo shows the loaded version if the extension is outdated.
The certification flow holds each new popup at a blank page until the recorder confirms attachment.
This step applies to issuer verification, payment authentication, and instruction cancellation.
Other popup flows can start navigation before attachment. Check the manifest for this gap.
Popup tabs already open at recording start are outside the capture. Start recording before you open verification.
If Chrome cannot release the debugger, the recorder reports the failure and keeps its attachment reference for cleanup before the next recording.
The separate merchant browser requires separate capture.
The recorder excludes other configured demo environments, including their HTTP traffic and messages sent from their origins.
Start a separate recording in each environment to collect both sets of evidence.

## Verification

Install the existing browser runner dependencies first:

```sh
npm ci --prefix tools/certification-agent
node tools/certification-agent/node_modules/playwright/cli.js install chromium
node --test server/tests/certification-recording.test.mjs tools/certification-recorder/tests/*.test.mjs
```

Run these commands from the project root.
The browser test uses a temporary Chromium profile and synthetic local origins.
It does not call Visa or submit a payment.
