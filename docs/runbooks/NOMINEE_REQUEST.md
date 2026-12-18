# Runbook: a nominee writes in (DPDP s. 14)

Someone writes to the Grievance Officer (hello@awaazdo.store, subject "Data request", or the support WhatsApp)
saying they are the nominee of a seller who has died or can no longer act. Rules: `lib/data-nominee.ts`. The clock
is the usual one: acknowledge within 72 hours, answer within 30 days (`GRIEVANCE_ACK_HOURS` / `GRIEVANCE_ANSWER_DAYS`).

## 1. Acknowledge

Reply within 72 hours: we have the request and will answer within 30 days. Ask for what is missing from step 2.
Say nothing yet about whether the person has an account or named them.

## 2. What they must send

- The seller's login email (or the store link, so we can find the login).
- Their own full name, writing **from the email or mobile number the seller saved**.
- Proof: a death certificate, or a doctor's certificate or court order saying the seller can't act.
- What they want: a copy of the data, a correction, deleting the account, or a complaint.

## 3. Check the nomination

Read-only, against Neon (`DIRECT_URL`). Don't paste the results into chat tools, tickets or logs: they are PII.

```sql
SELECT u.email AS login, n.position, n.name, n.email, n.phone, n."updatedAt"
FROM data_nominees n JOIN users u ON u.id = n."userId"
WHERE u.email = lower('<seller login email>')
ORDER BY n.position;
```

Go ahead only if their name matches a saved nominee **and** they wrote from that nominee's saved email or phone,
**and** the proof looks genuine. If there is no saved nominee, or anything doesn't match, decline politely and say
which law covers it (inheritance: a legal heir with a succession certificate is a matter for the courts, not this
process). Don't say what we found.

## 4. Do it

| They asked for | How |
| --- | --- |
| A copy | Sign-in is not shared. Build the same ZIP as Download my data (`buildDataExport(userId)` in `lib/data-export-server.ts`, run from a local script against Neon) and send it by a link that expires, never as an email attachment to a new address. |
| A correction | Edit the column by SQL, scoped by the user's id. |
| Deleting the account | Same effect as Settings → Delete account (`DELETE /api/me`, `lib/account-deletion.ts`): the store's subscription is cancelled at Razorpay first, then the user and every store they were the only owner of. Until there is an admin button, run that code path from a local script; don't hand-delete rows. |
| A complaint | Answer it like any other grievance. |

A nominee never gets the login, the store, its orders or its money (decided 2026-12-18).

## 5. Close

Reply with what was done, in the 30 days. Keep the thread (proof included) in the mailbox: it is the record of why we
acted. If they aren't satisfied, the DPDP page's `#board` tells them about the Data Protection Board.
