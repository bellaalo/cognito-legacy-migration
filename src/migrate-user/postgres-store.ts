import { authenticateAgainst, safeDbCode, userFromRow } from './legacy-store';
import type { AuthOutcome, LegacyStatus, LegacyStore, LegacyUser } from './types';

/**
 * Parameterized lookup. The email is bound as `$1` and is never concatenated
 * into the statement text.
 */
export const LOOKUP_SQL = `
SELECT id::text AS id,
       email,
       password_hash,
       given_name,
       family_name,
       phone_number,
       email_verified,
       status,
       EXTRACT(EPOCH FROM updated_at)::bigint AS updated_at_epoch
FROM legacy_users
WHERE lower(email) = lower($1)
LIMIT 1
`.trim();

export interface QueryResultRow {
  id: string;
  email: string;
  password_hash: string;
  given_name: string | null;
  family_name: string | null;
  phone_number: string | null;
  email_verified: boolean;
  status: string;
  updated_at_epoch: string | number;
}

export type QueryFn = (sql: string, params: readonly unknown[]) => Promise<readonly QueryResultRow[]>;

export interface DbSecret {
  username: string;
  password: string;
  host: string;
  port: number;
  dbname: string;
}

export function parseDbSecret(value: unknown): DbSecret {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Database secret is not a JSON object');
  }
  const record = value as Record<string, unknown>;
  const port = typeof record.port === 'number' ? record.port : Number(record.port);
  if (
    typeof record.username !== 'string' ||
    record.username.length === 0 ||
    typeof record.password !== 'string' ||
    record.password.length === 0 ||
    typeof record.host !== 'string' ||
    record.host.length === 0 ||
    typeof record.dbname !== 'string' ||
    record.dbname.length === 0 ||
    !Number.isInteger(port) ||
    port <= 0 ||
    port > 65535
  ) {
    throw new Error('Database secret is missing required fields');
  }
  return {
    username: record.username,
    password: record.password,
    host: record.host,
    port,
    dbname: record.dbname,
  };
}

function parseStatus(value: string): LegacyStatus | undefined {
  if (value === 'active' || value === 'disabled' || value === 'dormant') {
    return value;
  }
  return undefined;
}

function epochSeconds(value: string | number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'string' && /^[0-9]+$/.test(value)) {
    return Number(value);
  }
  return 0;
}

export function mapRow(row: QueryResultRow): LegacyUser | undefined {
  const status = parseStatus(row.status);
  if (!status || row.email.length === 0 || row.password_hash.length === 0 || row.id.length === 0) {
    return undefined;
  }
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    givenName: row.given_name ?? '',
    familyName: row.family_name ?? '',
    phoneNumber: row.phone_number ?? undefined,
    emailVerified: row.email_verified,
    status,
    updatedAtEpochSeconds: epochSeconds(row.updated_at_epoch),
  };
}

export class PostgresLegacyStore implements LegacyStore {
  constructor(private readonly query: QueryFn) {}

  async lookup(username: string): Promise<AuthOutcome> {
    let rows: readonly QueryResultRow[];
    try {
      rows = await this.query(LOOKUP_SQL, [username]);
    } catch (error) {
      return { outcome: 'unavailable', dbCode: safeDbCode(error) };
    }
    const row = rows[0];
    if (!row) {
      return { outcome: 'not_found' };
    }
    const user = mapRow(row);
    if (!user) {
      return { outcome: 'unavailable' };
    }
    return userFromRow(user);
  }

  async authenticate(username: string, password: string): Promise<AuthOutcome> {
    return authenticateAgainst(() => this.lookup(username), password);
  }
}
