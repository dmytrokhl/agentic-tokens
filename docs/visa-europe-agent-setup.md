# Visa Europe setup

Use a sandbox vault configured for the Visa v2 Europe flow.
The demo uses the credentials from `.env` and collects card details with VGS Collect.
Use an API version that includes [Maranui PR #782](https://github.com/verygoodsecurity/maranui/pull/782).
The API operator must enable `visa_eu_browser_flow: true` for the dedicated EU tenant.
Keep this setting disabled for existing non-EU tenants.

Save the enrollment response’s `client_ref_id` with the token. Pass it as `clientRefId` to the existing SDK constructor for each verification, including returning buyers.
Do not send a preparation selector in SDK initialization or API requests.
Registration and PAYMENT authentication remain separate steps.

## Configuration

For Visa v2 MCP payments, add these values to the MCP environment:

```dotenv
AGENTIC_VISA_FLOW=v2
AGENTIC_VISA_AGENT=your_agent_slug
```

Use the agent slug configured for your API integration.
Keep signing keys in your agent service.

For popup verification, use a callback URL approved for your Visa integration:

```dotenv
AGENTIC_VISA_EU_CALLBACK_URL=https://your-app.example/visa-3ds-callback.html
```

Set this value on the demo server.
The default callback page is `/visa-3ds-callback.html` on the demo's HTTPS origin.
If you host it separately, add the exact frontend origin to `client-react/src/callback/config.js`.

## Demo flow

Select **Visa EU 3DS** in the card selector.
Complete enrollment and the verification steps requested by Visa.
Card setup uses **Agent Example** and `https://agent.example.com` as its application identity.
Bank verification uses an iframe by default; select **Popup** for a separate window.

Create the purchase request with the seller's details, then complete **Purchase Verification**.
Supply fresh agent inputs for the displayed purchase in **Get Payment Credential**.
The first credential request also creates the Visa instruction.
Report the transaction outcome in **Confirm Transaction**.
This report does not submit a payment or establish settlement.

## Separate EU vault

The EU flow uses the existing demo credentials by default.
To use another vault, set all three credential fields:

```dotenv
VGS_EU_CLIENT_ID=your_eu_client_id
VGS_EU_CLIENT_SECRET=your_eu_client_secret
VGS_EU_VAULT_ID=your_eu_vault_id
```

Set `VGS_EU_API_URL` or `VGS_EU_VAULT_ENV` if they differ from the default settings.
Visa v2 MCP requests and their browser pages use the EU credentials.
Other card selections and the default MCP flow continue to use the default credentials.

## MCP payments

Call `authorize_payment` with the same `paymentRequestId` as you complete each browser step.
When agent inputs are required, the tool returns `status: awaiting_agent_inputs` and an `agentHandoff` object.
Send the displayed purchase scope to your agent service.
Resume the request with the returned values under the matching `agentInputs` operation:

| Operation | Agent inputs |
|---|---|
| `credential` | Agent, encrypted instruction, and consumer details when required |
| `confirmation` | Agent and applicable confirmation signature |
| `retrieve` | Agent and a fresh encrypted instruction |
| `cancel` | Agent and applicable cancellation signature |

Include `agent_signature` when required by your integration.
Use fresh inputs for each operation and keep private keys outside the demo.

A custom MCP server can provide `getV2Inputs` and `getPaymentOutcome` callbacks to `createMcpServer`.
The first supplies agent inputs. The second supplies the merchant's payment result.
Without a payment-result adapter, the request remains `awaiting_payment_outcome` and sends no confirmation.

If a request times out, check the provider and merchant result before you retry.
An unknown outcome can leave the operation blocked to prevent a duplicate request.
