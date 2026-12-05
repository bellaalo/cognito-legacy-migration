import { readFileSync } from 'node:fs';
import { buildDormantImport, escapeCsvField } from '../src/import/csv';
import { IMPORT_HEADERS } from '../src/import/csv';
import type { LegacyUser } from '../src/migrate-user/types';
import { sampleUsers } from '../src/migrate-user/sample-users';
import { samplePasswords } from './credentials';

describe('dormant CSV import', () => {
  test('default file is dormant users only, with an empty password_hash column', () => {
    const plan = buildDormantImport(sampleUsers);
    expect(plan.included).toBe(2);
    expect(plan.skipped.map((skip) => skip.reason).sort()).toEqual([
      'not_dormant',
      'not_dormant',
      'not_dormant',
      'not_dormant',
      'unverified_email',
    ]);
    const [header, ...rows] = plan.csv.trimEnd().split('\n');
    expect(header.split(',')).toEqual([...IMPORT_HEADERS]);
    expect(header.endsWith(',password_hash')).toBe(true);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.endsWith(',')).toBe(true);
      expect(row).not.toContain('$2b$');
    }
    expect(plan.csv).not.toContain('\uFEFF');
    for (const password of Object.values(samplePasswords)) {
      expect(plan.csv).not.toContain(password);
    }
    const radia = rows.find((row) => row.includes('radia@example.com'));
    expect(radia).toContain('van\\, Dam');
    expect(radia).toContain('00000000-0000-4000-8000-000000000006');
    expect(plan.csv).toContain(',TRUE,');
    expect(plan.csv).toContain(',FALSE,');
  });

  test('include-password-hashes writes cost-10 bcrypt verifiers and skips cost 13', () => {
    const costly: LegacyUser = {
      ...sampleUsers[4],
      id: '00000000-0000-4000-8000-000000000099',
      email: 'costly@example.com',
      passwordHash: `$2b$13$${sampleUsers[4].passwordHash.slice(7)}`,
    };
    const plan = buildDormantImport([sampleUsers[4], costly], { includePasswordHashes: true });
    expect(plan.included).toBe(1);
    expect(plan.skipped).toEqual([
      { id: costly.id, reason: 'bcrypt_cost_above_import_max' },
    ]);
    expect(plan.csv).toContain(sampleUsers[4].passwordHash);
    expect(plan.csv).not.toContain('$2b$13$');
    for (const password of Object.values(samplePasswords)) {
      expect(plan.csv).not.toContain(password);
    }
  });

  test('escapes commas and rejects quotes', () => {
    expect(escapeCsvField('van, Dam')).toBe('van\\, Dam');
    expect(() => escapeCsvField('say "hello"')).toThrow(/does not escape/);
  });

  test('refuses a file over the caller-supplied user limit', () => {
    expect(() => buildDormantImport(sampleUsers, { maxUsers: 1 })).toThrow(/500000/);
  });

  test('the committed sample file matches the generator', () => {
    const committed = readFileSync('sample-data/dormant-users.csv', 'utf8');
    expect(committed).toBe(buildDormantImport(sampleUsers).csv);
  });
});
