import { toUserAttributes } from './attributes';
import type { MigrationLog, MigrationLogger } from './logging';
import { toLogLine } from './logging';
import { meetsPasswordPolicy } from './password-policy';
import type { FinalUserStatus, LegacyStore, LegacyUser, MigrateUserTriggerEvent } from './types';

const AUTH_TRIGGER = 'UserMigration_Authentication';
const FORGOT_TRIGGER = 'UserMigration_ForgotPassword';

/**
 * Thrown for every terminal migration failure. The message is intentionally
 * generic so a `UserLambdaValidationException` cannot tell a missing user
 * from a wrong password, a disabled account, or a directory outage.
 */
export class MigrationFailed extends Error {
  constructor() {
    super('User migration failed');
    this.name = 'MigrationFailed';
  }
}

function fail(logger: MigrationLogger, entry: MigrationLog): never {
  logger.log(toLogLine(entry));
  throw new MigrationFailed();
}

/**
 * Cognito migrate-user trigger.
 *
 * `UserMigration_Authentication` receives the password and checks it against
 * the legacy verifier. `finalUserStatus` is `CONFIRMED` when the password
 * meets the pool policy, otherwise `RESET_REQUIRED`. Cognito does not apply
 * the pool password policy itself during this trigger.
 *
 * `UserMigration_ForgotPassword` does not receive a password. The function
 * looks the user up and returns attributes so Cognito can send a reset code.
 * `finalUserStatus` is omitted, matching the AWS sample for this trigger
 * source. `messageAction` is `SUPPRESS` so Cognito does not also send the
 * new-user welcome message.
 *
 * Disabled users are not created. A dormant user who proves the password, or
 * who completes forgot-password, is migrated; the CSV path is for dormant
 * users who never show up during the window.
 */
export async function handleMigrateUser(
  event: MigrateUserTriggerEvent,
  store: LegacyStore,
  logger: MigrationLogger,
): Promise<MigrateUserTriggerEvent> {
  const started = Date.now();
  const triggerSource = event.triggerSource ?? 'unknown';
  const base = {
    component: 'migrate-user' as const,
    triggerSource,
    durationMs: () => Date.now() - started,
  };

  if (triggerSource !== AUTH_TRIGGER && triggerSource !== FORGOT_TRIGGER) {
    fail(logger, { ...base, durationMs: base.durationMs(), outcome: 'rejected', reason: 'unsupported_trigger' });
  }

  const username = event.userName?.trim() ?? '';
  if (username.length === 0) {
    fail(logger, { ...base, durationMs: base.durationMs(), outcome: 'rejected', reason: 'invalid_request' });
  }

  try {
    if (triggerSource === AUTH_TRIGGER) {
      const password = event.request?.password ?? '';
      const result = await store.authenticate(username, password);
      if (result.outcome === 'unavailable') {
        fail(logger, {
          ...base,
          durationMs: base.durationMs(),
          outcome: 'dependency_failure',
          reason: 'legacy_store_unavailable',
          dbCode: result.dbCode,
        });
      }
      if (result.outcome !== 'match') {
        fail(logger, {
          ...base,
          durationMs: base.durationMs(),
          outcome: 'rejected',
          reason: result.outcome,
        });
      }
      const finalUserStatus: FinalUserStatus = meetsPasswordPolicy(password) ? 'CONFIRMED' : 'RESET_REQUIRED';
      return succeed(event, result.user, logger, {
        ...base,
        durationMs: base.durationMs(),
        outcome: 'migrated',
        reason: finalUserStatus === 'CONFIRMED' ? 'authenticated' : 'password_policy',
        finalUserStatus,
      }, finalUserStatus);
    }

    const result = await store.lookup(username);
    if (result.outcome === 'unavailable') {
      fail(logger, {
        ...base,
        durationMs: base.durationMs(),
        outcome: 'dependency_failure',
        reason: 'legacy_store_unavailable',
        dbCode: result.dbCode,
      });
    }
    if (result.outcome !== 'match') {
      fail(logger, {
        ...base,
        durationMs: base.durationMs(),
        outcome: 'rejected',
        reason: result.outcome,
      });
    }
    if (!result.user.emailVerified) {
      fail(logger, {
        ...base,
        durationMs: base.durationMs(),
        outcome: 'rejected',
        reason: 'unverified_contact',
      });
    }
    return succeed(event, result.user, logger, {
      ...base,
      durationMs: base.durationMs(),
      outcome: 'migrated',
      reason: 'forgot_password',
    });
  } catch (error) {
    if (error instanceof MigrationFailed) {
      throw error;
    }
    fail(logger, {
      ...base,
      durationMs: base.durationMs(),
      outcome: 'dependency_failure',
      reason: 'unhandled',
      dbCode: undefined,
    });
  }
}

function succeed(
  event: MigrateUserTriggerEvent,
  user: LegacyUser,
  logger: MigrationLogger,
  entry: MigrationLog,
  finalUserStatus?: FinalUserStatus,
): MigrateUserTriggerEvent {
  event.response = {
    userAttributes: toUserAttributes(user),
    messageAction: 'SUPPRESS',
    forceAliasCreation: false,
    ...(finalUserStatus ? { finalUserStatus } : {}),
  };
  logger.log(toLogLine(entry));
  return event;
}
