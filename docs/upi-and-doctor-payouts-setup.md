# Medlive UPI payments and doctor payouts

This setup is for the Medlive Doctor Supabase project. Never place the Doctor service-role key, UPI admin token or payout admin token in either mobile app, the workspace .env file, GitHub, or an APK.

## Payment behaviour

- Standard patient consultation: ₹200 upfront by UPI QR.
- Patient scans the QR in a UPI app and pays exactly ₹200.
- The patient returns to Medlive and submits the UTR from the UPI receipt.
- The request remains in payment verification. A UTR submission is not proof that money reached the Medlive account.
- An authorised Medlive operator checks the actual bank/UPI credit, approves or rejects the payment, and only an approved payment starts doctor matching.
- Matching offers one doctor at a time. Each offer expires after 10 seconds. A decline or timeout moves to the next eligible doctor.
- Emergency consultation can proceed without upfront payment. Its ₹200 is deferred until after care, then the patient can submit a UPI payment in Activity.
- Standard pricing is stored in integer paise: ₹200 patient price, ₹190 gross doctor entitlement and ₹10 platform fee.

The current implementation is manual UPI verification. It does not automatically verify a UTR against a bank or UPI provider API. Do not approve a payment based only on the UTR text or the QR display.

## Apply database migrations

Apply the patient migration only to the **Medlive Patient** Supabase project:

1. **supabase/sql/020_patient_language.sql**

Apply the Doctor migrations to the **Medlive Doctor** Supabase project, after the earlier project migrations through **019_dispatch_payments_withdrawals.sql**:

1. **supabase/sql/020_doctor_payouts.sql**
2. **supabase/sql/021_upi_only_checkout.sql**
3. **supabase/sql/022_doctor_withdrawal_review.sql**
4. **supabase/sql/023_doctor_bank_withdrawals.sql**
5. **supabase/sql/024_atomic_doctor_offer_response.sql**
6. **supabase/sql/025_doctor_language.sql**

The two 020 files target different Supabase projects. Do not run the patient profile migration in the Doctor project or the Doctor payout migration in the Patient project.

## Set Doctor project Edge Function secrets

In the Doctor project's Edge Function secrets, configure:

- MEDLIVE_UPI_VPA: the business UPI ID that receives patient payments.
- MEDLIVE_UPI_PAYEE_NAME: the payee name shown in the UPI app.
- MEDLIVE_PAYMENT_ADMIN_TOKEN: a long random secret used only by the payment-review operator.
- MEDLIVE_PAYOUT_ADMIN_TOKEN: a separate long random secret used only by the payout-review operator.
- SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY: Supabase's server-side project values.
- R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME: required for private records and prescription PDFs.
- TURN_KEY_ID, TURN_KEY_API_TOKEN: required for audio-call TURN relay.

Generate the two admin tokens separately. Store them in a password manager or server secret manager. Never copy them to a mobile .env file.

Example command, with your own values substituted in a secure terminal:

~~~bash
supabase secrets set \
  MEDLIVE_UPI_VPA="your-business-upi-id@bank" \
  MEDLIVE_UPI_PAYEE_NAME="Your registered payee name" \
  MEDLIVE_PAYMENT_ADMIN_TOKEN="replace-with-a-long-random-secret" \
  MEDLIVE_PAYOUT_ADMIN_TOKEN="replace-with-a-different-long-random-secret" \
  --project-ref tmnweivuerlpjypoddsd
~~~

## Deploy functions

Run from the repository root with the Supabase CLI logged into the correct account:

~~~bash
supabase functions deploy create-upi-payment --project-ref tmnweivuerlpjypoddsd --no-verify-jwt
supabase functions deploy submit-upi-payment --project-ref tmnweivuerlpjypoddsd --no-verify-jwt
supabase functions deploy review-upi-payment --project-ref tmnweivuerlpjypoddsd --no-verify-jwt
supabase functions deploy review-doctor-withdrawal --project-ref tmnweivuerlpjypoddsd --no-verify-jwt
supabase functions deploy request-consultation --project-ref tmnweivuerlpjypoddsd --no-verify-jwt
supabase functions deploy my-consultations --project-ref tmnweivuerlpjypoddsd --no-verify-jwt
~~~

The patient-facing functions use a Patient-project access token and validate it against the Patient Auth service inside the function. The review functions use the separate admin token. Their function endpoints must not rely on a Doctor-project user JWT for those checks. Application-level authentication and ownership checks remain mandatory inside each function.

Deploy any changed existing functions from this branch as well, including r2-files and audio-call, when their code has changed.

## Verify patient UPI payment

