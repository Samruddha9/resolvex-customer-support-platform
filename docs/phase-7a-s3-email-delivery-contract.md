# Phase 7A S3 — Email Delivery System: Frozen Technical Contract

**Status:** FROZEN — owner-accepted
**Baseline:** commit `c6a063d` (`feat: complete Phase 7 transactional outbox and notification backend`)
**Scope:** Phase 7A Stage S3 — email delivery system (provider foundation, delivery pipeline, verification lifecycle, delivery wiring, webhooks/suppression, retention/hardening)
**Provenance:** Contract developed through revisions Rev 2.0–2.6 plus the B1–B3 final closure corrections. All owner decisions resolved and recorded in §12. This document is the authoritative contract for staged implementation.

---

## 1. Verified repository facts (baseline `c6a063d`)

| Fact | Evidence |
|---|---|
| `access.url` in public submission response contains a raw 256-bit bearer token | `server/src/modules/public/public.service.ts:192-203, 282-289`; `buildAccessUrl` in `access-links.dto.ts:55-58`; `generateToken` = `randomBytes(32).base64url` in `server/src/lib/tokens.ts:4-6` |
| Public submission reuses existing active customer by `(businessId, normalizedEmail)` | `public.service.ts:114-134` (`findOrCreateCustomerId`) |
| `findOrCreateCustomerId` performs a plain `findFirst` — no row lock | `public.service.ts:114-134` |
| Exchange (`exchangeOnce`) validates token hash + `ACTIVE` + expiry + referential consistency only — no email-verification check | `server/src/modules/portal/portal.service.ts:64-134` |
| Exchange creates a ticket-scoped `CustomerSession` | `portal.service.ts:103-114` |
| Token statuses `ACTIVE/REVOKED/EXPIRED`; sources `PORTAL_SUBMISSION/STAFF_CREATE/STAFF_ISSUED/STAFF_REISSUED` | `server/prisma/schema.prisma` (`CustomerAccessTokenStatus`, `CustomerAccessSource`) |
| Reissue revokes prior token and cascade-revokes its sessions atomically | `server/src/modules/access-links/access-links.service.ts` (`revokeAccessTokenAndSessions`) |
| `Customer.email` is nullable and mutable; `emailVerifiedEmail`/`emailVerifiedAt` exist but are unused | `schema.prisma` `Customer`; `server/src/modules/customers/customers.service.ts:376,432` |
| Email normalization convention = `trim().toLowerCase()` | `public.service.ts:87`; `customers.service.ts:59-60` |
| `CustomerEmailVerificationToken`: `tokenHash @unique`, `targetEmail`, `expiresAt`, `usedAt`, `invalidatedAt` | `schema.prisma:946-962` |
| `EmailDelivery`: `idempotencyKey @unique`, claim trio (`claimedBy`/`leaseUntil`/`fencingToken`), `orderingKey`, `legalHold`, `anonymizedAt`, `notificationId String` (no FK), `businessId`/`ticketId` nullable | `schema.prisma:829-872` |
| `EmailDelivery` has **no FK to `CustomerAccessToken`** — delivery↔credential binding is conventional (idempotency-key namespacing + ciphertext content) | `schema.prisma:829-872` |
| `EmailDeliverySecret.deliveryId @unique`; fields `ciphertext`, `nonce`, `keyVersion` | `schema.prisma:892-900` |
| `EmailDeliveryAttempt @@unique([deliveryId, attemptNo])`; `EmailAttemptOutcome = SENT/RETRYABLE/PERMANENT/THROTTLED` — no in-flight value at baseline | `schema.prisma:874-890, 236-241` |
| `EmailSuppression.emailHash @unique`, `scope`, `reason`, `liftedAt`; no `businessId` (platform-level) | `schema.prisma:902-913` |
| `EmailWebhookEvent`: `providerEventId @unique`, `deliveryId`/`businessId` SetNull, `emailHash`, `providerMessageId`, claim fields, `status` | `schema.prisma:915-944` |
| Outbox ownership = fencing token; `leaseUntil` governs reclaim eligibility only; `finalizeOutboxEvent` validates `status`+`claimedBy`+`fencingToken` (no lease check) | `server/src/workers/outbox-protocols.ts:136-240` |
| `releaseOutboxClaim` clears claim fields on retryable release, retains on terminal | `server/src/workers/outbox-processing.ts:352-382` |
| Lock-order precedent: business `FOR UPDATE` → event `FOR UPDATE` | `outbox-processing.ts:250-271` |
| Outbox pipeline: 4 event types; recipient resolution in `processOutboxClaimTx` | `server/src/workers/outbox-processing.ts:179-221` |
| Staff replies currently create **no** outbox event | verified — no emission site exists |
| `EmailKind` enum = 13 values | `schema.prisma:212-226` |
| `src/integrations/email/` contains only `.gitkeep`; no Resend dependency; no email env vars | verified |
| `exchangeOnce`/`isCustomerSessionUsable` parent-token rules | `portal.service.ts:26-45`; `customer-auth.service.ts` |

---

## 2. Security threat model (drives the contract)

Public submission returns `access.url` containing a usable bearer credential to **whoever submits the form** — including for (a) newly created unverified customers, (b) existing unverified customers, and (c) **existing already-verified customers**. An attacker submitting a victim's email obtains immediate portal access in case (c) with zero verification friction, and in cases (a)/(b) obtains a credential that becomes usable the moment the victim verifies. An exchange-time verification gate alone cannot fix this: the attacker already holds the bearer token.

**Contract rule:** the public submission response must never contain a usable bearer credential, regardless of customer verification state. Raw credentials reach customers only through the verified mailbox (or the authenticated staff channel post-verification).

---

## 3. Bearer-token lifecycle (corrected — supersedes all prior designs)

### 3.1 Public submission transaction (all customer states)

```
Submission tx:
  1. findOrCreateCustomerId(businessId, normalizedEmail)   (existing)
  2. NEW: SELECT Customer WHERE id FOR UPDATE               (B2 serialization)
  3. Read emailVerifiedAt/emailVerifiedEmail/email from the LOCKED row
     → isVerified = emailVerifiedAt IS NOT NULL
               AND lower(btrim(emailVerifiedEmail)) = lower(btrim(email))
  4. Create Ticket + Message + outbox events (existing)
  5. Create CustomerAccessToken {status=ACTIVE, source=PORTAL_SUBMISSION}
     — raw token NEVER placed in the response
  6. If isVerified:
       INSERT EmailDelivery{CUSTOMER_ACCESS_LINK,
         idempotencyKey='email:access-link:{newTokenId}',
         orderingKey='ticket:{ticketId}'} + EmailDeliverySecret(ciphertext)
       INSERT EmailDelivery{CUSTOMER_TICKET_CONFIRMATION,
         idempotencyKey='email:confirm:{ticketId}'}        (once-ever)
     If NOT verified:
       INSERT EmailDelivery{CUSTOMER_EMAIL_VERIFICATION} only
       (no access-link row — verify tx creates replacements)
  7. Response: { ticket: publicTicketDto,
                 access: { url: null, expiresAt, delivery: "email" } }
     — D-C2 approved shape; usable credential never returned
  8. COMMIT
```

### 3.2 Verification transaction (authoritative sequence — B1/B2/B3 corrected)

