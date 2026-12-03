# Visa Europe agent setup

Use this guide to prepare the selected Visa v2 flow before a provider sandbox run.
Local simulation does not establish Visa registration, key activation, callback approval, or payment settlement.

## Assign the setup operator

The merchant or agent operator must appoint an integration owner for agent setup.
That owner coordinates Visa onboarding, registration, key activation, callback approval, and the agent input adapter.
The responsible organization and individual must be confirmed outside this demo.
Registration is setup work. The demo does not register an agent for each purchase.

Keep private signing keys in the agent's secure service.
The agent must sign requests and seal instructions outside this application.
Maranui forwards these values. It does not create the agent's signature or inspect the sealed instruction.

## Register the agent and activate its keys

The certification demo has a **Register agent (VARS)** button before the purchase journey.
Use the form to prepare the five required fields and inspect the request preview.
The form does not submit registration requests. It does not support optional keys or metadata.
Submission remains blocked because the environment endpoint and VARS authentication are not verified.
The supplied contract lists only a sandbox server and no authentication scheme.
Existing VIC credentials do not establish VARS access.
The preview does not provide Visa request or response evidence for step 12.

Use the assigned provider environment and access credentials from Visa onboarding.
The supplied contract defines `POST /vars/v1/agents`, with HTTP 201 for successful registration.
Its `AgentCreate` request requires these fields:

| Field | Value to obtain |
|---|---|
| `name` | The agent's name. |
| `domain` | The agent's domain URL, with `http://` or `https://`. |
| `description` | A description of the agent. |
| `contactEmail` | The operator's contact email. |
| `tokenRequestorId` | The assigned token requestor identifier for this integration. |

`agentMetadata` and `keys` are optional registration fields.
Each supplied key requires `keyName`, `algorithm`, and a base64-encoded `publicKey`.
The source accepts PEM or JWK public keys. Never submit a private key.
`expirationDate` is optional; the source specifies a 14-day default when it is absent.
Confirm the required expiration and rotation schedule with the operator.

Keys supplied during registration start deactivated.
The contract also permits a later key through `POST /vars/v1/agents/{agentId}/keys`.
A new key from this operation also starts deactivated.
Activate the selected key through `POST /vars/v1/agents/{agentId}/keys/{keyId}/activate`.
Use the VARS registry identifier in these VARS paths.
Then inspect the agent and its keys through the documented GET operations.
Verify `isActive`, key `status=active`, the key identifier, and its expiration in the selected environment.
A successful registration response alone does not prove that the key is active.

VARS `KeyCreate.algorithm` uses RFC 9421 names, such as `ed25519` and `rsa-pss-sha256`.
VIC `signatureInput.alg` lists `Ed25519`, `RS256`, and `ES256`.
Confirm the applicable algorithm and key mapping with the integration owner.
Do not copy a VARS algorithm string into VIC without that check.

## Keep the identifiers separate

| Identifier | Purpose |
|---|---|
| VARS response `id` | A 64-character registry identifier. Use it for VARS agent and key operations. |
| VIC `client.agent.agentId` | The agent's 11-digit TRID. E3 step 12 links this value to the registration TRID. |
| Maranui agent slug | The configured name that this demo sends as `agent`. Maranui resolves it to the assigned TRID. |

Ask the Maranui configuration owner to map the selected slug to the verified TRID.
A configured slug does not prove registration or active keys.
`11111111111` is the documented open-source agent value. Do not use it to bypass an agent's signature requirement.
The local `synthetic-eu-agent` fixture is only for simulation.

## Configure the merchant and MCP server

Set these nonsecret values for the selected integration:

```dotenv
AGENTIC_VISA_FLOW=v2
AGENTIC_VISA_AGENT=<configured-maranui-agent-slug>
AGENTIC_VISA_EU_CALLBACK_URL=https://<callback-host>/<callback-path>
```

Set `AGENTIC_VISA_FLOW` and `AGENTIC_VISA_AGENT` on the MCP process or hosted MCP function.
The default flow is `v1`. A selected `v2` flow requires an explicit agent slug.
Set `AGENTIC_VISA_EU_CALLBACK_URL` on the Express server or hosted configuration function.
It must be an HTTPS URL without user credentials, a query string, or a fragment.
Configure the deployed callback handler and verify its approved URL with Visa before a provider sandbox run.
Setting the variable does not deploy a callback or establish provider approval.

The selected sandbox callback URL is `https://agentic-nt.visa.sandbox.verygoodsecurity.app/`.
Use the dedicated sandbox callback host.
Set `AGENTIC_VISA_EU_CALLBACK_URL=https://agentic-nt.visa.sandbox.verygoodsecurity.app/` on the merchant server after Visa approves that callback URL.
The local callback configuration permits `https://localhost:4201`. Configure exact merchant origins on the deployed callback handler.
Add another merchant frontend only by its exact HTTPS origin in the deployed `config.js`.
Do not use wildcard origins.

The Europe sample continues through issuer verification, passkey registration, and purchase PAYMENT authentication as separate actions.
The first v2 credential request creates the Visa instruction and retrieves its first credential together.
For manual testing, obtain fresh agent inputs for the scope displayed in the credential step.
Enter only the applicable agent fields. Keep private keys in the agent service.
The sample keeps PAYMENT evidence in memory and excludes it from the displayed agent scope.
An unknown mutation outcome blocks another request until the operator reconciles it.

For local simulation, use the separate mock launcher and its synthetic configuration.
Mock mode rejects the real callback variable and uses `https://localhost:9445` as its callback origin.
Do not combine mock mode with real provider credentials or publishing configuration.

## Supply fresh agent inputs through MCP

