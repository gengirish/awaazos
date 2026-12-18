# Personal data breach runbook

Follow this when personal data we hold **may** have been seen, copied, changed, lost or deleted by
someone who shouldn't have. A suspicion is enough to start the clock: don't wait for proof.

The DPDP Act's definition (section 2(u)) covers accidents as well as attacks: any unauthorised processing,
or accidental disclosure, acquisition, sharing, use, alteration, destruction or loss of access, that
compromises the confidentiality, integrity or availability of personal data. Examples for us:

- a secret leaked (`DATABASE_URL`, a Blob token, `AUTH_SECRET`, `PAYMENT_KEYS_ENCRYPTION_KEY`), in a commit,
  a screenshot, a chat or a log;
- a bug that showed one store's orders, buyers or settings to another store or to the public;
- a buyer's name, phone or address in a log line, Sentry event or push payload;
- a laptop or phone lost with a store's data export (it holds buyers' full details) or a database dump;
- an email sent to the wrong person;
- a notice from one of our processors (Neon, Vercel, Upstash, AgentMail, Sentry...) that they were breached;
- a database restore that lost recent orders (loss of availability counts too).

**There is no harm threshold under the DPDP Act.** Every personal data breach gets reported to the Board
and to the people affected, however small. Decide what happened; don't decide whether to tell.

An outage with no personal data involved is `INCIDENT_RESPONSE.md` only.

## Who does what

- **Incident lead: the founder.** Decides, contains, sends every notice. There is no second person today.
- **Grievance Officer** (hello@awaazdo.store, `lib/business-contact.ts`): the contact named in every notice,
  so replies come back to one inbox. Watch it closely for the weeks after a notice.
- Work in a **private** place: a local note or a private doc. Never a GitHub issue, PR, commit message,
  Slack channel with outsiders, or the public status line. Notices must not carry more personal data than
  the reader needs.

## The clock

T0 is the moment we become aware. Write it down in IST first, before anything else.

| By | What | To | Rule |
| --- | --- | --- | --- |
| T0 + 6 h | Incident report | CERT-In | CERT-In Directions of 28 April 2022, direction (ii). In force now. |
| Without delay (aim: T0 + 24 h) | Short intimation: nature, extent, timing, location, likely impact | Data Protection Board of India | DPDP Rules 2025, rule 7(2)(a) |
| Without delay (aim: T0 + 24 h) | Notice to each affected person (contents below) | Our sellers and staff users, partners | Rule 7(1) |
| Without undue delay (aim: T0 + 24 h) | What we know, plus ready-to-send texts | Each store whose buyers are affected | Our Terms, "Buyers' personal data" |
| T0 + 72 h | Detailed report, items (i)-(vi) below | Data Protection Board | Rule 7(2)(b); longer only if the Board agrees in writing |
| T0 + 24 h after it is closed | Postmortem | Internal | `INCIDENT_RESPONSE.md` |

Section 8(6) of the Act and rule 7 come into force on **13 May 2027** (18 months after the Rules were
published on 13 November 2025). Follow them now anyway: the CERT-In report is already law, our Terms
already promise sellers a prompt notice, and the Privacy Policy promises everyone one.

The CERT-In Directions apply to every "body corporate". The IT Act's definition (section 43A) includes a
sole proprietorship like ours, so treat them as applying. Fines under the DPDP Act go up to ₹200 crore for not notifying a breach and up
to ₹250 crore for not having reasonable security safeguards.

## 1. First 30 minutes: write down, preserve

1. Note T0, who told us or how we noticed, and exactly what was seen (URLs, ids, screenshots).
2. Preserve evidence before changing anything. Logs disappear quickly.
   - Vercel runtime logs: download the window now (Vercel keeps them only hours to a day, by plan).
   - Sentry: the events and their ids.
   - Neon: create a branch at the current point in time, so the state is kept before any fix. It is a full
     copy of personal data: delete it when the investigation is done.
   - The commit, deploy SHA, and env var change history in Vercel.
3. Start the breach log (template at the end) and keep adding to it with times. Rule 7's 72-hour report
   and the CERT-In form both ask for this timeline.

## 2. Contain

Stop the leak first; tidy up later. Each row says what breaks, so it isn't a surprise.

### A leaked secret

Rotate in the provider, then update the Vercel env var (and Fly, for the worker env), then redeploy.