```
Verify tx (consume CustomerEmailVerificationToken):
  1. SELECT Customer WHERE id FOR UPDATE                  -- serializes all verify txs AND submissions
  2. If customer.emailVerifiedEmail == normalize(token.targetEmail)
     AND emailVerifiedAt IS NOT NULL:
       UPDATE verificationTokens SET invalidatedAt=now()
         WHERE customerId=? AND usedAt IS NULL AND invalidatedAt IS NULL
       COMMIT → ALREADY_VERIFIED (no other writes)
  3a. Stale/expired invalidation (always runs, B1 fix):
       UPDATE verificationTokens SET invalidatedAt=now()
         WHERE id=:tokenId AND usedAt IS NULL AND invalidatedAt IS NULL
           AND (expiresAt <= now()
                OR lower(btrim(targetEmail)) <> lower(btrim(customer.email)))
       → if rowCount=1: COMMIT → return TOKEN_STALE/EXPIRED
         (invalidation persists; NO other state mutated — steps 4+ never ran)
  3b. Consume valid token:
       UPDATE ... SET usedAt=now()
         WHERE id=:tokenId AND usedAt IS NULL AND invalidatedAt IS NULL
           AND expiresAt > now()
       → 0 rows ⇒ ROLLBACK (concurrently consumed)
  4. UPDATE Customer SET emailVerifiedAt=now(),
       emailVerifiedEmail=normalize(targetEmail)
  5. Invalidate ALL other outstanding tokens for customerId
     (customer-wide sweep: duplicates + older target emails)
  6. Revoke ALL ACTIVE CustomerAccessTokens (customerId,businessId):
     status=REVOKED, revokedAt=now(); cascade-revoke their sessions
     (documented rationale: every pre-verification credential is potentially
      disclosed; staff-delivered links cannot be distinguished; verified
      mailbox is the unified trust boundary; email-change re-verification
      requires re-delivery to the new address anyway)
  7. Eligibility scan — plain SELECT, NO ticket locks (deadlock rule):
     tickets HAVING ≥1 CustomerAccessToken row (any status) — D-E1 approved scope.
     Cardinality rule (D-E1): EXACTLY ONE replacement credential + ONE
     access-link delivery per eligible ticket PER VERIFICATION GENERATION
     (generation = consumed verification token id), regardless of the
     historical status of prior tokens — expired, revoked, superseded or
     still-ACTIVE-then-revoked all yield the same single replacement.
     Per eligible ticket, in order (B3 delivery-first):
       a. rawToken=generateToken(); tokenHash=hashToken(rawToken)   (memory only)
       b. INSERT EmailDelivery{CUSTOMER_ACCESS_LINK,
            idempotencyKey='email:access-link:{ticketId}:{consumedTokenId}',
            ticketId, recipientCustomerId=customerId,
            recipientEmail=verified email, orderingKey='ticket:{ticketId}'}
          ON CONFLICT ("idempotencyKey") DO NOTHING RETURNING id
       c. On conflict: SELECT existing delivery; validate
          ticketId/kind/recipientCustomerId/businessId match expectation;
          verify the associated EmailDeliverySecret row exists and is
          intact (deliveryId unique-FK present, ciphertext/nonce/keyVersion
          populated); decrypt the secret ciphertext and hash the recovered
          bearer token using the established token-hashing function
          (hashToken — SHA-256 hex, lib/tokens.ts) and require it to equal
          the tokenHash of the CustomerAccessToken issued by the same
          verification generation; verify ticket/customer/source
          consistency on that token and the generation association
          established by the delivery idempotency key
          ({ticketId}:{consumedTokenId})
          → all checks pass (exactly one secret, exactly one matching
            token, consistent relationships) ⇒ SKIP credential creation
            entirely (NEVER create a replacement token or secret for an
            existing delivery — no orphan credential possible)
          → any missing, duplicate or mismatched relationship (absent
            secret, undecryptable ciphertext, hash mismatch, multiple
            candidate tokens, wrong ticket/customer/source/generation)
            ⇒ RAISE deterministic corruption error; transaction aborts
            safely with no partial state
       d. On insert: INSERT CustomerAccessToken{tokenHash,ticketId,customerId,
            status=ACTIVE, source=EMAIL_VERIFICATION_REPLACEMENT (D-C1),
            expiresAt=now()+30d}
       e. INSERT EmailDeliverySecret{deliveryId, ciphertext=encrypt(rawToken)}
       f. INSERT EmailDelivery{CUSTOMER_TICKET_CONFIRMATION,
            idempotencyKey='email:confirm:{ticketId}'} ON CONFLICT DO NOTHING
          (once-per-ticket-ever; conflict ⇒ skip)
  8. AuditLog; COMMIT — all-or-nothing
```

### 3.3 Exchange gate (additive)

`exchangeOnce` additionally requires: `customer.emailVerifiedAt IS NOT NULL AND lower(btrim(customer.emailVerifiedEmail)) = lower(btrim(customer.email)) AND lower(btrim(customer.email)) = lower(btrim(recipientEmail))`. Failure ⇒ 403 `EMAIL_UNVERIFIED`. **D-B1 approved:** customers with `email IS NULL` cannot exchange — documented limitation for staff-created email-less customers (they have no mailbox to verify against; staff must use other channels).

### 3.4 Post-verification staff-issued links

Customer already verified ⇒ new token ACTIVE + access-link delivery passes send-gate → emailed to verified mailbox; URL also returned to staff (legitimate staff channel). Same boundary, no revocation needed.

### 3.5 Duplicate replay response (D-C2, verified existing behavior)

Idempotent replay of a public submission (same `Idempotency-Key`, same payload hash, unexpired record) returns **HTTP 200** with exactly:

```json
{
  "duplicate": true,
  "message": "This submission has already been processed."
}
```

**No `ticket` object and no `access` object is returned on duplicate replay** — verified existing behavior (`public.controller.ts:14-19`, `public.service.ts:155-163`: "Replay returns no ticket or access URL — the raw URL was disclosed exactly once in the original 201 response"). Under the frozen contract the original response never contained a usable credential either; the replay contract is unchanged. A replayed request with a different payload hash under the same key returns the existing submission-conflict error (unchanged).

---

## 4. EmailDeliveryAttempt lifecycle (D-A1 APPROVED — `IN_FLIGHT`)

`EmailAttemptOutcome` gains **`IN_FLIGHT`** (schema migration approved). Terminology:

- `EmailDelivery.attempts` = **claims consumed** (crash-loop bound; incremented at claim).
- `EmailDeliveryAttempt` = **durable provider-attempt intents** committed before provider invocation.
- An `IN_FLIGHT` row records *intent*, not proof of provider contact — a crash between intent-commit and HTTP initiation leaves an attempt with no actual call.
- **Actual provider-call count cannot be perfectly reconstructed** from DB records.

**Invariant:** every provider call has a previously committed `IN_FLIGHT` attempt row. At-least-once delivery preserved; post-acceptance-crash duplicate risk preserved; no exactly-once claim.

### Worker protocol (4 ops)

```
Op1 CLAIM     autocommit conditional UPDATE → status=SENDING, claimedBy,
              leaseUntil, fencingToken+1, attempts+1, nextAttemptAt=NULL
Op2 PREPARE tx  BEGIN
              SELECT Business FOR UPDATE          -- matches deletion order
              SELECT EmailDelivery FOR UPDATE
              revalidate claim (status/claimedBy/fencingToken)
              gates: lifecycle → verification → suppression → token-status
                    → orderingKey predecessor
              decrypt secret; render template
              INSERT EmailDeliveryAttempt{deliveryId, attemptNo=claim.attempts,
                outcome=IN_FLIGHT, startedAt=now()}
              COMMIT
Op3 PROVIDE   NO tx — HTTP call, bounded timeout
Op4 FINALIZE tx BEGIN
              SELECT EmailDelivery FOR UPDATE
              1. claim check: status='SENDING' AND claimedBy AND fencingToken
                 → fail ⇒ ROLLBACK (nothing commits)
              2. load attempt WHERE deliveryId AND attemptNo=claim.attempts
                 → must exist AND outcome='IN_FLIGHT'
                 → non-IN_FLIGHT ⇒ DUPLICATE FINALIZE ⇒ ROLLBACK (fenced no-op;
                   a finalized attempt NEVER authorizes another transition)
              3. UPDATE attempt outcome/providerStatusCode/providerMessageId/
                 finishedAt=now()
              4. UPDATE delivery status/nextAttemptAt/sentAt/terminalAt/
                 lastError*/claim fields per outcome
              COMMIT — atomic
```

