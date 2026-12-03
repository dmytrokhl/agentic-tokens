# Visa

Use this reference for the standard intent-based Visa flow.
Read `common.md` first. Read `browser.md` when the response requires a passkey.

## Operation sequence

| Step | Method and path | Request type |
| --- | --- | --- |
| Enroll token | `POST /cards/{card_id}/agentic-tokens` | `agentic_tokens` |
| Verify cardholder | Use the enrollment response and the paths below. | Depends on verification. |
| Complete split enrollment, if required | `POST /agentic-tokens/{token_id}/agentic-enrollments` | `agentic_enrollments` |
| Create intent | `POST /agentic-tokens/{token_id}/intents` | `intents` |
| Get credential | `POST /agentic-tokens/{token_id}/intents/{intent_id}/cryptograms` | `cryptograms` |
| Report processor outcome | `POST /agentic-tokens/{token_id}/intents/{intent_id}/confirmations` | `confirmations` |
| Update approved scope | `PUT /agentic-tokens/{token_id}/intents/{intent_id}` | `intents` |
| Cancel intent | `DELETE /agentic-tokens/{token_id}/intents/{intent_id}` | `intents` |

## Verification

For `cardholder_verification=passkey`, obtain `assurance_data` through the supported browser module.
Pass the resulting array to intent creation without changes.
Handle any OTP challenge before the passkey ceremony.

For the enabled iframe-free OTP path:

1. Generate a unique `client_ref_id`. Use up to 64 letters, digits, dots, underscores, colons, or hyphens.
2. Call `GET /agentic-tokens/{token_id}/step-up-options?client_ref_id={client_ref_id}`.
3. Offer the supported `stepUpRequest` methods returned by the API.
4. Call `POST /agentic-tokens/{token_id}/otp/{identifier}` with `data.type=otp_methods` and `attributes.client_ref_id`.
5. Ask the cardholder for the delivered code.
6. Call `POST /agentic-tokens/{token_id}/otp` with `data.type=otp_submissions`.
7. Send `otp`, the same `client_ref_id`, and `consumer_email`.
8. For this iframe-free path, send empty objects for `session_context` and `browser_data`.
9. After successful verification, complete split enrollment if the enrollment response requires it.

Use `chooseOtp()` and `submitOtp()` from the request examples.
Do not use empty browser context for a passkey session. That session requires the actual iframe context.
For an enabled passkey waiver, omit `assurance_data`. Do not generate a waiver in the application.

## Create an intent

Use `visaIntent()` from the request examples.

Supply `consumer_prompt`, `consumer_id`, and `mandates`.
The prompt describes the spending scope that the cardholder approved.
For the passkey path, include the actual `assurance_data` from the browser.

Each standard Visa mandate requires these fields:

| Field | Value |
| --- | --- |
| `description` | Description of the spending rule. |
| `merchant_category` | Merchant category name. |
| `preferred_merchant_name` | Approved merchant name. |
| `merchant_category_code` | Merchant category code. |
| `decline_threshold` | `{amount, currency_code}`. |
| `quantity` | Permitted transaction count. |
| `effective_until` | Future ISO 8601 datetime. |
| `mandate_id` | Optional customer ID. Keep the ID returned by intent creation. |

Keep response `data.id` as `intent_id` and keep the returned mandate IDs.
Do not add an undocumented intent-approval endpoint.
An intent response status is not a processor authorization result.

## Get a credential and report the payment

Use `visaCredential()` with `transaction_data`, an array of purchase objects.
Each example transaction supplies `merchant_name`, `merchant_url`, `merchant_country_code`, and `transaction_amount`.
The amount object contains decimal-string `transaction_amount` and alphabetic `transaction_currency_code`.

Check the response for a usable credential before processor handoff.
Keep the returned transaction reference (`data.id`) with the payment record.
Keep the cryptogram identifier when supplied.

After the processor returns an outcome, use `visaConfirmation()`.
The standard confirmation uses nested `confirmation_data[].payment_confirmation_data`.
Include `transaction_status`, `transaction_timestamp`, `transaction_type`, and `transaction_amount` in that object.
Use a string of Unix epoch seconds for `transaction_timestamp`.
Supported transaction statuses include `APPROVED`, `DECLINED`, `PENDING`, `ERROR`, and `CANCELLED`.
Use the actual payment operation for `transaction_type`, such as `PURCHASE` or `AUTHORIZATION`.
Optional order and shipping details belong in `order_data` and `shipping_data` beside `payment_confirmation_data`.

## Update or cancel

For an update, send the complete intended mandate set and the updated `consumer_prompt`.
Keep `consumer_id` consistent. Use fresh cardholder evidence when the passkey path requires it.
Use the intent request body shape with the `PUT` method.

For cancellation, use `visaCancel()` with fresh `assurance_data` for the passkey path.
For an enabled waiver path, omit that field.
A successful cancellation returns `204` without a response body. Do not parse it as JSON.