| Secret | Rotate at | What else happens |
| --- | --- | --- |
| `DATABASE_URL`, `DIRECT_URL` | Neon: reset the role's password | Nothing for users. Re-run `npm run db:check` after. |
| `AUTH_SECRET` | Generate a new one | Every seller and admin is signed out (sessions are JWTs signed with it). Store-builder preview links, demo claim codes in flight and a Razorpay Connect in progress stop working. Buyers are not affected (their sessions are rows in Postgres). |
| `PAYMENT_KEYS_ENCRYPTION_KEY` | **No rotation script exists.** | Changing it alone breaks every store's Razorpay (keys, webhook secret, Connect tokens can't be decrypted). If it leaked **together with** the database, ask every store with Razorpay to roll its keys or reconnect. A re-encrypt script is an open item (bottom). |
| `BLOB_READ_WRITE_TOKEN` | Vercel → Storage → the public store | Public photos are public anyway; the risk is someone deleting or replacing them. |
| `PAYMENT_PROOF_BLOB_READ_WRITE_TOKEN` | The private payment-proof store | Buyers' payment screenshots (name, UPI ID, UTR). Treat as a buyer data breach. |
| `STORE_BUILDER_BLOB_READ_WRITE_TOKEN` | The private store-builder store | Draft images can be screenshots with personal data. |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash console | Rate limits and idempotency keys; holds hashed emails only. |
| `AGENTMAIL_API_KEY` | AgentMail | Someone could send mail as us or read that inbox (sign-in links, password resets). Rotate first. |
| `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Razorpay dashboard (platform account) | Subscriptions. Re-enter the webhook secret in Razorpay too. |
| `RAZORPAY_OAUTH_CLIENT_SECRET`, `RAZORPAY_PARTNER_WEBHOOK_SECRET` | Razorpay Partner dashboard | Connect sign-ins and the partner webhook. |
| `VAPID_PRIVATE_KEY` | Generate a new pair (with the public key) | Every phone's order alerts stop until the seller turns them on again. Only if it actually leaked. |
| `CRON_SECRET`, `INTERNAL_API_KEY` | Generate new ones | Update the callers (Vercel Cron reads the env; the demo-store tools send the internal key). |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `SARVAM_API_KEY`, `GROQ_API_KEY`, `FAL_KEY` | Each provider | Money, not personal data: still rotate. |

### Signing people out

```sql
-- Every seller and admin (or add WHERE id = '...' for one). Sessions issued before this are refused
-- (lib/session-freshness.ts). Rotating AUTH_SECRET does the same for everyone.
UPDATE users SET "passwordChangedAt" = now();

-- Every buyer: sessions and unused sign-in links.
DELETE FROM customer_sessions;
DELETE FROM customer_login_tokens;

-- Every agent API key and MCP OAuth token (one key: /admin/mcp-keys).
UPDATE mcp_api_keys SET "revokedAt" = now() WHERE "revokedAt" IS NULL;
UPDATE oauth_tokens SET "revokedAt" = now() WHERE "revokedAt" IS NULL;
```

### A bug that exposes data

Roll back (`ROLLBACK.md`) or turn the surface off, then fix. If a store page is the leak, the store's
owner can unpublish it; a platform fix should not wait for that.

### A processor's breach

Get their written notice and what data and time window it covers. They are our processors: we are still
the ones who tell the Board and our users, and the stores for their buyers.

## 3. Assess: what, whose, how many

Answer these in the log:

- **What data**, using the table below. Was it encrypted or hashed?
- **Whose**: our sellers and staff, buyers of which stores, partners, demo-store contacts.
- **How many people**, and which stores.
- **When**: first and last moment of exposure. Look in the preserved logs, not memory.
- **Likely consequences** for the people affected: calls or messages from strangers (phone), someone at
  the door (address), payment fraud or phishing (UTR, payment screenshots, Razorpay secrets), account
  takeover (sign-in links, sessions).

| Data | Where | Whose | Our role |
| --- | --- | --- | --- |
| Name, email, password hash (bcrypt), phone | `users`, `staff_members`, `vendors` | Sellers and their staff | Fiduciary |
| Store UPI ID, GSTIN, FSSAI, WhatsApp number, riders' names and phones | `vendors`, `vendor_settings` | Sellers (riders are the seller's) | Fiduciary |
| Razorpay key secret, webhook secret, OAuth tokens (AES-256-GCM, `lib/secret-box.ts`) | `vendor_settings` `*Enc` | Sellers | Fiduciary |
| Buyer name, phone, address, UPI reference, notes | `transactions` | Each store's buyers | Processor for the store |
| Buyer email, saved name, phone, address | `customers` | Buyers with an account | Processor for the store |
| Payment screenshots | Private Blob store | Each store's buyers | Processor for the store |
| Order, rider and receipt links (bearer tokens) | `transactions`, `receipts` | Buyers | Processor for the store |
| Partner name, email, phone | `affiliates` | Partners | Fiduciary |
| Demo-store contact name and email | `demo_pipeline`, `demo_handovers` | Prospects | Fiduciary |
| Reset-request IP address | `password_reset_tokens` | Sellers | Fiduciary |
| Voice transcripts | `voice_parse_logs` (90 days) | Sellers | Fiduciary |

A database copy also carries every live order, rider and receipt link. A live rider link (`/d/<token>`)
shows the buyer's name, phone and address until the order is delivered.

## 4. Find the people to tell

Count first, then pull the list. Keep any list in an encrypted local file and delete it once the notices
are sent. Never paste it into a chat, ticket or AI tool.

```sql
-- Owners of the affected stores (our users: we tell them directly).
SELECT v.name AS store, v.slug, u.name, u.email
FROM staff_members s
JOIN users u ON u.id = s."userId"
JOIN vendors v ON v.id = s."vendorId"
WHERE s.role = 'OWNER' AND s."isActive" AND s."vendorId" IN ('...');