### Lease ownership rule (frozen semantics)

**The fencing token alone determines ownership. `leaseUntil` governs only reclaim eligibility — never ownership validity.** Identical to `finalizeOutboxEvent`. Finalization after lease expiry but before any reclaim still commits (the provider work was legitimately performed); reclaim bumps `fencingToken` and stale workers are fenced out. Concurrent finalize+reclaim serializes on the row lock; first committer wins.

### Edge behaviors

- Claims without provider invocation → claim consumed, **no attempt row**.
- Crash post-Op2 → abandoned `IN_FLIGHT` row (`finishedAt=NULL`) — indeterminate intent record, never rewritten by later claims; purged at 90d.
- Provider-accept → crash pre-Op4 → reclaim resends → **duplicate email possible** (at-least-once).
- Retryable/THROTTLED → delivery `QUEUED` + `nextAttemptAt` backoff, claim fields cleared (mirrors `releaseOutboxClaim`).
- Exhaustion sweep: `attempts>=maxAttempts AND (QUEUED OR expired-SENDING)` → `FAILED_PERMANENT`.

---

## 5. Send-time gates (inside Op2 prepare tx)

| Gate | Applies to | Failure |
|---|---|---|
| Business lifecycle ACTIVE | all | `SUPPRESSED` |
| Recipient verification: `emailVerifiedAt` set AND `emailVerifiedEmail` matches `customer.email` AND recipient == verified email | verification kinds exempt from *bypass* but still require match; essential never bypasses ownership verification | `SUPPRESSED` |
| Suppression list (`NON_ESSENTIAL` scope only) | non-essential kinds | `SUPPRESSED` |
| Access-token `ACTIVE` + unexpired | `CUSTOMER_ACCESS_LINK` | `SUPPRESSED` |
| `orderingKey` predecessor non-terminal | all | stays `QUEUED` (head-of-line) |

**Unavoidable external race (documented, accepted):** revocation committing after the final pre-send check but during the provider HTTP call can deliver an email containing a now-revoked credential → exchange rejects it → dead link; newest `orderingKey` delivery wins by arrival order. **No DB transaction can atomically control Resend; no accepted email can be retracted.** Webhooks reconcile delivery *status* only, never content. Bounded impact: credentials only ever reach the verified mailbox.

---

## 6. Essentiality classification (frozen)

- **Essential (5):** `PASSWORD_RESET`, `TEAM_INVITATION`, `STAFF_EMAIL_VERIFICATION`, `CUSTOMER_EMAIL_VERIFICATION`, `CUSTOMER_ACCESS_LINK`.
- **Non-essential (8):** remaining activity kinds.
- Essential bypasses suppression **never** bypasses ownership verification. `NON_ESSENTIAL` suppression scope frozen.

---

## 7. Privacy, retention & deletion (frozen + D-B3/D-B4 resolved)

- **`EmailSuppression.emailHash` — D-B4 APPROVED: platform-wide keyed HMAC-SHA-256 over the normalized email** (`lower(btrim(email))`, consistent with the platform normalization convention). Exact policy: versioned key management — each hash records/derives its key version; keys stored with restricted access (never in repo, env-only or secrets manager); scheduled rotation with old-key retention so previously written hashes remain verifiable; migration recomputes/verifies hashes without suppression gaps; matching remains possible across businesses (platform-level dedup); matching remains possible after business deletion (suppression is platform-scoped by design). Unsalted SHA-256 is rejected (dictionary-matchable; predictable input space). Key-management implementation details are S3e scope under this approved direction.
- **`EmailWebhookEvent` — D-B3 APPROVED:** 90-day retention then purge, matching delivery retention. `businessId`/`deliveryId` → SetNull on deletion; `emailHash`/`providerMessageId`/timestamps survive — assessed as a *set*: `providerMessageId` is linkable through provider-side records and correlatable with surviving rows; combined identification risk documented, accepted under 90-day bound.
- **`EmailSuppression` rows:** platform-level, exempt from time-purge; retained until `liftedAt`/manual action; survive business deletion (no `businessId` by design).
- **`anonymizedAt` = marker only** — anonymizes nothing by itself. Field-level anonymization is a separate deletion-stage transaction: `recipientEmail`→redacted hash, `templateData`→NULL, `EmailDeliverySecret` row deleted, `recipientUserId`/`recipientCustomerId`/`notificationId`→NULL, then `anonymizedAt=now()`. Marked rows remain retention-eligible normally.
- **Irreversible business deletion preserved:** `EmailDelivery.businessId onDelete: Cascade` governs; `legalHold` scopes to time-purge only.
- **Retention:** deliveries, attempts, webhook events = 90 days (frozen). Secrets deleted with delivery/anonymization.

---

## 8. Complete lock graph (frozen ordering)

| Operation | Lock sequence | Boundary |
|---|---|---|
| Verify | Customer `FOR UPDATE` → VerificationToken → AccessToken(s) → Session(s) → Delivery INSERTs (`ON CONFLICT`) | single tx |
| Public submission | **Customer `FOR UPDATE`** → new Ticket/Message/outbox/token/delivery INSERTs | single tx |
| Staff issue/reissue/revoke | Ticket `FOR UPDATE` → token UPDATEs → new token → sessions | single tx |
| Exchange | AccessToken `FOR UPDATE` → session INSERT → `lastUsedAt` UPDATE | single tx |
| Delivery prepare | Business `FOR UPDATE` → Delivery `FOR UPDATE` → attempt INSERT | single tx |
| Delivery finalize | Delivery `FOR UPDATE` → attempt UPDATE → delivery UPDATE | single tx |
| Business deletion | Business `FOR UPDATE` → cascades | single tx |

**Deadlock-freedom argument:** verify and submission both acquire Customer first → serialized; verify never locks Ticket (eligibility is read-only) → the hypothetical Token→Ticket vs Ticket→Token cycle is impossible; prepare acquires Business before Delivery matching deletion cascade order; all other write sets are insert-only on new rows. `lock_timeout` (recommended 5s) + deadlock detector as backstop.

---

## 9. Idempotency & conflict safety (B3, frozen)

- `EmailDelivery.idempotencyKey @unique` is enforced via **`INSERT ... ON CONFLICT ("idempotencyKey") DO NOTHING RETURNING id`** (raw SQL / Prisma `$queryRaw`) — a plain Prisma `create` would raise P2002 and abort the PostgreSQL transaction.
- Inserted vs existing distinguished by `RETURNING` (row returned ⇔ inserted).
- Existing rows validated on conflict: `ticketId`, `kind`, `recipientCustomerId`, `businessId` must match expectation; the associated `EmailDeliverySecret` must exist and be intact; the decrypted secret's bearer token, hashed via the established `hashToken` function, must equal the `tokenHash` of the `CustomerAccessToken` from the same verification generation; ticket/customer/source consistency and the generation association from the idempotency key must hold. Any missing, duplicate or mismatched relationship = deterministic corruption error. A replacement credential or secret is **never** created for an existing delivery.
- Key namespaces: `email:access-link:{tokenId}` (submission, verified customers); `email:access-link:{ticketId}:{consumedTokenId}` (verify replacements — generation-stamped); `email:confirm:{ticketId}` (once-ever); `email:verification:{customerId}:{tokenId}`; activity kinds per outbox event.
- Customer-row lock prevents the common duplicate case; `ON CONFLICT` is the required last line for ambiguous-commit retries and non-verify writers.
- `EmailDeliveryAttempt` uniqueness via `@@unique([deliveryId,attemptNo])`; `attemptNo = claim.attempts`.

