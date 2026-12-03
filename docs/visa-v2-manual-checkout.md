# Visa v2 manual production checkout

This local test uses the existing production credentials, live vault, and local Maranui API.
It requests a payment credential for one USD 25.00 Cleverbridge purchase.
It does not submit the merchant payment.

1. Open <https://localhost:4201/?flow=visa-v2-manual>.
2. Enter your US Visa card in the Collect fields. Click **Create Card**.
3. Enter your actual consumer email. Click **Enroll**.
4. Complete the verification steps that enrollment selects.
5. If Visa requests OTP, select an offered method. Click **Send OTP**, then enter and submit the received code.
6. If Visa requires a passkey, complete the browser ceremony.
7. Enter your consumer username and actual consumer country. Card issuance country does not determine the consumer country.
8. Click **Get USD 25 token + DAVV**.
9. Open the Cleverbridge checkout link. Check that the total is USD 25.00.
10. Enter the returned network token number and token expiry. Enter the three-digit DAVV in the CVC field.
11. Complete one merchant payment attempt. Check the merchant result.
12. Select the observed result in **Report the manual checkout result**. Confirm the checkbox, then click **Report outcome to Visa**.

If you do not use the credential, report **CANCELLED / unused**.
Use **Start Over** for a separate test after you resolve the previous attempt.
If an operation outcome is unknown, check the local API evidence before another request.

The flow creates the instruction and first credential in one v2 request.
The production API must have instruction encryption configured.
The local demo requires HTTPS and developer live testing. It sends browser verification and OTP requests through the same local API.
The vault policy and Visa responses select verification. A US card does not itself select OTP or waive passkey verification.

The returned token number and DAVV appear in this browser session for manual entry.
The page does not store them in browser storage or add them to the activity log.
Credential issuance and a successful confirmation report do not prove merchant authorization, capture, or settlement.
