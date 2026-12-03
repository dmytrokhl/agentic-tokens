# Browser verification

Use the browser module and version supplied for the customer's integration.
Do not assume an npm package or CDN URL exists from a demo import.
The `VgsAgenticAuth` interface below refers to the supplied `vgs-agentic-auth.js` module.
Confirm that the customer's version supports each required option and session method.
Do not replace the module with code that copies demo credentials or browser keys.

## Standard Visa session

Construct `VgsAgenticAuth` with `tokenId`, `environment`, `consumerEmail`, and the supported browser `accessToken`.
Use `environment=sandbox` for the sandbox flow.
Pass the actual `authenticationAmount`, numeric `currencyCode`, and `merchantName`.

1. Call `flow.startSession(container)`.
2. If `session.needsOtp`, offer supported entries from `session.otpMethods`.
3. Call `session.requestOtp(selectedMethod)` before the cardholder enters the delivered code.
4. Call `session.submitOtp(code)`.
5. If `session.needsPasskey`, show `session.iframe` for the cardholder ceremony.
6. Call `session.authenticate()` and pass its returned assurance array to the customer's backend.
7. Call `session.destroy()` in cleanup, including cancellation and error paths.

Do not skip OTP delivery or submit an invented code.
An enabled passkey waiver can return an empty array. It does not permit the application to waive verification itself.

## Europe preparation

Use a customer module version that supports `preparationMode=vic-v2-europe`.
Supply these options in addition to the standard identity and access options:

| Option | Value |
| --- | --- |
| `authenticationAmount` | Current amount in major currency units, as a string. |
| `currencyCode` | Three-digit numeric currency code, such as `978` for EUR. |
| `merchantName` | Actual merchant name, as readable text. |
| `merchantUrl` | Actual HTTPS merchant application URL. |
| `consumerLocale` | Locale such as `en_GB`. |
| `callbackUrl` | VGS-approved HTTPS 3DS return URL. |
| `clientRefId` | Unique reference for this verification attempt. |
| `checkoutContext` | Application snapshot identifying the current approved purchase scope. |
| `getCheckoutContext` | Function that returns the current snapshot for comparison. |
| `startDeviceBinding` | Optional explicit new-binding request. Do not enable it for every purchase. |

Keep the token, cardholder, merchant, amount, currency, and mandate scope fixed during an attempt.
If that context changes, destroy the session and obtain approval for the new context.
Do not enforce an assumed eight-minute secure-token expiry. Confirm renewal behavior with VGS for the customer's module version.

After `startSession()`, use the returned `preparationState` to offer the next supported action:

| State | User action and expected result |
| --- | --- |
| `web_challenge_pending` | Start issuer verification from a user action. Successful continuation returns `registration_ready`. |
| `registration_ready` | Run passkey registration. A combined purchase session then returns `awaiting_payment`. |
| `authentication_ready` or `awaiting_payment` | Run payment authentication from a user action. Success returns PAYMENT assurance data. |
| Unsupported challenge or context | Stop the attempt and report the unsupported response. |

Use `session.authenticate()` for each supported continuation.
Call the next interactive step from a new user action when a popup is required.
Do not run all continuations in a loop after one click. Browser popup restrictions can prevent the next step.
Handle popup blocking, popup closure, decline, cancellation, timeout, and unexpected messages as unsuccessful verification.
Do not convert a pending-state object into `assurance_data`.

A supported registration-only session can end after registration.
Confirm that the supplied module supports that mode before using it.
Its completion does not provide PAYMENT evidence for a purchase.

For PAYMENT evidence, require the successful ceremony's FIDO assertion, identifier, and device-fingerprint session ID.
Pass the module's assurance array unchanged. The Europe form includes `verificationEntity=10` and `verificationMethod=23`.
Never reuse registration evidence as PAYMENT evidence.

## Direct browser and API integration

Use this contract when the customer integrates the supported Visa browser interface without the helper module.
Obtain the approved browser origin, public browser client identifier, and application identifier from VGS.
These identifiers are not backend credentials. Do not substitute provider server keys.