---

## 10. Stage plan & dependencies (frozen)

| Stage | Scope | Depends on |
|---|---|---|
| **S3a** | Provider adapter (Resend), env config, fake provider for tests, `EmailDeliverySecret` encryption (keyVersion) | — |
| **S3b** | Delivery engine: claim/lease/fence/retry protocol, worker (Op1–Op4), `IN_FLIGHT` attempts, template registry, send gates | S3a, D-A1 (approved) |
| **S3c** | Verification + bearer-token lifecycle: verify endpoints, B1 invalidation, customer-locked submission, exchange gate, invalidate-and-replace, D-C2 response change | S3a, S3b, D-C1/D-C2/D-E1/D-B1 (all approved) |
| **S3d** | Remaining delivery wiring: staff leg + customer/activity kinds incl. staff-reply outbox emission | S3b, **S3c complete** |
| **S3e** | Webhooks + suppression (keyed hash per D-B4, webhook 90-day purge per D-B3) | S3b |
| **S3f** | Retention sweeper, anonymization, hardening | S3d, S3e |

**Hard gate:** no customer access-link delivery ships until S3c is complete and tested — secure customer access-link delivery is the gating dependency.

---

## 11. Acceptance criteria (frozen test matrix — all PROPOSED until executed)

**Security (blocking):**
- [ ] New / existing-unverified / existing-verified public submissions: response contains **no usable bearer credential** — `access.url` is `null` in all three states.
- [ ] Attacker-held submission artifact can never exchange — pre-verify (gate) and post-verify (revoked at verify tx).
- [ ] Verified customer receives access credential only via verified mailbox; legitimate portal access works end-to-end.
- [ ] Replacement credential: exactly one per eligible ticket per verification generation; expired/revoked/absent-token tickets covered; never-issued tickets excluded (D-E1).
- [ ] Concurrent consumption of two different verification tokens → single replacement set; stale-target token → committed invalidation, zero other writes (B1).
- [ ] Verify tx retry after DB failure → idempotent; later generation (email change) → fresh keys, no collision.
- [ ] Verify vs staff reissue, both commit orders → final states per contract; no deadlock.
- [ ] Submission vs verify interleaving → no ticket left without a delivery path (B2).
- [ ] Delivery-key conflict → no orphan token/secret; mismatched existing row → clean abort (B3).
- [ ] Null-email customer → exchange rejected (D-B1).

**Worker:**
- [ ] `IN_FLIGHT` intent committed before every provider call; claims-without-calls → no attempt rows.
- [ ] Crash at every boundary → correct reclaim/fencing/duplicate semantics; abandoned intents never rewritten.
- [ ] Duplicate finalization = fenced no-op; stale worker writes nothing; attempt+delivery updates atomic.
- [ ] Finalize before/after lease expiry; concurrent reclaim; provider-response-after-expiry.

**Privacy/lifecycle:**
- [ ] Keyed emailHash; webhook events purged at 90d; suppression exempt; field-level anonymization tx; suppression survives business deletion.
- [ ] Confirmation once-per-ticket-ever; independent of access-link outcome.
- [ ] Deadlock storm test (verify/reissue/exchange/prepare/finalize) → zero deadlocks.

---

## 12. Owner decision register — ALL RESOLVED

| # | Decision | **Approved policy** |
|---|---|---|
| 7A-08 | Access-link essentiality | **FROZEN** — essential, never bypasses verification |
| D-A1 | Attempt lifecycle | **APPROVED:** add `IN_FLIGHT` to `EmailAttemptOutcome` (migration) |
| D-B1 | Null-email customers | **APPROVED:** cannot exchange portal tokens (documented limitation) |
| D-B3 | Webhook retention / suppression | **APPROVED:** `EmailWebhookEvent` 90-day purge; `EmailSuppression` exempt from time-purge |
| D-B4 | emailHash strategy | **APPROVED:** platform-wide keyed **HMAC-SHA-256** over normalized email; versioned keys, restricted secure storage, rotation with old-key retention, gapless migration, cross-business and post-deletion matching (§7) |
| D-B5 | Contract checkpoint | **APPROVED for the local administrative checkpoint commit** (Option A — this document set); the checkpoint commit does not itself constitute prior completion — it is performed under this approval |
| D-C1 | Replacement-token source | **APPROVED:** new enum value `EMAIL_VERIFICATION_REPLACEMENT` on `CustomerAccessSource` |
| D-C2 | Public response contract | **APPROVED:** `access: { url: null, expiresAt, delivery: "email" }` — shape preserved, credential never exposed; frontend `SubmitTicket` must handle `url: null`; duplicate replay returns exactly `{duplicate: true, message: "This submission has already been processed."}` with no ticket/access object (§3.5) |
| D-E1 | Replacement scope | **APPROVED:** tickets having ≥1 historical `CustomerAccessToken` row; exactly one replacement per eligible ticket per verification generation regardless of prior token status (§3.2 step 7) |

**Frozen Phase 7A decisions preserved unchanged:** verification requirements per kind; essential classification never bypasses ownership verification; `NON_ESSENTIAL` suppression scope; 90-day delivery/attempt/webhook retention; at-least-once delivery semantics; irreversible business deletion; deactivated-business suppression; fencing-token ownership semantics.

---

## 13. Remaining risks & assumptions

- Resend capabilities (idempotency keys, webhook signature scheme, Retry-After semantics) — verify during S3a.
- D-C2 frontend impact: `SubmitTicket` screen renders `access.url` — must be updated to handle `url: null` (frontend change required; tracked as S3c companion work).
- Keyed-hash key management details (storage, rotation) finalized at S3e.
- `lock_timeout` value recommended 5s — tunable at implementation.
- Canonical decision register is this document + `docs/Business-Decisions.md` §8.40.

---

**Contract status: FROZEN.** S3a implementation requires **separate explicit owner authorization** — approval of this contract checkpoint does not authorize implementation. Push requires separate authorization.

---

## 14. S3d amendment — Remaining delivery wiring (Rev 2.7, owner-approved 2027-01-02)

S3d implements the remaining `EmailKind` producers. All prior sections remain frozen; this amendment records only the S3d-scoped decisions.

### 14.1 Activity delivery architecture (D1 — APPROVED)

Activity `EmailDelivery` records are created **inside `processOutboxClaimTx`**, in the same transaction as notification fan-out and fenced finalize — never in HTTP request handlers and never via direct provider calls. Existing notification recipient resolution is reused exactly (D6); per-recipient deliveries link to their `Notification` row via `EmailDelivery.notificationId` where applicable. Idempotency keys are event-scoped: `email:{kind}:{outboxEventId}:{recipientId}`. No delivery writer duplicates recipient resolution.

### 14.2 Staff recipient verification (D2/D4 — APPROVED)

Genuine staff email verification is required. `User.emailVerifiedAt`/`emailVerifiedEmail` are populated **only** by proven mailbox possession: successful invitation acceptance (the invitee clicked the emailed link and completed account setup). Registration alone never marks a user verified; invitation acceptance never verifies unrelated users; bare `recipientEmail` is not a general verification bypass. All staff-activity and `PASSWORD_RESET` deliveries carry `recipientUserId` and remain subject to the `recipientVerified` send-gate — unverified recipients yield `SUPPRESSED`, never a bypass.

