/**
 * Minimum length for a password that may be migrated as `CONFIRMED`.
 *
 * NIST SP 800-63B-4 section 3.1.1.2 requires passwords used as a single factor
 * to be at least 15 characters. MFA on this user pool is optional, so a
 * migrated user may authenticate with a password alone.
 *
 * Amazon Cognito does not enforce the user pool password policy during the
 * migrate-user trigger. A shorter password is still migrated, with
 * `finalUserStatus` `RESET_REQUIRED`, so the user must set a compliant password.
 *
 * @see https://pages.nist.gov/800-63-4/sp800-63b/authenticators/
 * @see https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-migrate-user.html
 */
export const MIN_PASSWORD_LENGTH = 15;

export function meetsPasswordPolicy(password: string): boolean {
  return password.length >= MIN_PASSWORD_LENGTH;
}
