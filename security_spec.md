# MemoraCX Security Specification (Phase 0)

## Data Invariants
1. **Strict Role Separation**: Customer sign-in (`role: 'customer'`) and Administrator dashboard sign-in (`role: 'admin'`) are enforced in Firestore security rules, never solely in client UI.
2. **Trusted Admin Source**: `isAdmin()` verifies `request.auth.token.email_verified == true` against either the trusted Firebase custom claim (`request.auth.token.admin == true`, assigned via `scripts/bootstrap-admin.ts`) or existence of `/admins/{request.auth.uid}`.
3. **PII Isolation**: `/users/{userId}` restricts `get` to `isOwner(userId) || isAdmin()`, and `list` strictly to `isAdmin()`.
4. **Master Gate**: `/conversations/{conversationId}/messages/{messageId}` verifies parent `/conversations/{conversationId}` ownership before allowing reads or creates.
5. **Immutable Identity & Server Timestamps**: `ownerId`, `customerId`, `uid`, `bankId`, and `createdAt` cannot be modified on update; `createdAt` and `updatedAt` must equal `request.time`.
6. **Admin-Only Configuration & Health**: `/systemConfig/{configId}` and `/systemEvents/{eventId}` deny all non-admin reads and writes.

## Dirty Dozen Adversarial Payloads
1. Self-promote customer to admin on profile create: `{ uid: "u1", role: "admin", ... }` -> DENIED
2. Customer reads another user's email profile: `GET /users/u2` as `u1` -> DENIED
3. Customer scrapes user directory: `LIST /users` as `u1` -> DENIED
4. Shadow update injecting ghost field: `UPDATE /users/u1 { displayName: "A", isVerified: true }` -> DENIED
5. Unverified account with admin claim: `token.admin == true, email_verified == false` -> DENIED
6. Value poisoning on message content: `content` 10,000 chars (> 4000) -> DENIED
7. Unbounded `recalledMemoryIds` array (size > 10) -> DENIED
8. Cross-customer conversation read: `GET /conversations/c2` as `u1` -> DENIED
9. Cross-customer message injection: `CREATE /conversations/c2/messages/m1` as `u1` -> DENIED
10. Customer mutating AI config: `UPDATE /systemConfig/ai` as `u1` -> DENIED
11. Poisoned document ID (`1.5KB` junk string) -> DENIED
12. Forged client timestamp (`createdAt != request.time`) -> DENIED
