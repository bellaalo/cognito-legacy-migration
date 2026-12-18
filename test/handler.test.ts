import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { toUserAttributes } from '../src/migrate-user/attributes';
import { MigrationFailed, handleMigrateUser } from '../src/migrate-user/handler';
import { handler, resetStoreCacheForTests } from '../src/migrate-user/index';
import { StubLegacyStore } from '../src/migrate-user/legacy-store';
import { toLogLine } from '../src/migrate-user/logging';
import type { MigrationLogger } from '../src/migrate-user/logging';
import { MIN_PASSWORD_LENGTH } from '../src/migrate-user/password-policy';
import { sampleUsers } from '../src/migrate-user/sample-users';
import type { AuthOutcome, LegacyStore, MigrateUserTriggerEvent } from '../src/migrate-user/types';
import { samplePasswords } from './credentials';

function logger(): { logger: MigrationLogger; lines: string[] } {
  const lines: string[] = [];
  return { lines, logger: { log: (line) => lines.push(line) } };
}

function authEvent(username: string, password: string): MigrateUserTriggerEvent {
  return {
    triggerSource: 'UserMigration_Authentication',
    userName: username,
    request: { password },
    response: {},
  };
}

function forgotEvent(username: string): MigrateUserTriggerEvent {
  return {
    triggerSource: 'UserMigration_ForgotPassword',
    userName: username,
    request: {},
    response: {},
  };
}