`STAFF_EMAIL_VERIFICATION` producer/verification flow is **deferred**; only its production template is registered. Until a genuine mechanism exists, no delivery of that kind is produced.

### 14.3 Staff-reply outbox event (D3 — APPROVED)

`STAFF_MESSAGE_CREATED` is added to `OutboxEventType` via additive migration (`ALTER TYPE ... ADD VALUE`). Staff replies emit it atomically with the reply transaction. It produces **no** staff `Notification` rows (the actor is staff) and drives exactly one customer-facing `CUSTOMER_STAFF_REPLY` delivery to the ticket's customer.

### 14.4 Activity kind mapping (frozen)

| Outbox event | Deliveries |
|---|---|
| `TICKET_CREATED` | `STAFF_TICKET_CREATED` → resolved staff recipients |
| `CUSTOMER_MESSAGE_CREATED` | `STAFF_CUSTOMER_REPLY` → resolved staff recipients |
| `STAFF_MESSAGE_CREATED` | `CUSTOMER_STAFF_REPLY` → ticket customer |
| `TICKET_ASSIGNMENT_CHANGED` | `STAFF_ASSIGNMENT` → resolved staff recipients |
| `TICKET_STATUS_CHANGED` | `STAFF_STATUS_CHANGE` → resolved staff recipients; plus `CUSTOMER_TICKET_RESOLVED` when `to=RESOLVED`, `CUSTOMER_TICKET_REOPENED` when `from=RESOLVED AND to<>RESOLVED` → ticket customer |

Customer-facing kinds resolve the ticket's customer within the event's business, set `recipientCustomerId`, and remain subject to the verified-recipient gate (unverified/null-email customers ⇒ `SUPPRESSED`; null-email customers produce no delivery row). All ticket-scoped activity deliveries use `orderingKey = 'ticket:{ticketId}'`.

### 14.5 TEAM_INVITATION-only bootstrap exception (APPROVED)

`TEAM_INVITATION` may be delivered to the explicitly supplied invitation email even when no `User` account exists (`recipientUserId = null` in that case; the user id when an account exists). This is the **only** exception to recipient verification. The address comes solely from the invitation workflow; the raw token travels only inside `EmailDeliverySecret`; idempotency keys distinguish token rotations (`email:team-invitation:{invitationId}:{tokenHash}`). Successful acceptance proves mailbox possession and marks the accepting user verified per §14.2. The exception does not extend to `PASSWORD_RESET`, `STAFF_EMAIL_VERIFICATION`, staff activity kinds, or any other kind.

### 14.6 Staff-issued access links (§3.4 wiring — APPROVED)

`CUSTOMER_ACCESS_LINK` deliveries are created for staff-issued credentials — staff-created tickets (`STAFF_CREATE`), `issueAccessLink` (`STAFF_ISSUED`), `reissueAccessLink` (`STAFF_REISSUED`) — **only when the customer is verified** (verified-email predicate identical to the send-gate). Unverified customers receive no delivery; the staff channel remains legitimate per §3.4, and post-verification replacement covers their tickets per D-E1. Keys reuse `email:access-link:{tokenId}`; secrets use `EmailDeliverySecret`; B3 conflict validation applies with staff sources added to the accepted source set.

### 14.7 Templates (D5 — APPROVED)

One versioned (`v1`) production template per remaining `EmailKind`: `PASSWORD_RESET`, `TEAM_INVITATION`, `STAFF_EMAIL_VERIFICATION` (template only — no producer), `STAFF_TICKET_CREATED`, `STAFF_CUSTOMER_REPLY`, `STAFF_ASSIGNMENT`, `STAFF_STATUS_CHANGE`, `CUSTOMER_STAFF_REPLY`, `CUSTOMER_TICKET_RESOLVED`, `CUSTOMER_TICKET_REOPENED`. The three S3c templates are unchanged. `templateData` is allowlisted and minimal — never message bodies, raw tokens, passwords, or secrets.

---

## 15. S3e amendment — Webhooks & suppression (Rev 3.1, owner-approved 2027-01-02; Rev 3.0 Option-B + Rev 2.8/2.9 clarifications same date — audit F-1/F-2 resolutions, no new decisions)

S3e implements provider webhook ingestion and suppression lifecycle. All prior sections remain frozen; this amendment records only the S3e-scoped decisions D1–D8. **S3f owns execution of the 90-day purge** for `EmailWebhookEvent` (and deliveries/attempts); S3e persists events with `receivedAt`/`createdAt` so the sweeper can act later. `EmailSuppression` rows are exempt from time-purge per D-B3.

### 15.1 Architecture (D1 — APPROVED)

Two components, no direct provider calls from request handlers:

1. **Ingestion endpoint** `POST /api/v1/webhooks/resend`: captures the **raw request body**, verifies the signature (§15.2), parses JSON, persists one `EmailWebhookEvent` (`providerEventId` = `svix-id`, `ON CONFLICT DO NOTHING` dedup — concurrent/duplicate deliveries collapse to one row), resolves `deliveryId`/`businessId` via `EmailDelivery.providerMessageId`, computes `emailHash` (§15.6), and returns 2xx. The endpoint never performs suppression writes itself.
2. **Claimed processing worker**: mirrors the S3b claim/fencing protocol already provisioned on `EmailWebhookEvent` (`status`/`attempts`/`maxAttempts`/`nextAttemptAt`/`claimedBy`/`leaseUntil`/`fencingToken`/`lastErrorSafe`/`processedAt`). Eligible states: `RECEIVED` (and `FAILED` rows whose `nextAttemptAt` has elapsed, up to `maxAttempts`); claim bumps `fencingToken`+`attempts`, sets lease; fenced finalize marks `PROCESSED`/`IGNORED`/`FAILED`. Crash recovery and retry are identical in spirit to `email-protocols.ts`/`outbox-protocols.ts` — fencing token alone determines ownership; `leaseUntil` governs reclaim eligibility only.

Processing is **asynchronous** — the HTTP response does not wait for suppression writes. An event whose processing exhausts `maxAttempts` ends `FAILED` with `lastErrorSafe`; it is never silently dropped (`RECEIVED`/`FAILED` rows remain visible for operators).

### 15.2 Webhook authentication (D2 — APPROVED)

Resend webhooks are Svix-signed. Verification is mandatory before any payload field is trusted:

- Headers: `svix-id`, `svix-timestamp`, `svix-signature` (space-separated `v1,<base64>` list — accept if **any** entry matches, supporting secret rotation).
- Signed content: `` `${svix-id}.${svix-timestamp}.${rawBody}` ``; HMAC-SHA256 keyed by the base64-decoded bytes after the `whsec_` prefix; compared in constant time.
- **Raw body required**: the route mounts `express.raw` (bounded, e.g. 256 KB) ahead of the global `express.json` parser; re-serialization is prohibited.
- **Timestamp tolerance**: reject timestamps outside a bounded window (Svix convention ±5 minutes) — replay protection for captured requests.
- **Replay/dedup**: `svix-id` is the `providerEventId`; `EmailWebhookEvent.providerEventId @unique` + `ON CONFLICT DO NOTHING` makes provider retries and duplicate deliveries idempotent. Identical 401/400 responses for all authentication failures — no oracle.
- **Configuration**: `RESEND_WEBHOOK_SECRET` (`whsec_…`). Unset ⇒ endpoint returns 503 and processes nothing (fail-closed; never verify with an empty secret). No per-IP rate limiter on this route — the signature is the abuse boundary; Svix retries share egress IPs and must not be throttled into suppression delays.
- Malformed JSON after successful verification ⇒ 400, no event persisted. Missing headers/secret ⇒ 400/401. Oversized body ⇒ 413.