1. Create a standard consultation from a patient account.
2. Confirm Activity displays a QR for exactly ₹200 and the configured Medlive payee.
3. Scan the QR with a real UPI app and complete a controlled test transfer to the configured receiving account.
4. Copy the UTR from the UPI app's successful transaction receipt into Medlive.
5. Confirm the consultation changes to pending_verification, not paid.
6. Verify the actual credit in the receiving account or provider statement.
7. From a secure operator server, approve the payment using the review-upi-payment function. Reject it if the amount, receiver, status or UTR does not match.
8. Confirm approval changes the request to matching and a doctor receives one 10-second offer.
9. Confirm a declined or timed-out offer moves to the next eligible doctor.
10. Confirm the patient can refresh Activity and see the new status.

Never perform this test with a real patient's money. Use a controlled test amount and refund/reconcile it through the actual payment channel.

## Operator payment review

The same protected function now supports a pending-payment queue. Call it only from a private operator terminal or trusted server. The response includes payment UTRs and patient/consultation metadata.

~~~bash
curl -X POST "https://tmnweivuerlpjypoddsd.supabase.co/functions/v1/review-upi-payment" \
  -H "Content-Type: application/json" \
  -H "x-medlive-admin-token: $MEDLIVE_PAYMENT_ADMIN_TOKEN" \
  -d '{"action":"list_pending"}'
~~~

Verify the actual bank/UPI credit, then approve or reject one payment by ID:

~~~bash
curl -X POST "https://tmnweivuerlpjypoddsd.supabase.co/functions/v1/review-upi-payment" \
  -H "Content-Type: application/json" \
  -H "x-medlive-admin-token: $MEDLIVE_PAYMENT_ADMIN_TOKEN" \
  -d '{"payment_id":"<payment-uuid>","decision":"approved","note":"Verified against bank statement"}'
~~~

Use decision rejected when the received payment cannot be verified. Never approve from the UTR string alone. Do not put this command, the token, or a service-role key in the patient app.

## Doctor withdrawals

The payout operator can view outstanding requests through the protected payout-review function. This response includes sensitive UPI/bank beneficiary information, so call it only from a private operator terminal or trusted server.

~~~bash
curl -X POST "https://tmnweivuerlpjypoddsd.supabase.co/functions/v1/review-doctor-withdrawal" \
  -H "Content-Type: application/json" \
  -H "x-medlive-admin-token: $MEDLIVE_PAYOUT_ADMIN_TOKEN" \
  -d '{"action":"list_pending"}'
~~~

After verifying the beneficiary details, execute the transfer outside the app. Set processing when work begins, then mark it paid only after the money is sent and a real transfer UTR has been recorded:

~~~bash
curl -X POST "https://tmnweivuerlpjypoddsd.supabase.co/functions/v1/review-doctor-withdrawal" \
  -H "Content-Type: application/json" \
  -H "x-medlive-admin-token: $MEDLIVE_PAYOUT_ADMIN_TOKEN" \
  -d '{"withdrawal_id":"<withdrawal-uuid>","decision":"processing","admin_note":"Payout reviewed"}'

curl -X POST "https://tmnweivuerlpjypoddsd.supabase.co/functions/v1/review-doctor-withdrawal" \
  -H "Content-Type: application/json" \
  -H "x-medlive-admin-token: $MEDLIVE_PAYOUT_ADMIN_TOKEN" \
  -d '{"withdrawal_id":"<withdrawal-uuid>","decision":"paid","transfer_reference":"<real-transfer-UTR>"}'
~~~

- Minimum request: ₹100.
- UPI payout: the doctor supplies a UPI ID.
- Offline bank transfer: the doctor supplies beneficiary name, bank name, account number and IFSC.
- The server checks the doctor's available ledger balance and locks the profile row while creating the request.
- The payout operator marks the request processing, then paid only after transferring the money and recording the transfer UTR. Rejected requests release the reserved balance.
- Marking a request paid creates a negative payout ledger entry once only.

The current payout workflow is operator-processed. It does not call a bank payout API or move money automatically. Add a payout provider and complete its onboarding, webhooks, idempotency and reconciliation before advertising automatic disbursement.

## Test cases

- Correct UPI payment and valid UTR, then approve.
- Wrong UTR, duplicate UTR, incorrect amount and wrong receiving account, then reject.
- Retry with a new QR only after the earlier payment record is rejected or an operator confirms the earlier transfer did not arrive.
- Patient closes the app after scanning, returns later, and receives the same pending QR/reference rather than a second payment intent.
- Patient A cannot create or submit a payment for Patient B's consultation.
- Patient cannot approve their own payment.
- Payment approval is idempotent and cannot credit twice.
- Doctor with ₹99.99 available cannot withdraw; ₹100.00 can be requested.
- Invalid UPI ID, account number and IFSC are rejected.
- A pending withdrawal reduces available balance; rejection releases it; paid creates one payout ledger debit.
- Doctor A cannot read Doctor B's withdrawal or beneficiary details.

## Release boundary

This work adds UI and backend paths. It does not replace live bank statement verification, the operator process, provider onboarding, real Android device tests, security review, legal review or production monitoring. Treat it as a controlled test implementation until those checks pass.
