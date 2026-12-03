# Common integration

## Customer inputs

Obtain the following non-secret integration details:

| Input | Use |
| --- | --- |
| Selected flow | `visa` or `visa-eu`. Confirm the enabled flow with VGS. |
| API environment | Use the customer's VGS API base URL. The sandbox example is `https://sandbox.vgsapi.com`. |
| Authentication | Use the customer's existing server-side Bearer token mechanism. Confirm the required permissions with VGS. |
| Card source | Use an existing stored Visa `card_id` or VGS Collect card capture. |
| Consumer identity | Use one stable `consumer_id` for the same cardholder across cards and operations. |
| Device identity | Keep the enrollment `device_id` for subsequent device operations. |
| Browser integration | Obtain the supported browser module and its version from VGS when passkeys are required. |
| Europe setup | Confirm v2 access, an enabled agent name, callback URL, and the exact checkout origin. |

Use the host and paths supplied for the environment. Do not add an undocumented API prefix.
Use `Authorization: Bearer <access-token>` for authenticated API requests.
Use `Content-Type: application/vnd.api+json` for JSON request bodies.
Wrap request attributes in `{"data":{"type":"...","attributes":{...}}}`.

Create customer OAuth tokens on the backend through the established VGS authentication integration.
Do not place client credentials in browser code. Do not invent token scopes or a token endpoint.
If browser API access is required, confirm the supported token restrictions and origin policy with VGS.
Otherwise, route authenticated requests through the customer's backend.

## Card capture and enrollment

Use the existing VGS Collect flow for card capture. Do not add raw PAN or CVC inputs to the application.
Card capture is a prerequisite; this skill does not configure a new collection product.
Never copy card data or credentials from another environment.

Call `POST /cards/{card_id}/agentic-tokens` with `data.type=agentic_tokens`.
Use `enrollment()` from the bundled request examples.

| Attribute | Use |
| --- | --- |
| `consumer_email` | Supply the actual cardholder email. |
| `consumer_id` | Supply a stable cardholder ID, up to 50 characters. Reuse the returned value. |
| `device_id` | Supply a stable device ID when available. Keep the returned value. |
| `billing_address` | Optional card billing address: `line1`, `line2`, `city`, `state`, `zip`, `country_code`. |

Keep `data.id` as `token_id`. Keep the response attributes, including `consumer_id`, `device_id`, and provisioning information.
Token creation returns `201`. A token ID alone does not prove that verification or enrollment is complete.

## Follow the response

| Response attribute | Next action |
| --- | --- |
| `cardholder_verification=passkey` | Run browser verification. An issuer challenge can occur before the passkey ceremony. |
| `cardholder_verification=otp` | Run the enabled OTP verification path. Do not skip issuer verification. |
| `cardholder_verification=none` | Skip cardholder verification only for this enabled response path. |
| `agentic_enrollment_required=true` | After successful verification, call `POST /agentic-tokens/{token_id}/agentic-enrollments`. |
| `agentic_enrollment_required=false` | Do not add a separate agentic enrollment request. |

For split enrollment, send `data.type=agentic_enrollments` with `consumer_email` and the same `consumer_id`.
Check the successful response's `data.attributes.status` before intent creation.
Do not repeat completed enrollment during each purchase.

If a response selects an unsupported path, report that result. Do not replace it with a successful local state.

## Keep identifiers and currency formats separate

`card_id` identifies the stored card. `token_id` identifies its agentic token.
`intent_id` identifies the spending instruction. A mandate ID identifies one spending rule within it.
Store these identifiers with the authorized customer account. Do not trust an arbitrary browser-supplied association.

Browser authentication uses numeric ISO 4217 codes, such as `978` for EUR and `840` for USD.
Mandates and transaction objects use alphabetic codes, such as `EUR` and `USD`.
Send decimal transaction amounts as strings. Send `decline_threshold.amount` as a JSON number.
Keep the displayed merchant, amount, currency, and approved scope consistent with the submitted purchase.

## Payment credentials and outcomes

Check credential status and actual credential fields before payment.
Require the network token, cryptogram value, cryptogram type, and any expiry fields required by the processor.
Honor a returned cryptogram expiration time. Do not invent an expiration when the response omits it.
Check the processor's support for the returned credential type and optional authentication fields.
An optional `eci` field is not guaranteed in every response.

Send the credential through the customer's protected processor integration.
Report the actual processor outcome in the transaction confirmation.
A confirmation API success records the report. It does not prove payment authorization or settlement.

For requested token deletion, use `DELETE /cards/{card_id}/agentic-tokens/{token_id}` without a body.
A successful response uses `200` and `data.attributes.status=deleted`.
Token deletion does not delete the stored card. Intent cancellation and token deletion are separate operations.