-- How many buyers each store has in the exposure window.
SELECT t."vendorId", count(*) AS orders, count(DISTINCT t."customerPhone") AS buyers
FROM transactions t
WHERE t."vendorId" IN ('...') AND t."customerPhone" IS NOT NULL
  AND t."createdAt" BETWEEN '...' AND '...'
GROUP BY t."vendorId";

-- Buyers with an account (we can email them for the store, once it agrees).
SELECT DISTINCT c.email, t."vendorId"
FROM customers c
JOIN transactions t ON t."customerId" = c.id
WHERE t."vendorId" IN ('...');
```

Buyers without an account left only a phone number: the store reaches them, on WhatsApp.

## 5. Notify

**Who tells buyers (decided 2026-12-15):** each store is the Data Fiduciary for its buyers, so the store
tells them and we help. We send the store what we know and a ready-to-send message (template F). Once the
store agrees, we also email its buyers who have an account (template G), on the store's behalf.

**Sending:** there is no bulk sender in the app. A few emails: send them one by one from hello@ (Zoho).
Many: write a one-off script on `deliver()` in `lib/email.ts`, one email per person, never one email with
everyone in To or CC.

Every notice to a person must cover rule 7(1)(a)-(e):

- (a) what happened: nature, extent, and when it happened;
- (b) what it is likely to mean for them;
- (c) what we have done and are doing about it;
- (d) what they can do to protect themselves;
- (e) who to contact: the Grievance Officer, hello@awaazdo.store, +91 85559 60837.

Plain words, no legal language, no blame, no guessing. Say what is not known yet, and when we'll write again.

### A. CERT-In (within 6 hours)

Email incident@cert-in.org.in (phone 1800-11-4949, fax 1800-11-6969). The reporting format is published on
cert-in.org.in: use the current form if there is one. Include: who we are (`BUSINESS_NAME`, address,
GSTIN, `lib/business-contact.ts`), our contact, type of incident (data breach / data leak / unauthorised
access), when it happened and when we noticed, systems affected, what we've done, and whether it's
ongoing. CERT-In can ask for logs: hand over what we preserved in step 1.

### B. Data Protection Board: intimation (without delay)

Through the Board's digital office (check its current channel at the time: it works online). Contents,
rule 7(2)(a): a description of the breach, its nature, extent, timing and location, and the likely
impact. Say we are the Data Fiduciary for our users' data and the Data Processor for the buyers of the
stores named (with their consent to be named, if time allows).

### C. Data Protection Board: detailed report (within 72 hours)

Rule 7(2)(b), item by item:

1. updated and detailed information on the description above;
2. the broad facts: events, circumstances and reasons that led to the breach;
3. what we did and plan to do to reduce the risk;
4. what we found about who caused it, if anyone;
5. what we changed so it doesn't happen again;
6. a report on the notices given to the people affected: who, how, when (the breach log has this).

If 72 hours is not enough, ask the Board in writing for more time **before** it runs out.

### D. Email to an affected seller (our user)

> Subject: Important: your AwaazDo account and a data breach
>
> Hello <name>,
>
> On <date> we found that <what happened, in one sentence>. It affected <which data> of your account
> between <start> and <end>. <What it is not: e.g. "Your password was not exposed.">
>
> What this could mean for you: <consequences>.
>
> What we've done: <containment, e.g. "we changed the leaked key and signed everyone out">. We have
> reported it to CERT-In and to the Data Protection Board of India.
>
> What you can do: <steps, e.g. "sign in again and change your password", "watch for calls or messages
> asking for a payment or a code: we never ask for them">.
>
> Questions: reply to this email, or write to our Grievance Officer at hello@awaazdo.store
> (WhatsApp +91 85559 60837). We'll write again by <date> with what we learn.

### E. Email to a store whose buyers are affected

Template D, plus:

> Your buyers' <name / phone / address / payment screenshots> from <n> orders between <start> and <end>
> were also affected. Under India's DPDP Act your store is responsible for your buyers' details, and we
> run AwaazDo for you as your Data Processor, so we're telling you first.
>
> Below is a message you can send your buyers on WhatsApp. If you agree, we will also email the <n>
> buyers who have an account with your store, in your store's name. We can also help you report it to the
> Data Protection Board: tell us and we'll send you a draft.

### F. Message a store sends its buyers (WhatsApp)

> Hi, this is <store>. On <date> our online ordering service told us that <what happened>. Your
> <name, phone number and address> from your order(s) between <start> and <end> may have been seen by
> someone else. This could mean <calls or messages from strangers>. It's been stopped: <one line>.
> Please don't share any code or make a payment if someone asks for one in our name. Questions: message
> us here, or write to hello@awaazdo.store.

### G. Email to a buyer, on a store's behalf

> Subject: <store>: about your order details
>
> Hello,
>
> We're writing for <store>, who you ordered from. <Store> uses AwaazDo to take orders. On <date> we found
> that <what happened>. Your <data> from your order(s) with <store> between <start> and <end> may have
> been seen by someone else.
>
> What this could mean for you: <consequences>.
>
> What's been done: <containment>. It has been reported to CERT-In and the Data Protection Board of India.
>
> What you can do: <steps>. Neither <store> nor AwaazDo will ever ask you for a code or a payment by
> email or phone.
>
> Questions: reply to this email, or write to AwaazDo's Grievance Officer at hello@awaazdo.store.

## 6. Close

1. Confirm the leak is shut: the old secret fails, the bug's fix is live, the exposed surface answers 404.
2. Postmortem within 24 hours (`INCIDENT_RESPONSE.md`), with the breach log attached.
3. Delete the evidence copies (Neon branch, exported lists) once the Board report is in and no one has asked
   for them.
4. Fix this runbook where it was wrong or slow.

## Breach log template

Keep one per breach with the business records (not in this repo). It is the record behind the 72-hour
report's item 6.

```text
Breach no.          YYYY-NN
T0 (IST)            when we became aware, and how
Exposure window     first and last moment, and how we know
What data           fields, encrypted or not
Whose, how many     sellers n, stores n, buyers n, others
Cause               one paragraph
Containment         each action, with time
CERT-In             sent at (time), to, reference
Board intimation    sent at (time), channel, reference
Board 72 h report   sent at (time), reference
People told         group, channel, count, time (one line each)
Stores told         store, time, buyer message sent by whom
Closed              time; postmortem link
```

## Known gaps

Also in `TODO.md` 6.2. Until they're done, the steps above work around them.

- **CERT-In 180-day logs.** Direction (iv) asks for logs of all ICT systems kept for 180 days, within India.
  Vercel keeps runtime logs for hours to a day, outside India, and there is no log drain.
- **CERT-In Point of Contact.** The Directions also ask every body corporate to send CERT-In a Point of
  Contact (Annexure II format) and keep it up to date. Not known to have been sent.
- **No `PAYMENT_KEYS_ENCRYPTION_KEY` rotation.** `lib/secret-box.ts` has one key and no key id. A script
  would decrypt with the old key and encrypt with the new one (`decryptWithKey` / `encryptWithKey`), with
  the per-vendor AAD in `lib/storefront-razorpay.ts`, for all four `*Enc` columns.
- **No bulk notice sender**, and no admin "sign out this user" button: SQL above.
- **The Board's breach channel**: confirm how it takes intimations before 13 May 2027.
- **A lawyer's read** of this runbook and the templates, including whether our Board intimation can cover
  the stores whose buyers are affected.