1. Initialize the approved Visa auth iframe.
2. Accept `AUTH_READY` only from that frame and its exact origin. Keep its `requestID`.
3. Send `CREATE_AUTH_SESSION` with the required version, content type, and public client details.
4. Require a successful `AUTH_SESSION_CREATED` result. Keep `sessionContext`, `browserData`, and `dfpSessionID`.
5. Call `POST /agentic-tokens/{token_id}/device-attestations` with `data.type=device_attestations`.
6. Send the actual `browserData`, `sessionContext`, `client_ref_id`, and `consumer_email`.
7. For Europe, add `preparation=true`, merchant name, merchant URL, and current locale.
8. For `AUTHENTICATE/PAYMENT`, also send `authentication_amount` and numeric `currency_code`.

Use `deviceAttestation()` from the request examples for the request body.
Preparation returns options; it does not perform a browser ceremony.
For a supported WEB challenge, use the callback procedure below.
For an OTP challenge, retain the same browser session for OTP submission.

After approved WEB verification, repeat the device-attestation request with:

```json
{
  "preparation": true,
  "continuation": "web_challenge",
  "auth_type": "REGISTER",
  "reason_code": "DEVICE_BINDING"
}
```

Merge these attributes with the same attempt's required identity, merchant, browser, and session attributes.
If the callback supplies `stepupauthcode`, pass it as `issuer_auth_code`.
Do not require a code when an approved browser result supplies none.
Require registration options from the authenticated continuation before registration.

Send `AUTHENTICATE` to the approved browser surface with its `requestID` and returned `authenticationContext`.
Require `AUTH_COMPLETE` with `result=COMPLETE`.
After registration in a purchase session, request payment options using:

```json
{
  "preparation": true,
  "continuation": "registration_complete",
  "auth_type": "AUTHENTICATE",
  "reason_code": "PAYMENT"
}
```

Retain the same required context. Run the separate payment ceremony with the returned authentication context.
For a payment popup, obtain its own `AUTH_READY` and `requestID` before the command.
Accept completion only from the expected window, origin, and request ID.
Reject failure, cancellation, unsupported, or incomplete results.

Build `assurance_data` only from actual successful PAYMENT output:

```js
const assuranceData = [{
  methodResults: {
    identifier: paymentResult.assuranceData.identifier,
    dfpSessionId: sessionResult.dfpSessionID,
    fidoAssertionData: { code: paymentResult.assuranceData.fidoBlob },
  },
  verificationType: "DEVICE",
  verificationResults: "01",
  verificationMethod: "23",
  verificationEntity: "10",
  verificationTimestamp: String(Math.floor(Date.now() / 1000)),
}];
```

Validate the required output fields before this transformation.
For standard Visa, use its supported module transformation; the Europe-only entity field is not a substitute for it.
Close the auth session and remove the browser surfaces and event listeners after completion or cancellation.

## Europe 3DS callback

The sandbox return URL is `https://sandbox.vgsapi.com/agentic-public/visa/3ds-callback/`.
Confirm callback availability and the exact permitted checkout origin with VGS before browser testing.
An origin includes the scheme, host, and non-default port. Do not use a wildcard or a URL path.

For a returned `APP-TO-APP` challenge with `platformType=WEB`:

1. Create a new `attempt_id` with 16–128 letters, digits, underscores, or hyphens.
2. Add `attempt_id` and the checkout's exact `frontend_origin` to the callback URL.
3. Put that full URL in the returned challenge URL's `wpcallback` parameter.
4. Open the HTTPS challenge URL in a popup from a user action.
5. Keep the popup reference and listen for `vgs:3ds-result`.
6. Check the callback origin, popup source window, attempt ID, and result.

The GET callback message contains `type`, `attempt_id`, `stepupresponse`, and optional `stepupauthcode`.
Handle `approved`, `declined`, and `failure` explicitly.
Do not POST a JSON result to the hosted callback page.
A successful message starts authenticated continuation. It does not prove completed registration or purchase approval.
Do not log callback query strings or issuer authentication codes.