function parsed(lines: string[]): Record<string, unknown>[] {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('sample directory', () => {
  const store = new StubLegacyStore(sampleUsers);

  test('every documented sample password matches its bcrypt verifier', async () => {
    for (const [email, password] of Object.entries(samplePasswords)) {
      const result = await store.authenticate(email, password);
      expect(result.outcome === 'match' || result.outcome === 'disabled').toBe(true);
    }
  });

  test('edsger is under the single-factor minimum and everyone else who can sign in is not', () => {
    expect(samplePasswords['edsger@example.com'].length).toBeLessThan(MIN_PASSWORD_LENGTH);
    expect(MIN_PASSWORD_LENGTH).toBe(15);
    for (const [email, password] of Object.entries(samplePasswords)) {
      if (email === 'edsger@example.com') continue;
      expect(password.length).toBeGreaterThanOrEqual(MIN_PASSWORD_LENGTH);
    }
  });
});

describe('UserMigration_Authentication', () => {
  const store = new StubLegacyStore(sampleUsers);

  test('confirms a policy-compliant active user and suppresses the welcome message', async () => {
    const sink = logger();
    const event = authEvent('Ada@Example.com', samplePasswords['ada@example.com']);
    const returned = await handleMigrateUser(event, store, sink.logger);

    expect(returned.response).toEqual({
      userAttributes: {
        email: 'ada@example.com',
        email_verified: 'true',
        given_name: 'Ada',
        family_name: 'Lovelace',
        phone_number: '+12025550101',
        'custom:legacy_user_id': '00000000-0000-4000-8000-000000000001',
      },
      finalUserStatus: 'CONFIRMED',
      messageAction: 'SUPPRESS',
      forceAliasCreation: false,
    });
    expect(returned.response?.userAttributes).not.toHaveProperty('username');
    expect(JSON.stringify(returned.response)).not.toContain(samplePasswords['ada@example.com']);
    const [entry] = parsed(sink.lines);
    expect(entry).toMatchObject({
      component: 'migrate-user',
      triggerSource: 'UserMigration_Authentication',
      outcome: 'migrated',
      reason: 'authenticated',
      finalUserStatus: 'CONFIRMED',
    });
  });

  test('migrates a short password as RESET_REQUIRED', async () => {
    const sink = logger();
    const event = authEvent('edsger@example.com', samplePasswords['edsger@example.com']);
    const returned = await handleMigrateUser(event, store, sink.logger);
    expect(returned.response?.finalUserStatus).toBe('RESET_REQUIRED');
    expect(returned.response?.messageAction).toBe('SUPPRESS');
    expect(parsed(sink.lines)[0]).toMatchObject({ reason: 'password_policy', finalUserStatus: 'RESET_REQUIRED' });
  });

  test('migrates a dormant user who proves the password', async () => {
    const sink = logger();
    const returned = await handleMigrateUser(
      authEvent('ken@example.com', samplePasswords['ken@example.com']),
      store,
      sink.logger,
    );
    expect(returned.response?.finalUserStatus).toBe('CONFIRMED');
    expect(returned.response?.userAttributes?.['custom:legacy_user_id']).toBe(
      '00000000-0000-4000-8000-000000000005',
    );
  });

  test('rejects an unknown user, a wrong password, and a disabled user with the same error', async () => {
    const cases: MigrateUserTriggerEvent[] = [
      authEvent('nobody@example.com', 'not-a-real-password-value'),
      authEvent('ada@example.com', 'wrong-password-value-xx'),
      authEvent('linus@example.com', samplePasswords['linus@example.com']),
    ];
    const reasons: string[] = [];
    for (const event of cases) {
      const sink = logger();
      await expect(handleMigrateUser(event, store, sink.logger)).rejects.toThrow(MigrationFailed);
      await expect(handleMigrateUser(event, store, sink.logger)).rejects.toThrow('User migration failed');
      reasons.push(String(parsed(sink.lines)[0].reason));
      expect(sink.lines.join('\n')).not.toContain('not-a-real-password-value');
      expect(sink.lines.join('\n')).not.toContain('wrong-password-value-xx');
      expect(sink.lines.join('\n')).not.toContain(samplePasswords['linus@example.com']);
    }
    expect(reasons).toEqual(['not_found', 'bad_password', 'disabled']);
  });

  test('does not log a password that a failing dependency put on its error', async () => {
    const password = samplePasswords['ada@example.com'];
    const leaking: LegacyStore = {
      async authenticate(): Promise<AuthOutcome> {
        throw new Error(`connection failed for password ${password}`);
      },
      async lookup(): Promise<AuthOutcome> {
        throw new Error(`lookup leaked ${password}`);
      },
    };
    const sink = logger();
    await expect(handleMigrateUser(authEvent('ada@example.com', password), leaking, sink.logger)).rejects.toThrow(
      'User migration failed',
    );
    expect(sink.lines.join('\n')).not.toContain(password);
    expect(parsed(sink.lines)[0]).toMatchObject({ outcome: 'dependency_failure', reason: 'unhandled' });
  });

  test('logs a SQLSTATE and nothing else when the directory is unavailable', async () => {
    const down: LegacyStore = {
      async authenticate(): Promise<AuthOutcome> {
        return { outcome: 'unavailable', dbCode: '08006' };
      },
      async lookup(): Promise<AuthOutcome> {
        return { outcome: 'unavailable', dbCode: '08006' };
      },
    };
    const sink = logger();
    await expect(
      handleMigrateUser(authEvent('ada@example.com', samplePasswords['ada@example.com']), down, sink.logger),
    ).rejects.toBeInstanceOf(MigrationFailed);
    expect(parsed(sink.lines)[0]).toMatchObject({
      outcome: 'dependency_failure',
      reason: 'legacy_store_unavailable',
      dbCode: '08006',
    });
  });
});

describe('UserMigration_ForgotPassword', () => {
  const store = new StubLegacyStore(sampleUsers);

  test('looks the user up, suppresses the welcome message, and does not set finalUserStatus', async () => {
    let authenticated = false;
    const watching: LegacyStore = {
      async authenticate(): Promise<AuthOutcome> {
        authenticated = true;
        return { outcome: 'bad_password' };
      },
      lookup: (username) => store.lookup(username),
    };
    const sink = logger();
    const event = forgotEvent('grace@example.com');
    event.request = { password: samplePasswords['grace@example.com'] };
    const returned = await handleMigrateUser(event, watching, sink.logger);

    expect(authenticated).toBe(false);
    expect(returned.response?.messageAction).toBe('SUPPRESS');
    expect(returned.response?.finalUserStatus).toBeUndefined();
    expect(returned.response?.userAttributes?.email_verified).toBe('true');
    expect(returned.response?.userAttributes?.email).toBe('grace@example.com');
    expect(JSON.stringify(returned.response)).not.toContain(samplePasswords['grace@example.com']);
  });

  test('rejects a disabled user and an unverified contact', async () => {
    const sink = logger();
    await expect(handleMigrateUser(forgotEvent('linus@example.com'), store, sink.logger)).rejects.toThrow(
      'User migration failed',
    );
    expect(parsed(sink.lines)[0].reason).toBe('disabled');

    const unverified = logger();
    await expect(handleMigrateUser(forgotEvent('barbara@example.com'), store, unverified.logger)).rejects.toThrow(
      MigrationFailed,
    );
    expect(parsed(unverified.lines)[0].reason).toBe('unverified_contact');
  });
});

describe('trigger contract', () => {
  const store = new StubLegacyStore(sampleUsers);

  test('rejects an unknown trigger and a missing username without echoing them into a special error', async () => {
    const sink = logger();
    await expect(
      handleMigrateUser({ triggerSource: 'PostAuthentication_Authentication', userName: 'ada@example.com' }, store, sink.logger),
    ).rejects.toThrow('User migration failed');
    expect(parsed(sink.lines)[0].reason).toBe('unsupported_trigger');

    const missing = logger();
    await expect(
      handleMigrateUser({ triggerSource: 'UserMigration_Authentication', userName: '   ', request: { password: 'x' } }, store, missing.logger),
    ).rejects.toThrow('User migration failed');
    expect(parsed(missing.lines)[0].reason).toBe('invalid_request');
  });

  test('attribute values are strings and do not carry a password field', () => {
    const attributes = toUserAttributes(sampleUsers[0]);
    for (const value of Object.values(attributes)) {
      expect(typeof value).toBe('string');
    }
    expect(attributes.email_verified).toBe('true');
    expect(Object.keys(attributes)).not.toContain('password');
  });
});

describe('log allowlist', () => {
  test('drops fields that are not on the migration log contract', () => {
    const password = samplePasswords['ada@example.com'];
    const line = toLogLine({
      component: 'migrate-user',
      triggerSource: 'UserMigration_Authentication',
      outcome: 'rejected',
      reason: 'bad_password',
      durationMs: 3,
      password,
      event: { request: { password } },
    } as never);
    expect(line).not.toContain(password);
    expect(JSON.parse(line)).toEqual({
      component: 'migrate-user',
      triggerSource: 'UserMigration_Authentication',
      outcome: 'rejected',
      reason: 'bad_password',
      durationMs: 3,
    });
  });
});

describe('deployed handler', () => {
  test('stub mode migrates Ada and the CloudWatch line does not contain the password', async () => {
    resetStoreCacheForTests();
    const password = samplePasswords['ada@example.com'];
    const lines: string[] = [];
    const spy = jest.spyOn(console, 'log').mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    try {
      const returned = await handler(authEvent('ada@example.com', password));
      expect(returned.response?.finalUserStatus).toBe('CONFIRMED');
      expect(lines.join('\n')).not.toContain(password);
      expect(lines.join('\n')).not.toContain('request');
    } finally {
      spy.mockRestore();
      resetStoreCacheForTests();
    }
  });
});

describe('source does not log the event', () => {
  test('migration sources never stringify or console-log the event object', () => {
    const root = join(__dirname, '../src/migrate-user');
    const files = readdirSync(root).filter((name) => name.endsWith('.ts'));
    const combined = files.map((name) => readFileSync(join(root, name), 'utf8')).join('\n');
    expect(combined).not.toMatch(/console\.(log|info|debug|error|warn)\(\s*event\s*\)/);
    expect(combined).not.toMatch(/JSON\.stringify\(\s*event\s*\)/);
    expect(combined).not.toMatch(/addMetadata\(/);
    expect(statSync(join(root, 'logging.ts')).isFile()).toBe(true);
  });
});