### 15.3 Provider event policy (D3 — APPROVED)

Resend event types and their frozen handling:

| Event | Meaning (Resend) | Processing |
|---|---|---|
| `email.bounced` | Recipient mail server rejected the email — evaluated by its **bounce classification** (below) | Classification `Permanent` ⇒ create/reactivate `EmailSuppression{reason: BOUNCE}` (§15.5); `Transient`/`Undetermined` ⇒ no permanent suppression |
| `email.complained` | Delivered, then marked as spam | Create/reactivate `EmailSuppression{reason: COMPLAINT}` (§15.5) |
| `email.delivery_delayed` | Temporary delivery issue (full mailbox, transient receiving-server fault); Resend retries automatically — **Transient** by definition | No permanent suppression |
| `email.delivered`, `email.sent`, `email.opened`, `email.clicked`, `email.failed`, `email.received` | Informational | Persist event, mark `PROCESSED` (or `IGNORED` for recognized-but-unactioned types per implementation mapping); **no suppression, no delivery-status mutation** |
| Unknown/future event types | — | Persist event, mark `IGNORED`; never error the endpoint |

**Bounce classification policy (Rev 2.9 clarification — frozen):** every `email.bounced` event is classified by the provider's bounce classification into exactly one of three classes:

- **Permanent** — the address is invalid or the rejection is final ⇒ create/reactivate `BOUNCE` suppression per §15.5.
- **Transient** — temporary rejection that may resolve (equivalent to `email.delivery_delayed` semantics) ⇒ **no** permanent suppression; the event is recorded only.
- **Undetermined** — classification cannot be established as permanent ⇒ **no** permanent suppression; the event is recorded only. A later independently identified Permanent bounce may suppress under §15.5.

The worker MUST read the provider's bounce-classification field on `email.bounced` payloads and apply this mapping; an absent or unrecognized classification is treated as **Undetermined** (fail-safe toward non-suppression — suppression is never created on ambiguous evidence). Soft/transient failures remain `email.delivery_delayed` and only escalate to `email.bounced` after provider retries exhaust, at which point the event's own classification governs. `SuppressionReason` has exactly `BOUNCE`/`COMPLAINT`; no unsubscribe event exists in Resend's transactional webhook set and none is handled (unsubscribes are a broadcast/audience concern, out of scope).

**Classification locus (Rev 3.1 clarification — frozen):** the provider's bounce-classification field is read from the authenticated Resend payload **at ingestion**, immediately after Svix signature verification and raw-body validation (§15.2) — the only point at which the payload exists, since §15.5/§15.9 prohibit payload persistence and new columns. The resulting processing decision is persisted through the event's **initial status**: `RECEIVED` represents qualifying events (Permanent `email.bounced`, `email.complained`); `IGNORED` represents non-qualifying events (Transient/Undetermined/missing/unrecognized bounce classification, informational types, unknown/future types). The claimed worker processes the persisted decision and maps qualifying `eventType` values to suppression reasons (`email.bounced`→`BOUNCE`, `email.complained`→`COMPLAINT`); it never re-reads provider payload fields. All Rev 3.0 Permanent/Transient/Undetermined outcomes are unchanged; no raw payload persistence or additional columns are introduced. This clarifies the locus at which the classification field is read — it does not alter the approved event policy.

### 15.4 Delivery status reconciliation (D4 — APPROVED)

**Suppression-only.** Webhooks never mutate `EmailDelivery.status`, `sentAt`, `terminalAt`, attempts, or claim fields. A `SENT` delivery that later bounces remains `SENT`; the bounce is recorded on `EmailWebhookEvent` and enforced via `EmailSuppression` for all future sends. Rationale: `EmailDeliveryStatus` has no bounced/delivered states; overloading `FAILED_PERMANENT` would conflate provider-accepted-then-bounced with never-sent. The §5 external-race note stands — suppression cannot retract an in-flight send.

### 15.5 Suppression write lifecycle (D5 — APPROVED)

Inside the webhook worker's processing transaction:

1. Resolve recipient email: prefer the matched `EmailDelivery.recipientEmail`; else the webhook payload's recipient field. **Never persist plaintext** — `EmailWebhookEvent` carries only `emailHash` (no email/payload columns exist by design).
2. Compute `emailHash = currentSuppressionHash(normalizedEmail, hashKeyring)` — write version only (§15.6).
3. `INSERT INTO "EmailSuppression" ("id","emailHash","scope","reason","sourceEventId","createdAt") VALUES (…, 'NON_ESSENTIAL', <BOUNCE|COMPLAINT>, <eventId>, now()) ON CONFLICT ("emailHash") DO NOTHING`.
   - **Active conflict** (`liftedAt IS NULL`): no-op — first-writer-wins; do not overwrite reason/sourceEvent.
   - **Lifted conflict** (`liftedAt` set): reactivate — `UPDATE` clearing `liftedAt`, setting `reason`, `sourceEventId`, `createdAt=now()` (new suppression generation; a fresh bounce/complaint is new evidence).
   - `scope` is always `NON_ESSENTIAL` (frozen §6); essential kinds remain exempt from suppression but never from verification.
4. Linkage: `EmailSuppression.sourceEventId → EmailWebhookEvent.id` (`onDelete: SetNull` preserved).
5. **Missing/malformed hash keyring ⇒ fail closed**: the event is marked `FAILED`/`lastErrorSafe` and retried per the claim protocol; a suppression is never written with an unverifiable or plaintext identity.
6. **Atomicity**: the suppression write and the event's fenced finalize commit in the **same transaction** — a `FAILED`/crashed event never leaves a committed suppression behind, and a `PROCESSED`/`IGNORED` event is terminal and can never be reclaimed or re-applied.

**Delivery-unlinked hash version (Rev 3.1 clarification — frozen; narrow D5/D7 implementation clarification, not a suppression-policy change):** suppression writes for **delivery-linked** events always compute `currentSuppressionHash` at processing time under `EMAIL_HASH_KEY_CURRENT`. For **delivery-unlinked** events (no `EmailDelivery` match), the worker may use the `emailHash` computed by ResolveX during authenticated ingestion — permitted **only** because that hash was generated internally after successful webhook authentication. A hash supplied by the webhook sender or request body is never trusted; ingestion computes `emailHash` from the resolved recipient, never copies a provider-supplied hash field. Historical hash versions used by stored suppression rows must remain available in `EMAIL_HASH_KEYS`; all-version suppression lookups remain mandatory (§15.7); a missing required historical key fails closed. Cross-business and post-business-deletion matching are unchanged.

### 15.6 Hash key rotation (D7 — APPROVED)

`EMAIL_HASH_KEYS`/`EMAIL_HASH_KEY_CURRENT` (already provisioned, S3b) govern all suppression hashing:

- **Write path**: `currentSuppressionHash` — `EMAIL_HASH_KEY_CURRENT` version only.
- **Read path**: `suppressionLookupHashes` — a candidate hash under **every** configured version; the send gate matches `emailHash IN (candidates)` (already implemented and tested, `email-processing.ts` `isSuppressed`).
- **Rotation**: add the new version to `EMAIL_HASH_KEYS`, move `EMAIL_HASH_KEY_CURRENT`, retain all old versions indefinitely (or until a verified gapless re-hash migration exists — none is planned). Old-key retention is what keeps previously written suppressions matchable.
- **Unavailable historical key**: hashes written under a removed version become unmatchable — suppression silently misses for those recipients. Mitigation: never remove versions; treat keyring edits as append-only. This is an operational invariant, documented, not a code path.
- **Platform-wide**: one keyring for all businesses; suppression survives business deletion (no `businessId` on `EmailSuppression`); matching is cross-business by design (D-B4).
- Keys are env-only secrets, never logged, never in repo; errors carry no key material.