When inputs are absent, the selected flow returns `status=awaiting_agent_inputs` and an `agentHandoff` object.
Use the same payment request when you resume the operation.
The handoff identifies `operation`, `agent`, `cardId`, `tokenId`, `intentId`, `consumerId`, and `signatureTag`.
Credential operations also include `purchaseType`, `mandates`, `transaction`, and `encryptedInstructionPayload`.
Confirmation handoffs include the `confirmation` object to report.
The public handoff excludes private keys and PAYMENT ceremony evidence.
The merchant retains that evidence for the matching credential request.

Send this scope to the configured agent through your trusted integration.
The agent must review the exact scope, seal the instruction where required, and produce a fresh signature.
For credential operations, encrypt the supplied `encryptedInstructionPayload` in Visa's field names.
It must describe the same mandates and transaction as the clear request.
The sealed value is a compact JWE using `RSA-OAEP-256` and `A256GCM`.
Use Visa's onboarding public key and its identifier as `kid`.
The instruction encryption key and the agent signing key serve different purposes.

Supply returned values under the exact operation name in MCP `agentInputs`:

| Operation key | Tool | Agent values |
|---|---|---|
| `credential` | `authorize_payment` | `agent`, applicable `agent_signature`, `encrypted_instruction`, and first-consumer inputs when needed. |
| `confirmation` | `authorize_payment` | `agent` and applicable `agent_signature`, with `tag=confirmation-request`. |
| `retrieve` | `get_subsequent_credential` | `agent`, applicable `agent_signature`, and a fresh `encrypted_instruction`. |
| `cancel` | `cancel_authorization` | `agent` and applicable `agent_signature`. Cancellation assurance uses the tool's separate `assuranceData` input. |

For example, resume a first credential operation with agent-generated values:

```json
{
  "paymentRequestId": "<existing-payment-request-id>",
  "agentInputs": {
    "credential": {
      "agent": "<configured-maranui-agent-slug>",
      "agent_signature": {
        "value": "<agent-generated-base64-signature>",
        "input": {
          "alg": "<agreed-vic-algorithm>",
          "tag": "credential-request",
          "key_id": "<active-agent-signing-key-id>",
          "nonce": "<fresh-request-nonce>",
          "created": "<unix-epoch-seconds>",
          "expires": "<unix-epoch-seconds>"
        }
      },
      "encrypted_instruction": "<agent-sealed-compact-jwe>"
    }
  }
}
```

Use a fresh signature for each operation. Do not reuse the credential signature for confirmation.
The source requires signatures when the agent is not the token requestor, and excludes them for open-source agents.
Credential creation and retrieval use `tag=credential-request`.
Use the endpoint-specific confirmation schema even if an example shows another tag.
The supplied contract does not define a cancellation-specific tag; confirm its accepted signature purpose with Visa.

For a new consumer, also supply `consumer_id` and `consumer` under `agentInputs.credential` when applicable.
The consumer object uses `username`, `email` or `mobile_number`, `country_code`, and `language_code`.
Use actual consumer values. The general source requires username and email or mobile for a new consumer.
Retain the returned consumer identifier for later requests.
Do not replace a saved consumer identifier with a new one during an existing flow.

## Configure programmatic adapters

A custom server can pass `getV2Inputs` and `getPaymentOutcome` to `createMcpServer`.
These are JavaScript integration callbacks, not environment variables or additional HTTP endpoints.
The stock stdio and hosted entrypoints do not install a real agent service or PSP adapter.

`getV2Inputs({ operation, paymentRequest, flow, transaction })` must return the applicable agent values from the table above.
The allowed fields are `agent`, `agent_signature`, `encrypted_instruction`, `consumer`, and `consumer_id`.
The returned `agent` must match the configured slug.
Return no value when the agent has not supplied inputs. The flow then returns its public agent handoff.
When installed, this callback supplies inputs instead of the MCP `agentInputs` map.
Treat the callback as a trusted server integration. Do not expose its full `flow` argument as a public response.

`getPaymentOutcome({ paymentRequest, flow })` must obtain the merchant's actual payment result.
Return an object with `transaction_status` set to `APPROVED`, `DECLINED`, or `CANCELLED` only after that result is known.
Return no value when the result is unknown.
Without a configured adapter, the real flow remains `awaiting_payment_outcome` and sends no confirmation.
A usable network credential is not a payment outcome or proof of settlement.
Synthetic mode supplies an explicitly simulated outcome and performs no charge or publication.

The current adapter completes the mandate and instruction after an approved payment.
It keeps the mandate active for a declined or cancelled transaction.
A cancelled transaction differs from a cancelled instruction.
Use subsequent retrieval only for an applicable active instruction. Never reuse a cancelled instruction.
Cancellation assurance requirements remain subject to the supplied schema/prose clarification.

## Recover an interrupted operation

An upstream timeout can leave the mutation outcome unknown.
Inspect the saved operation and reconcile the provider and merchant state before any retry.
Hosted Visa v2 execution uses a persistent claim to prevent another concurrent mutation for the buyer.
An interrupted invocation can leave that claim in place.
The claim has no automatic expiry recovery, including after the separate flow record expires.
The operator must establish the outcome before releasing an interrupted claim or starting another mutation.
This demo does not provide an automatic recovery or claim-release endpoint.

## Source records

The Maranui checkout contains the source records used for this guide:

- `docs/visa/vic-v2-europe-plan.md`, E3 step 12 and “Agent details already supplied”.
- `docs/visa/sep-24-2026/api_reference.json`: `AgentCreate`, `AgentResponse`, `KeyCreate`, `KeyItem`, and `ClientWithAgent`.
- `docs/visa/agentic-user-guide-visa-v2-draft.md`: `encrypted_instruction` and the per-operation agent inputs.

The current demo adapters are [v2-payments.js](../mcp-server/src/v2-payments.js) and [server.js](../mcp-server/src/server.js).
