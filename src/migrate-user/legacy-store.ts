import bcrypt from 'bcryptjs';
import { sampleUsers } from './sample-users';
import type { AuthOutcome, LegacyStore, LegacyUser } from './types';

/**
 * Verifier used only so a missing user still costs one bcrypt compare.
 * It is not a password for any sample account.
 */
export const DUMMY_PASSWORD_HASH =
  '$2b$10$sDLTFnoX4Xmq3OsdXQvugu1Cy9vVpk2dme4LGTIZvOiGxd7X7pjF2';

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

/** PostgreSQL SQLSTATE is five characters. Anything else is not logged. */
export function safeDbCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
}

type CompareResult = 'match' | 'mismatch' | 'error';

async function compareSecret(password: string, hash: string): Promise<CompareResult> {
  try {
    return (await bcrypt.compare(password, hash)) ? 'match' : 'mismatch';
  } catch {
    return 'error';
  }
}

export async function authenticateAgainst(
  lookup: () => Promise<AuthOutcome>,
  password: string,
): Promise<AuthOutcome> {
  const lookedUp = await lookup();
  if (lookedUp.outcome === 'unavailable') {
    return lookedUp;
  }
  if (lookedUp.outcome === 'not_found') {
    const compared = await compareSecret(password, DUMMY_PASSWORD_HASH);
    return compared === 'error' ? { outcome: 'unavailable' } : { outcome: 'not_found' };
  }
  if (lookedUp.outcome === 'disabled') {
    await compareSecret(password, lookedUp.user.passwordHash);
    return lookedUp;
  }
  if (lookedUp.outcome !== 'match') {
    return { outcome: 'unavailable' };
  }
  const compared = await compareSecret(password, lookedUp.user.passwordHash);
  if (compared === 'error') {
    return { outcome: 'unavailable' };
  }
  if (compared === 'mismatch') {
    return { outcome: 'bad_password' };
  }
  return lookedUp;
}

export function userFromRow(user: LegacyUser): AuthOutcome {
  if (user.status === 'disabled') {
    return { outcome: 'disabled', user };
  }
  return { outcome: 'match', user };
}

export class StubLegacyStore implements LegacyStore {
  constructor(private readonly users: readonly LegacyUser[] = sampleUsers) {}

  async lookup(username: string): Promise<AuthOutcome> {
    const key = normalizeUsername(username);
    const user = this.users.find((candidate) => candidate.email.toLowerCase() === key);
    if (!user) {
      return { outcome: 'not_found' };
    }
    return userFromRow(user);
  }

  async authenticate(username: string, password: string): Promise<AuthOutcome> {
    return authenticateAgainst(() => this.lookup(username), password);
  }
}
