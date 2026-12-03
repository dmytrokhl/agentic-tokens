# Visa Europe

Use this reference for `visa-eu`, which combines Europe browser verification with the v2 credential API.
Read `common.md` and `browser.md` first.
Confirm that VGS has enabled the preview interfaces for the customer's vault.
Do not move an existing v1 intent to v2 paths.

## Enroll and verify

Enroll through `POST /cards/{card_id}/agentic-tokens` with a tenant configured for Europe enrollment.
Keep the returned token, consumer, device, and verification fields.
Follow the returned cardholder verification requirement.
`agentic_enrollment_required=false` means no separate agentic enrollment request is required.
It does not mean cardholder verification is complete.

Use Europe browser preparation for an enabled passkey path.
A new device can require issuer 3DS and passkey registration.
An existing passkey can proceed to payment authentication without registration.
Visa selects the challenge. Do not force a particular issuer result.
Registration completes device preparation. Obtain PAYMENT evidence separately before the first purchase credential.

## Customer agent inputs

Obtain the enabled `agent` name from VGS. Send the same name for all operations on an intent.
Send the short name, not a network agent identifier.

| Field | Customer action |
| --- | --- |
| `agent` | Supply the enabled name on credential, confirmation, and cancellation calls. |
| `agent_signature` | Optional API input. Use a fresh agent-produced signature if the agreed integration requires it. |
| `encrypted_instruction` | Supply a fresh agent-produced sealed instruction for each credential call unless VGS confirms omission is supported. |
| `consumer` | Supply the cardholder profile on first v2 use. |
| `consumer_id` | Reuse the identity from enrollment. |

An agent signature contains `value` and `input`.
The input fields are `alg`, `tag`, `key_id`, `nonce`, `created`, and `expires`.
Use tag `credential-request` for credential calls and `confirmation-request` for confirmations.
Use string Unix epoch seconds for `created` and `expires`.
The `open-source` agent does not accept `agent_signature`.
Do not reuse a credential signature for a confirmation.
Confirm signing and encryption details against the agent's approved integration contract.
Never request private keys in chat or embed them in this package.
Do not generate sample signatures or sealed instructions and present them as valid evidence.

On first use, `consumer` requires `username`, two-letter `country_code`, and two-letter `language_code`.
Supply `email` or `mobile_number` when available.
The optional `device_context` object requires `ip_address`, `application_name`, `device_type`, `device_brand`, and `user_agent` when supplied.
Use current values. Do not copy device data from a demo.

## API paths

Use `/agentic-tokens/v2/cards/{card_id}/{token_id}` as the prefix below.

| Operation | Method and suffix | Request type | Success |
| --- | --- | --- | --- |
| Create intent and first credential | `POST /cryptograms` | `cryptograms` | `201` |
| Get another credential | `POST /intents/{intent_id}/cryptograms` | `cryptograms` | `201` |
| Report payment outcome | `POST /intents/{intent_id}/confirmations` | `confirmations` | `201` |
| Cancel intent | `DELETE /intents/{intent_id}` | `intents` | `204`, no body |

The unversioned card-scoped cryptogram route does not serve Visa.
Do not combine these v2 paths with standard Visa intent lifecycle paths.

## First credential

Use `europeCredential()` from the request examples.
Send `agent`, `purchase_type`, `consumer_id`, `mandates`, and `transaction`.
Include fresh PAYMENT `assurance_data` unless VGS has enabled a waiver for this path.
Use `PURCHASE_HITL`, `PURCHASE_AUTONOMOUS`, or `PURCHASE_RECURRING` for `purchase_type`.
For `PURCHASE_RECURRING`, include a mandate with `recurring_frequency`: `WEEKLY`, `MONTHLY`, or `YEARLY`.

Supply 1–10 mandates with unique `mandate_id` values, each up to 50 characters.
Each mandate requires `decline_threshold` and a future ISO 8601 `effective_until`.
Optional fields include `quantity`, `merchant_category`, and `preferred_merchant_name`.
These v2 mandates do not use the standard flow's required description and MCC fields.

The `transaction` requires:

- `mandate_id`, matching a submitted mandate.
- A new `transaction_reference_id` for this transaction.
- `merchant_name`, up to 40 characters, and `merchant_url`.
- `transaction_amount` with decimal-string `transaction_amount` and alphabetic `transaction_currency_code`.

Choose the credential format supported by the processor.
`dynamic_data_type=DAVV` is the default. `TAVV` is the alternative.
Do not use the name `DTVV` on this Visa endpoint.

## Read the response before payment

Store `data.attributes.intent_id` even when a usable credential is unavailable.
Keep `data.id` as the returned transaction reference and keep `consumer_id` when returned.

| Credential status | Action |
| --- | --- |
| `COMPLETED` | Check the actual credential fields. Send a usable credential to the processor. |
| `CRYPTOGRAM_UNAVAILABLE` | Do not pay. Keep `intent_id` and use the further-credential endpoint. |

Both statuses can return HTTP `201`.
The credential status does not describe the intent lifecycle or processor authorization.
Network token metadata and cryptogram expiry can be absent.
Do not repeat the first-credential call to recover a missing cryptogram. That call creates another intent.

## Further credentials

Use `europeFurtherCredential()` with the existing `intent_id`.
Keep the same `agent` and approved mandates.
Use a new transaction reference and fresh sealed instruction or the confirmed omission path.
Send the original `mandates` when the confirmed omission path requires them.
This request does not change the intent's approved scope.
Handle `CRYPTOGRAM_UNAVAILABLE` without a processor call.
Do not repeat a request whose network outcome is unknown.

## Confirmation and cancellation

Use `europeConfirmation()` after the actual processor outcome.
Each `confirmation_data` entry requires `transaction_reference_id`, `mandate_id`, `mandate_status`, `transaction_status`, `transaction_timestamp`, and `transaction_amount`.
Use the reference associated with the issued credential.
Use `ACTIVE` or `COMPLETED` for `mandate_status`.
Use `APPROVED`, `DECLINED`, or `CANCELLED` for `transaction_status`.
Send a string of Unix epoch seconds for `transaction_timestamp`.
Optional fields include merchant details, `shipping_address`, and `encrypted_purchase_data`.

Set `instruction_completed=true` only when the intent is finished.
Omit it or send `false` when the intent must remain available for further purchases.
A successful confirmation returns `intent_id` without a `status` attribute.
Record the accepted confirmation. Do not infer a lifecycle status or resend the confirmation because `status` is absent.

Before cancellation, report the outcome of every issued credential.
Use `europeCancel()` with the same `agent` and fresh required cardholder evidence.
Do not cancel an intent already completed through confirmation.
Cancellation prevents further issuance. Previously issued credentials can remain valid.
Do not treat cancellation as a refund or payment reversal.

There is no v2 update operation.
To change the approved scope, cancel the active intent and create a new intent with fresh approval.
