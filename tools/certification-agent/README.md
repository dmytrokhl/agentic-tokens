# Local certification browser

This module prepares the selected Fortress Defense checkout in a separate Chrome window.
`prepare()` stops before card data or personal data entry.
`pay()` can make one payment attempt after credential checks.

## Setup

Install Node.js 20 or later and Google Chrome on the local computer.
Run these commands in this directory:

```sh
npm install
npm run check
npm test
```

## Server integration

Import `createCertificationRunner` from `runner.js` in the local server.
Create one runner for each local browser session.

```js
import { createCertificationRunner } from './tools/certification-agent/runner.js'
import { certificationPurchase } from './server/certification-purchase.js'

const runner = createCertificationRunner({ purchase: certificationPurchase('50.00') })
const result = await runner.prepare()
console.log(result.phase)
await runner.close()
```

`checkBrowser()` opens a blank runner-owned Chrome window.
The browser uses a temporary profile. It does not connect to your regular Chrome browser.
`prepare()` reuses that window after payment approval and credential issuance.
Choose the amount before you start the demo journey.
The demo offers EUR 25 (Basic), EUR 50 (Professional), and EUR 300 (Ultimate).
The selected amount sets the Visa purchase amount and the Cleverbridge checkout cart.
The amount stays fixed during the journey. Start a new order to select another amount.
The runner opens the selected Cleverbridge checkout and selects EUR.
The catalog lists an annual subscription that renews automatically.
Call `prepare()` only after user payment approval and credential issuance.
It selects Credit card and checks the selected product, quantity, currency, and total.
It returns a status object with `phase`, `merchantUrl`, and `paymentSubmitted`.
On success, `phase` is `ready` and `blocker` is `credential_compatibility_required`.
The success result includes the amount, currency, product name, subscription terms, payment method, and displayed total text.
`ready` describes the checkout form only.
It does not establish credential compatibility or Visa acceptance.

If the form changes or a check fails, `phase` is `blocked`.
Inspect the visible browser for the cause.
Call `close()` before another attempt.
`status()` returns the current status without browser access.
`close()` closes the runner-owned browser.
It leaves your regular Chrome windows and tabs open.
Wait for the current operation to finish before you call `close()`.

Call `pay({ credential, donor, transactionReferenceId })` only after the user authorizes the purchase.
Use this input structure:

```js
{
  credential: {
    status: 'COMPLETED',
    network_token: '<network token>',
    exp_month: '12',
    exp_year: '2028',
    cryptogram: { type: 'DAVV', value: '<three digits>' },
  },
  donor: { firstName: '<first name>', lastName: '<last name>', email: '<email>', country: 'DE', postalCode: '<postal code>' },
  transactionReferenceId: '<Visa transaction reference>',
}
```

The runner rejects other cryptogram types.
It rejects expired credentials when `cryptogram.expires_at` is present.
It has no original-card fallback.
It fills the Cleverbridge card fields and billing details.
It supplies the postal code only when the checkout shows that field.
It checks the card fields before the payment button click.
If the country requires a review page, it selects **Next** and checks the masked token and expiry.
It checks one selected subscription and the total again before the **Buy now** click.
This credential check does not establish Cleverbridge or Visa acceptance.

The runner does not save a persistent payment lock or require an earlier result before a new demo journey.
Each journey uses a fresh runner after the previous runner starts submission.
The previous checkout tab stays open for inspection.
Each runner permits one payment button click.

The payment result uses `phase: 'rejected'` if the visible payment-field error appears after the click.
Otherwise, it uses `phase: 'submitted'` when the button click completes.
This phase does not establish payment success.
If the result is uncertain after submission starts, the phase is `unknown`.
`paymentAttempted` is `true` immediately before the payment button click.
Other payment failures use `blocked`.
`outcomeVerified` remains `false` for all payment results.
Check the merchant receipt before you report the payment result to Visa.

Set `AGENTIC_CERTIFICATION_APP_ORIGIN` to the exact demo origin.
Keep Collect and the Visa ceremonies in your regular browser.
The runner launches Chrome for checkout without a remote debugging setting in your browser.
Use `show()` to bring the existing checkout tab to the front without another payment attempt.
The module does not change the user agent or TLS certificate checks.
It does not record card data, browser traces, screenshots, or page bodies.
Protect the local server routes from remote access.

## Verification limits

Focused tests cover credential validation, checkout checks, retry prevention, review navigation, and browser startup with mocked browser controls.
Browser inspection verified the Basic product, EUR 25 total, and Cleverbridge card-field selectors.
Inspection with public test data reached the German review page without a payment submission.
The runner accepts only a three-digit DAVV for the CVC field.
Merchant acceptance of a Visa-issued credential remains unverified.
