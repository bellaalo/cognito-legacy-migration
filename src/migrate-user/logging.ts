/**
 * Structured logs for the migrate-user trigger.
 *
 * Amazon Cognito's documentation says not to log the request event, because
 * `UserMigration_Authentication` includes the user's password. This writer
 * accepts a fixed field set and drops everything else, including any extra
 * property a caller might attach.
 *
 * @see https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-import-using-lambda.html
 */

export type MigrationOutcome = 'migrated' | 'rejected' | 'dependency_failure';

export interface MigrationLog {
  readonly component: 'migrate-user';
  readonly triggerSource: string;
  readonly outcome: MigrationOutcome;
  readonly reason: string;
  readonly finalUserStatus?: 'CONFIRMED' | 'RESET_REQUIRED';
  readonly durationMs: number;
  readonly dbCode?: string;
}

export interface MigrationLogger {
  log(line: string): void;
}

const ALLOWED_FIELDS = [
  'component',
  'triggerSource',
  'outcome',
  'reason',
  'finalUserStatus',
  'durationMs',
  'dbCode',
] as const;

export function toLogLine(entry: MigrationLog): string {
  const source = entry as MigrationLog & Record<string, unknown>;
  const clean: Record<string, string | number> = {};
  for (const key of ALLOWED_FIELDS) {
    const value = source[key];
    if (typeof value === 'string' || typeof value === 'number') {
      clean[key] = value;
    }
  }
  return JSON.stringify(clean);
}

/** The only `console` call in the migration package. It receives an already-redacted line. */
export const consoleLogger: MigrationLogger = {
  log(line: string): void {
    console.log(line);
  },
};
