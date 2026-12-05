import type { LegacyUser } from '../migrate-user/types';

/**
 * Column order follows the Cognito import template, then this pool's custom
 * attribute, then `password_hash`.
 *
 * As of the import-tool documentation reviewed on 2026-12-05, the downloaded
 * template includes `password_hash`. An empty value imports that user without
 * a password (`RESET_REQUIRED`) when the job sets a hashing algorithm.
 * `get-csv-header` on the deployed pool is still the header that must be used
 * for a real job, because the header includes whatever custom attributes the
 * pool actually has.
 *
 * @see https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-using-import-tool.html
 */
export const IMPORT_HEADERS = [
  'cognito:username',
  'name',
  'given_name',
  'family_name',
  'middle_name',
  'nickname',
  'preferred_username',
  'profile',
  'picture',
  'website',
  'email',
  'email_verified',
  'gender',
  'birthdate',
  'zoneinfo',
  'locale',
  'phone_number',
  'phone_number_verified',
  'address',
  'updated_at',
  'cognito:mfa_enabled',
  'custom:legacy_user_id',
  'password_hash',
] as const;

/** Documented maximum users per import file, excluding the header. */
export const COGNITO_IMPORT_MAX_USERS = 500_000;

/** Documented maximum characters in one CSV row. */
export const COGNITO_IMPORT_MAX_ROW_LENGTH = 16_000;

/**
 * Cognito rejects bcrypt hashes whose cost factor is above 12.
 * Sample verifiers in this repo use cost 10.
 */
export const BCRYPT_IMPORT_MAX_COST = 12;

export interface SkippedUser {
  readonly id: string;
  readonly reason:
    | 'not_dormant'
    | 'unverified_email'
    | 'username_whitespace'
    | 'invalid_bcrypt_hash'
    | 'bcrypt_cost_above_import_max';
}

export interface ImportPlan {
  readonly csv: string;
  readonly included: number;
  readonly skipped: readonly SkippedUser[];
}

export interface ImportOptions {
  readonly includePasswordHashes?: boolean;
  readonly maxUsers?: number;
}

export function bcryptCost(hash: string): number | undefined {
  const match = /^\$2[aby]\$(\d{2})\$[./A-Za-z0-9]{53}$/.exec(hash);
  if (!match) {
    return undefined;
  }
  return Number(match[1]);
}

/**
 * Cognito's import file is not RFC 4180 CSV. Values are not quoted. A comma
 * inside a value is escaped with a backslash. This writer rejects quotes,
 * backslashes, and newlines rather than inventing an encoding the service
 * does not document.
 */
export function escapeCsvField(value: string): string {
  if (/["\\\r\n]/.test(value)) {
    throw new Error('CSV field contains a character this writer does not escape');
  }
  return value.replaceAll(',', '\\,');
}

export function buildDormantImport(users: readonly LegacyUser[], options: ImportOptions = {}): ImportPlan {
  const includePasswordHashes = options.includePasswordHashes ?? false;
  const maxUsers = options.maxUsers ?? COGNITO_IMPORT_MAX_USERS;
  const skipped: SkippedUser[] = [];
  const lines: string[] = [IMPORT_HEADERS.join(',')];

  for (const user of users) {
    if (user.status !== 'dormant') {
      skipped.push({ id: user.id, reason: 'not_dormant' });
      continue;
    }
    if (!user.emailVerified) {
      skipped.push({ id: user.id, reason: 'unverified_email' });
      continue;
    }
    const username = user.email.trim().toLowerCase();
    if (/\s/.test(username)) {
      skipped.push({ id: user.id, reason: 'username_whitespace' });
      continue;
    }
    let passwordHash = '';
    if (includePasswordHashes) {
      const cost = bcryptCost(user.passwordHash);
      if (cost === undefined) {
        skipped.push({ id: user.id, reason: 'invalid_bcrypt_hash' });
        continue;
      }
      if (cost > BCRYPT_IMPORT_MAX_COST) {
        skipped.push({ id: user.id, reason: 'bcrypt_cost_above_import_max' });
        continue;
      }
      passwordHash = user.passwordHash;
    }
    const values = [
      username,
      '',
      user.givenName,
      user.familyName,
      '',
      '',
      '',
      '',
      '',
      '',
      username,
      'TRUE',
      '',
      '',
      '',
      '',
      user.phoneNumber ?? '',
      'FALSE',
      '',
      String(user.updatedAtEpochSeconds),
      'FALSE',
      user.id,
      passwordHash,
    ];
    const line = values.map((value) => escapeCsvField(value)).join(',');
    if (line.length > COGNITO_IMPORT_MAX_ROW_LENGTH) {
      throw new Error('CSV row exceeds the Cognito 16000 character limit');
    }
    lines.push(line);
  }

  const included = lines.length - 1;
  if (included > maxUsers) {
    throw new Error('CSV exceeds the Cognito import limit of 500000 users');
  }
  return {
    csv: `${lines.join('\n')}\n`,
    included,
    skipped,
  };
}