### 15.7 All-version lookup & concurrency (D8 — APPROVED)

- **Lookup completeness**: every suppression check — send-gate reads and any future verification — MUST evaluate all configured key versions via `suppressionLookupHashes`; a single-version lookup is a contract violation.
- **Duplicate webhook concurrency**: `providerEventId @unique` collapses concurrent duplicate deliveries at insert (`ON CONFLICT DO NOTHING` → 200). Processing-side duplicates are fenced by the claim protocol; suppression writes are idempotent via `emailHash @unique` + `ON CONFLICT` (§15.5) — concurrent bounce+complaint for the same address yield exactly one active suppression row (first committed writer wins; the loser re-reads and no-ops or, if the winner's row is lifted, applies reactivation semantics).
- **Webhook-vs-send race**: a suppression committed after a delivery's Op2 prepare cannot stop that send — the documented accepted external race (§5). Suppression is guaranteed only for claims whose prepare runs after the suppression commits.
- **Out-of-order events**: suppression is monotonic per address (modulo authorized lifting); event order does not affect correctness.
- **Lock ordering**: webhook processing locks `EmailWebhookEvent` then writes `EmailSuppression` — disjoint from the frozen lock graph (§8); no new deadlock edges. The ingestion INSERT takes only the unique-index path.

### 15.8 Authorized suppression lifting (D6 — APPROVED; Rev 2.9 clarification — F-1)

- Lifting is a **manual operational action**; **no public or staff API endpoint** is created in S3e.
- **All-version lift procedure (frozen):** because `emailHash @unique` constrains per hash *value* and the same address produces different hashes under different retained key versions, a lift MUST cover every retained version — never only the current-version hash:
  1. Normalize the target email with the established convention (`trim().toLowerCase()` via `normalizeEmailAddress`).
  2. Compute the lookup-hash set via `suppressionLookupHashes(email, hashKeyring)` — one candidate per **every retained** `EMAIL_HASH_KEYS` version.
  3. In **one transaction**, `UPDATE "EmailSuppression" SET "liftedAt"=now() WHERE "emailHash" IN (<lookup-hash set>) AND "liftedAt" IS NULL` — lifting ALL matching rows across versions atomically. Partial lifts are prohibited: a surviving active version-row would keep suppressing the address, making the lift silently ineffective.
  4. The procedure preserves the existing authorization requirement (manual operator action only) and auditability (`liftedAt` timestamp on each lifted row; operator records the action out-of-band).
- **Reactivation:** a subsequent *independently identified* qualifying event (`email.bounced` Permanent / `email.complained`, newly processed per §15.3/§15.5) may reactivate suppression under the existing D5 rules — new evidence overrides the lift.
- **Replay safety (frozen):** replaying an already-processed webhook event MUST NEVER reactivate a lifted suppression. This is guaranteed structurally: provider retries share `svix-id` ⇒ `providerEventId @unique` dedup produces no second event; `PROCESSED`/`IGNORED` events are terminal and fenced out of reclaim; suppression writes commit atomically with finalize (§15.5 step 6). Only a *new* `providerEventId` carrying new qualifying evidence can reactivate.
- **Lift-vs-concurrent-event semantics (Rev 3.0, owner-approved Option B — frozen):** the all-version lift is atomic over the rows visible to its transaction, but a **genuinely new qualifying suppression event** (new `providerEventId`, Permanent bounce or complaint) that commits concurrently with or after the lift may create or reactivate suppression — including for a hash inside the lift's lookup set. This is **intentional conservative behavior, not a failed or partial lift**: new evidence post-dating the lift decision legitimately re-imposes suppression. No PostgreSQL advisory lock or other cross-transaction mutex is required; row-level locking on `EmailSuppression` plus the unique-index/`ON CONFLICT` write path provide the only serialization, and D5/D8 semantics are unchanged. An authorized operator may perform another lift after the concurrent qualifying event completes. Duplicate/replayed webhook events still cannot reactivate (replay safety above).
- Operators must re-verify recipient identity out-of-band before lifting; lifting is platform-wide (all businesses) by design.

### 15.9 Schema & migrations (S3e)

No new tables or columns are required — `EmailWebhookEvent`, `EmailSuppression`, enums, and claim fields already exist. **One additive migration is permitted**: `CREATE INDEX` on `EmailDelivery."providerMessageId"` for webhook→delivery resolution (non-unique; sequential scan is unacceptable at 90-day event volume). Applied to `resolvex` and `resolvex_test` per established procedure. No destructive or data-sensitive changes.

### 15.10 S3e acceptance criteria (additive to §11)

- [ ] Valid Svix signature + fresh timestamp ⇒ event persisted, 2xx; invalid signature/tampered body/stale timestamp/missing headers ⇒ rejected, nothing persisted, no oracle.
- [ ] `svix-id` retry/duplicate ⇒ exactly one `EmailWebhookEvent`; concurrent duplicates ⇒ one row.
- [ ] `email.bounced` Permanent ⇒ `EmailSuppression{BOUNCE, NON_ESSENTIAL}`; `Transient`/`Undetermined`/absent-classification ⇒ no suppression; `email.complained` ⇒ `{COMPLAINT}`; all other event types ⇒ no suppression.
- [ ] Manual lift updates ALL retained-version `emailHash` rows in one transaction; a replayed/duplicate webhook event never reactivates a lifted suppression; a new qualifying event does. A new qualifying event committing concurrently with a lift may re-suppress — intentional conservative behavior (Rev 3.0), never a partial lift.
- [ ] Suppression created by webhook suppresses subsequent NON_ESSENTIAL deliveries at the existing send gate; essential kinds unaffected (verification gate still applies).
- [ ] Duplicate/concurrent suppression writes ⇒ exactly one row; lifted-then-new-bounce ⇒ reactivated.
- [ ] Cross-business: a bounce for a business-A recipient suppresses the same address's deliveries for business B (platform-wide hash).
- [ ] Key rotation: hashes written under version N still match while version N remains in `EMAIL_HASH_KEYS`; write always uses `EMAIL_HASH_KEY_CURRENT`.
- [ ] Missing keyring ⇒ webhook events fail closed (`FAILED`), never write plaintext or unverifiable hashes.
- [ ] Claim/fencing: crash mid-processing ⇒ reclaim resumes; fenced finalize prevents double-apply; exhausted events end `FAILED` visibly.
- [ ] `EmailDelivery.status` never mutated by webhooks (D4).
- [ ] No plaintext email or raw payload persisted on `EmailWebhookEvent`.
- [ ] Manual lift procedure documented; no lift endpoint exists.
- [ ] Rev 3.1 clarifications hold: bounce classification is decided at authenticated ingestion and persisted via initial status (`RECEIVED`=qualifying, `IGNORED`=non-qualifying); delivery-unlinked suppression writes use only internally-computed ingest hashes — never sender-supplied values.

---

**Contract status: FROZEN.** S3e implementation requires **separate explicit owner authorization** — approval of this amendment does not authorize implementation. Push requires separate authorization.

---

## 16. S3f amendment — Retention, anonymization & hardening (Rev 3.2, owner-approved 2027-01-02; records D-S3f-1 through D-S3f-6 — implementation NOT authorized)

S3f implements retention purge, field-level anonymization, and scoped hardening. All prior sections remain frozen; this amendment records only the S3f-scoped decisions. **S3f implementation requires separate explicit owner authorization** — approval of this amendment freezes decisions only.

### 16.1 Scope & frozen basis

Frozen inputs (unchanged): §7 privacy/retention matrix, D-B3 (webhook 90-day purge; `EmailSuppression` exempt), D-B4 (keyed platform-wide hash, rotation with old-key retention, gapless-matching guarantees), §15.1–§15.10 including Rev 3.1 F-1/F-2 clarifications and Rev 3.0 Option-B lift semantics, §8 lock graph, §9 idempotency, §10 stage plan, §11 acceptance criteria.

### 16.2 Anonymization trigger & operation (D-S3f-1 — APPROVED)

- Anonymization is exposed **only as an operator-invoked internal function** — no public endpoint, no tenant-facing UI, no automatic customer/user deletion integration in S3f.
- The complete field-level anonymization operation runs as **one atomic transaction** per §7 (recipientEmail→redacted sentinel per §16.3, `templateData`→NULL, `EmailDeliverySecret` row deleted, `recipientUserId`/`recipientCustomerId`/`notificationId`→NULL, `anonymizedAt=now()`).
- The operation is **safely repeatable** (idempotent — re-running on an already-anonymized delivery is a no-op or completes remaining steps deterministically).
- An **operational audit event** is recorded without retaining erased personal information.
- Future customer/user erasure workflows may invoke this function; S3f does not build those workflows.

### 16.3 Redaction format (D-S3f-4 — APPROVED)

- `recipientEmail` is redacted to the deterministic, non-email sentinel **`anonymized:<deliveryId>`**.
- **No hash of the original address** is used as the redaction.
- The sentinel must **never** produce an `EmailSuppression` entry (enforced by §16.7).

### 16.4 Purge eligibility (D-S3f-2 — APPROVED)

**EmailDelivery** — purge only when ALL hold:
- `createdAt` strictly older than 90 days (§16.8 cutoff semantics);
- `status` ∈ {`SENT`, `FAILED_PERMANENT`, `SUPPRESSED`} — terminal only; `QUEUED`/`SENDING` are never purged;
- `legalHold = false`;
- no live worker claim/lease (`claimedBy`/`leaseUntil` not actively held).

Abandoned non-terminal deliveries are **not** purged merely for age — they remain visible for operators.

**EmailWebhookEvent** — purge when `receivedAt` is strictly older than 90 days, **all persisted statuses eligible** (`RECEIVED`, `FAILED`, `PROCESSED`, `IGNORED`, and any other persisted status), **excluding events with a live worker lease**. The 90-day boundary is unconditional for eligible events; abandoned events are not preserved indefinitely due to status.

**EmailDeliveryAttempt** (D-S3f-3 — APPROVED) — independently purged when `createdAt` is strictly older than 90 days AND the parent delivery is absent or `legalHold = false`; a `legalHold = true` delivery retains its attempts; delivery deletion continues to cascade-delete attempts; attempt cleanup must not undermine active worker or required audit behavior.

**EmailSuppression** — never time-purged (D-B3 frozen).

### 16.5 Sweeper placement & configuration (D-S3f-6 — APPROVED)

- The email retention sweeper runs **inside the API process**, following the S2d notification retention sweeper precedent (periodic timer, per-cycle error isolation, bounded work).
- **Dedicated transaction-scoped advisory lock, key `6_421_008`** — the notification sweeper key `6_421_007` is NOT reused.
- Batch size **500** rows per DELETE; **maximum 20 batches per cycle**.
- Default interval **300 seconds** via `EMAIL_RETENTION_SWEEP_INTERVAL_MS` (positive-integer validated, same convention as other sweep envs).

### 16.6 Hardening scope (D-S3f-5 — APPROVED; exact scope)

Included, and only:
1. `anonymizedAt` protection in webhook suppression resolution (§16.7);
2. Structured retention/anonymization operational logging;
3. Safe bounded batch processing and recovery;
4. Regression and concurrency tests for these behaviors.

Explicitly excluded: additional monitoring infrastructure, dashboards, alerting integrations, unrelated refactoring.

### 16.7 Anonymized-delivery suppression rule (D-S3f-5 hardening — frozen)

- Non-anonymized delivery-linked events retain the existing **current-hash-at-processing** behavior (§15.5, Rev 3.1 F-2).
- If a linked delivery has `anonymizedAt IS NOT NULL`, its redacted `recipientEmail` is **never hashed**.
- The worker falls back to the authenticated ingestion-time `event.emailHash` when available — preserving the Rev 3.1 F-2 trust boundary (only internally generated hashes after successful webhook authentication are trusted; sender-supplied hashes are never trusted).
- If the fallback hash is unavailable or cannot be resolved safely, the event finalizes **`IGNORED` without creating suppression**.
- All-version suppression lookup and D5/D7 guarantees are preserved.

### 16.8 Cross-cutting frozen requirements

- **"Strictly older than 90 days"** uses the established UTC wall-digit comparison (`createdAt`/`receivedAt` are client-written UTC digits — compare `(now() AT TIME ZONE 'UTC')::timestamp - 90 days`, identical to the notification sweeper).
- Cutoff fields: `EmailDelivery.createdAt`, `EmailWebhookEvent.receivedAt`, `EmailDeliveryAttempt.createdAt`.
- `legalHold` applies to time-purge **and** associated attempt retention.
- Irreversible business deletion and cascade behavior preserved.
- `EmailWebhookEvent.deliveryId`/`businessId` → SetNull and `EmailSuppression.sourceEventId` → SetNull behaviors preserved; suppression records survive webhook-event purge; cross-business and post-business-deletion suppression matching preserved; all-version key lookup and historical key retention preserved; S3e Option-B manual-lift race semantics preserved; no weakening of worker fencing, retries, idempotency, authentication, or security guarantees.

### 16.9 S3f acceptance criteria (additive to §11)

- [ ] 89/90/91-day boundary tests prove strictly-older-than-90-days semantics for all three purged tables.
- [ ] UTC wall-digit timestamp correctness verified (no early/late purge at the boundary).
- [ ] `legalHold=true` deliveries and their attempts are never purged; `legalHold=false` deliveries purge normally.
- [ ] Only terminal deliveries (`SENT`/`FAILED_PERMANENT`/`SUPPRESSED`) older than 90 days purge; `QUEUED`/`SENDING`/live-claimed rows never purge regardless of age.
- [ ] Webhook events of every persisted status older than 90 days purge; live-leased events excluded.
- [ ] Attempts older than 90 days purge when parent delivery is absent/non-legalHold; cascade delete on delivery purge verified.
- [ ] Anonymization is one atomic transaction, safely repeatable, records an operational audit event without erased PII, and is invocable only internally.
- [ ] `anonymizedAt` deliveries never contribute a hashed redacted `recipientEmail`; fallback to ingestion `emailHash` works; unresolvable ⇒ `IGNORED` with no suppression; sentinel never creates suppression.
- [ ] All-version suppression matching, cross-business and post-business-deletion behavior, and Option-B lift semantics unchanged (regression).
- [ ] Advisory lock `6_421_008` enforces single-runner; notification lock `6_421_007` untouched.
- [ ] Bounded batching (500×20), crash recovery, and idempotent repeat execution verified.
- [ ] Suppression records survive webhook-event purge (`sourceEventId`→SetNull); `EmailSuppression` never time-purged.
- [ ] Full S3a–S3e regression suite passes unchanged.

---

**Contract status: FROZEN.** S3f implementation requires **separate explicit owner authorization** — approval of this amendment freezes decisions D-S3f-1 through D-S3f-6 only. Push requires separate authorization.
