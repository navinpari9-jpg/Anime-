# ANIMEVERSE Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants

1. **Default Deny**: All unmatched paths (`/databases/{database}/documents/{document=**}`) deny all reads and writes.
2. **PII Isolation**: User emails live exclusively under `/users/{userId}/private/info` and are readable/writable ONLY by `request.auth.uid == userId` or a verified admin. Non-PII public profile fields live under `/users/{userId}`.
3. **Master Gate Relational Sync**: Every subcollection document under `/users/{userId}/watchlist/{animeId}` and `/users/{userId}/watchProgress/{animeId}` requires the parent `/users/{userId}` document to exist via `exists()`.
4. **Strict Identity & Anti-Privilege-Escalation**:
   - No user may create or mutate a profile or watchlist entry with a mismatched `uid` / `userId`.
   - No non-admin user may write to `/admins/{userId}` or inject shadow RBAC fields (`role`, `isAdmin`) into `/users/{userId}`.
   - Bootstrapped admin check strictly requires BOTH `request.auth.token.email == 'navinpari9@gmail.com'` AND `request.auth.token.email_verified == true`.
5. **Temporal & Structural Integrity**:
   - All `createdAt` values must equal `request.time` on create and remain strictly immutable on update.
   - All `updatedAt` values must equal `request.time` on both create and update.
   - All document IDs on single-document operations must match `^[a-zA-Z0-9_\-]+$` (<= 128 chars), and all strings and arrays have explicit `.size()` bounds.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Attack Class | Target Path | Malicious Payload / Operation | Expected Result |
|---|--------------|-------------|-------------------------------|-----------------|
| 1 | **Identity Spoofing** | `/users/victimUid` (create) | `{ uid: "victimUid", username: "attacker", ... }` as `attackerUid` | `PERMISSION_DENIED` |
| 2 | **Shadow Field / Privilege Escalation** | `/users/attackerUid` (create) | Valid profile + ghost field `{ isAdmin: true, role: "admin" }` | `PERMISSION_DENIED` |
| 3 | **Unverified Email Spoofing** | `/admins/attackerUid` (create) | Signed in with `email: "navinpari9@gmail.com"`, `email_verified: false` | `PERMISSION_DENIED` |
| 4 | **PII Blanket Read** | `/users/victimUid/private/info` (get) | Authenticated as `otherUid` | `PERMISSION_DENIED` |
| 5 | **ID Poisoning** | `/users/u1/watchlist/` + 200-char junk ID (create) | Valid watchlist entry with oversized/invalid doc ID | `PERMISSION_DENIED` |
| 6 | **Orphaned Subcollection Write** | `/users/ghostUid/watchlist/52991` (create) | Parent `/users/ghostUid` does not exist | `PERMISSION_DENIED` |
| 7 | **Timestamp Forgery** | `/users/u1/watchlist/52991` (create) | `createdAt: "2020-01-01T00:00:00Z"` (client timestamp instead of `request.time`) | `PERMISSION_DENIED` |
| 8 | **Immutable Field Tampering** | `/users/u1/watchlist/52991` (update) | Attempts to mutate `createdAt` or `userId` or `malId` | `PERMISSION_DENIED` |
| 9 | **Value Poisoning** | `/users/u1/watchlist/52991` (update) | Updates allowed `score` field to `999` or string `"ten"` | `PERMISSION_DENIED` |
| 10 | **Unbounded Array / DoW** | `/users/u1` (update) | Updates `favoriteGenres` to array with 25 entries | `PERMISSION_DENIED` |
| 11 | **Cross-User List Scraping** | `/users/victimUid/watchlist` (list) | Authenticated as `otherUid` listing victim's watchlist | `PERMISSION_DENIED` |
| 12 | **Self-Assigned Admin Write** | `/admins/attackerUid` (create) | Standard verified user writing own admin document | `PERMISSION_DENIED` |
