---
name: vgs-agentic-tokens
description: Integrate VGS Agentic Tokens into customer applications for Visa and Visa Europe (visa-eu). Use for card enrollment, cardholder verification, passkeys, issuer challenges, mandates, cryptograms, transaction confirmations, and cancellation through the customer API.
---

# VGS Agentic Tokens

Help customers implement the `visa` and `visa-eu` integration flows in their applications.
These are integration labels. Do not send them as API field values.

## Scope

Use only customer API operations and browser verification interfaces for this integration.
Do not configure VGS infrastructure, provider accounts, network keys, or service deployments.
Do not extend this skill to other card networks or general VGS onboarding.
Preserve the customer's application structure and existing card capture and authentication.

The Europe flow uses preview v2 interfaces. Confirm availability for the customer's vault before implementation.
This package describes the customer interface reviewed on 12 November 2026.
Confirm differences against the API contract supplied for the customer's environment.
If sources disagree, identify the affected operation before implementation. Do not guess a field or browser capability.

## Select the flow

1. Inspect the customer's existing integration and requested outcome.
2. Identify the selected flow, environment, application stack, card source, and enabled verification method.
3. Read [Common integration](references/common.md).
4. For `visa`, read [Visa](references/visa.md).
5. For `visa-eu`, read [Visa Europe](references/visa-eu.md).
6. For passkeys or issuer browser challenges, also read [Browser verification](references/browser.md).
7. For failures, read [Troubleshooting](references/troubleshooting.md).

Ask only for missing details that affect implementation. Never ask for credentials in chat.
Do not select Europe from the cardholder's country alone. Confirm the enabled API flow with the customer.
Branch on enrollment response fields for verification. A requested flow does not override those fields.

## Implement

- Start with an existing stored `card_id` or the customer's VGS Collect integration.
- Keep long-lived credentials on the backend. Use the customer's existing authorized token mechanism.
- Preserve `card_id`, `token_id`, `consumer_id`, `device_id`, `intent_id`, mandate IDs, and transaction references as applicable.
- Keep card, token, consumer, and intent associations in the customer's application.
- Obtain actual verification evidence. Never manufacture an OTP, passkey result, signature, or encrypted instruction.
- Use [Request body examples](assets/request-bodies.mjs) when constructing API requests.
  These functions create request bodies only. They make no network requests and contain no credentials.
- Keep payment credentials on the protected payment path. Do not put them in browser storage, logs, or support reports.
- Process payment through the customer's processor. Credential issuance and confirmation do not process a charge.
- Stop automatic retries when a mutation has an unknown outcome. Reconcile the result before another attempt.

## Verify and report

Check the selected flow's enrollment, required verification, credential issuance, processor handoff, confirmation, and requested lifecycle operations.
Test declines, user cancellation, missing credentials, and interrupted requests where applicable.
For Europe, check both new passkey registration and an existing passkey when those paths are in scope.
Verify that registration alone cannot release a purchase credential.
Check that an unavailable cryptogram cannot reach the processor.
Check that a confirmation response without `status` is accepted.

Report implemented behavior, local checks, real sandbox checks, and remaining blockers separately.
Do not claim issuer acceptance, payment authorization, capture, settlement, or Visa certification without evidence for that result.
