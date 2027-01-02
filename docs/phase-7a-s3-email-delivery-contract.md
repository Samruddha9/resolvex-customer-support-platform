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
