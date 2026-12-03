# Troubleshooting

Capture the operation, HTTP status, error code, and non-secret correlation identifiers.
Agentic errors use this shape:

```json
{
  "error": "validation_error",
  "detail": "Request validation failed.",
  "meta": {
    "observability": {
      "trace_id": "example-trace-id",
      "vault_id": "example-vault-id"
    }
  }
}
```

Successful API responses also include `meta.observability`.
Keep `network_correlation_id` when supplied. It can be absent.
Authentication or gateway failures can have a different response format.

| Result | Customer action |
| --- | --- |
| `401` or `403` | Check token validity, permissions, target vault, environment, and product enablement. Do not request server keys. |
| `422 validation_error` | Check the JSON envelope, field names, required evidence, currency format, and enabled flow. |
| `422 unknown_agent` | Use an agent name enabled by VGS. Do not substitute a network identifier. |
| `422 unsupported_network` | Check the stored card and selected Visa endpoint. |
| `vts_upstream_error` or `vic_upstream_error` | Keep the trace and network correlation identifiers. Report the affected operation to VGS. |
| `409` during lifecycle operations | Check prior confirmations, intent completion, cancellation, and approved scope before another request. |
| `500 configuration_error` or `encryption_error` | Contact VGS with non-secret correlation details. Do not alter provider credentials. |
| `201 CRYPTOGRAM_UNAVAILABLE` | Keep the existing intent ID. Use the v2 further-credential path with a new transaction reference. |
| `204` on cancellation | Record successful cancellation without JSON parsing. |
| Confirmation has no `status` | Accept the documented success. Keep the returned intent ID. |
| Popup or callback fails | Check HTTPS, exact origins, popup source, attempt ID, opener availability, and user activation. |

Do not retry a state-changing request automatically after a timeout, disconnected response, malformed success, or ambiguous server error.
The network can complete an operation before the response is lost.
Keep the original identifiers and reconcile the operation through the customer's records or VGS support.
Do not invent an idempotency header or an intent-status endpoint.
Allow another mutation only after its safety is established.

For support, share the selected flow, operation, timestamp, HTTP status, trace ID, and available network correlation ID.
Exclude access tokens, OTPs, session tokens, assurance blobs, signatures, sealed instructions, payment credentials, and cardholder data.
Do not copy raw network exchanges or browser event dumps into an issue.

Local checks validate application behavior only.
Only actual sandbox runs can establish the observed issuer and provider responses.
Neither result establishes production availability, certification, or settlement.
