import { LOOKUP_SQL, PostgresLegacyStore, mapRow, parseDbSecret } from '../src/migrate-user/postgres-store';
import type { QueryResultRow } from '../src/migrate-user/postgres-store';
import { sampleUsers } from '../src/migrate-user/sample-users';
import { samplePasswords } from './credentials';

const ada = sampleUsers[0];

function row(overrides: Partial<QueryResultRow> = {}): QueryResultRow {
  return {
    id: ada.id,
    email: ada.email,
    password_hash: ada.passwordHash,
    given_name: ada.givenName,
    family_name: ada.familyName,
    phone_number: ada.phoneNumber ?? null,
    email_verified: true,
    status: 'active',
    updated_at_epoch: '1767225600',
    ...overrides,
  };
}

describe('PostgresLegacyStore', () => {
  test('binds the email as a parameter and does not concatenate it into the SQL', async () => {
    const calls: { sql: string; params: readonly unknown[] }[] = [];
    const store = new PostgresLegacyStore(async (sql, params) => {
      calls.push({ sql, params });
      return [row()];
    });
    const result = await store.authenticate('Ada@Example.com', samplePasswords['ada@example.com']);
    expect(result.outcome).toBe('match');
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toBe(LOOKUP_SQL);
    expect(calls[0].sql).not.toContain('Ada@Example.com');
    expect(calls[0].params).toEqual(['Ada@Example.com']);
    expect(calls[0].sql).toContain('$1');
  });

  test('returns not_found for an empty result and unavailable when the driver throws', async () => {
    const empty = new PostgresLegacyStore(async () => []);
    expect((await empty.lookup('missing@example.com')).outcome).toBe('not_found');

    const down = new PostgresLegacyStore(async () => {
      const error = new Error('connect ECONNREFUSED 10.0.0.5:5432 password=super-secret-db-password');
      (error as { code?: string }).code = '08006';
      throw error;
    });
    const result = await down.lookup('ada@example.com');
    expect(result).toEqual({ outcome: 'unavailable', dbCode: '08006' });
  });

  test('rejects an unexpected status instead of migrating it', () => {
    expect(mapRow(row({ status: 'archived' }))).toBeUndefined();
  });

  test('parseDbSecret accepts the RDS secret shape and does not echo the password on failure', () => {
    expect(
      parseDbSecret({
        username: 'legacy_admin',
        password: 'generated-secret',
        host: 'db.internal',
        port: '5432',
        dbname: 'legacyusers',
      }),
    ).toEqual({
      username: 'legacy_admin',
      password: 'generated-secret',
      host: 'db.internal',
      port: 5432,
      dbname: 'legacyusers',
    });
    expect(() => parseDbSecret({ username: 'legacy_admin', password: 'do-not-leak-this-password' })).toThrow(
      'Database secret is missing required fields',
    );
    try {
      parseDbSecret({ username: 'legacy_admin', password: 'do-not-leak-this-password' });
    } catch (error) {
      expect((error as Error).message).not.toContain('do-not-leak-this-password');
    }
  });
});
