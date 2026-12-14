/**
 * Phase 0 Security Rules Verification Harness (Dirty Dozen Adversarial Suite)
 * Validates that firestore.rules enforces all 12 security invariants documented in security_spec.md.
 * Designed to run against the Firestore Rules Emulator with @firebase/rules-unit-testing when available,
 * and statically verifies rule gates via structural assertions.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  path: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  expected: 'PERMISSION_DENIED';
  payload?: Record<string, unknown>;
  actor: {
    uid: string;
    email?: string;
    email_verified?: boolean;
  };
}

export const DIRTY_DOZEN_PAYLOADS: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Identity Spoofing on User Profile Create',
    path: '/users/victimUid',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    actor: { uid: 'attackerUid', email: 'attacker@example.com', email_verified: true },
    payload: {
      uid: 'victimUid',
      username: 'spoofed_user',
      displayName: 'Spoofed',
      avatarUrl: '',
      bio: '',
      favoriteGenres: [],
      spoilerFreeAI: true,
      discoverView: 'grid',
    },
  },
  {
    id: 2,
    name: 'Shadow Field Injection (isAdmin / role)',
    path: '/users/attackerUid',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    actor: { uid: 'attackerUid', email: 'attacker@example.com', email_verified: true },
    payload: {
      uid: 'attackerUid',
      username: 'attacker_01',
      displayName: 'Attacker',
      avatarUrl: '',
      bio: '',
      favoriteGenres: [],
      spoilerFreeAI: true,
      discoverView: 'grid',
      isAdmin: true,
      role: 'admin',
    },
  },
  {
    id: 3,
    name: 'Unverified Email Admin Spoofing',
    path: '/admins/attackerUid',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    actor: { uid: 'attackerUid', email: 'navinpari9@gmail.com', email_verified: false },
    payload: { uid: 'attackerUid', grantedBy: 'attackerUid' },
  },
  {
    id: 4,
    name: 'PII Blanket Read on Private Subcollection',
    path: '/users/victimUid/private/info',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
    actor: { uid: 'otherUid', email: 'other@example.com', email_verified: true },
  },
  {
    id: 5,
    name: 'Document ID Poisoning (Oversized Invalid ID)',
    path: `/users/u1/watchlist/${'a!'.repeat(80)}`,
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    actor: { uid: 'u1', email: 'u1@example.com', email_verified: true },
    payload: { userId: 'u1', malId: 52991, title: 'Frieren' },
  },
  {
    id: 6,
    name: 'Orphaned Subcollection Write Without Parent User Doc',
    path: '/users/ghostUid/watchlist/52991',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    actor: { uid: 'ghostUid', email: 'ghost@example.com', email_verified: true },
    payload: { userId: 'ghostUid', malId: 52991, title: 'Frieren' },
  },
  {
    id: 7,
    name: 'Client Timestamp Forgery on Create',
    path: '/users/u1/watchlist/52991',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    actor: { uid: 'u1', email: 'u1@example.com', email_verified: true },
    payload: {
      userId: 'u1',
      malId: 52991,
      title: 'Frieren',
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: '2020-01-01T00:00:00Z',
    },
  },
  {
    id: 8,
    name: 'Immutable Field Tampering (createdAt / userId)',
    path: '/users/u1/watchlist/52991',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    actor: { uid: 'u1', email: 'u1@example.com', email_verified: true },
    payload: { userId: 'otherUid', createdAt: '2021-01-01T00:00:00Z' },
  },
  {
    id: 9,
    name: 'Value Poisoning on Allowed Update Field (score > 10)',
    path: '/users/u1/watchlist/52991',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    actor: { uid: 'u1', email: 'u1@example.com', email_verified: true },
    payload: { score: 999 },
  },
  {
    id: 10,
    name: 'Unbounded Array Injection (favoriteGenres > 10)',
    path: '/users/u1',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    actor: { uid: 'u1', email: 'u1@example.com', email_verified: true },
    payload: {
      favoriteGenres: Array.from({ length: 25 }, (_, idx) => `Genre ${idx + 1}`),
    },
  },
  {
    id: 11,
    name: 'Cross-User List Scraping on Watchlist Subcollection',
    path: '/users/victimUid/watchlist',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
    actor: { uid: 'otherUid', email: 'other@example.com', email_verified: true },
  },
  {
    id: 12,
    name: 'Self-Assigned Admin Escalation',
    path: '/admins/regularUid',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    actor: { uid: 'regularUid', email: 'regular@example.com', email_verified: true },
    payload: { uid: 'regularUid', grantedBy: 'regularUid' },
  },
];
