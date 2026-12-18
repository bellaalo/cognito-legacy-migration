import type { LegacyUser } from './types';

/**
 * Cognito stores trigger attribute values as strings. `email_verified` must be
 * the string `"true"` or `"false"`, not a boolean.
 *
 * This pool uses the email address as the username, so the response omits
 * `username`. On an email-as-username pool the username must match the request
 * or be omitted.
 */
export function toUserAttributes(user: LegacyUser): Record<string, string> {
  const attributes: Record<string, string> = {
    email: user.email.trim().toLowerCase(),
    email_verified: user.emailVerified ? 'true' : 'false',
    'custom:legacy_user_id': user.id,
  };
  if (user.givenName) {
    attributes.given_name = user.givenName;
  }
  if (user.familyName) {
    attributes.family_name = user.familyName;
  }
  if (user.phoneNumber) {
    attributes.phone_number = user.phoneNumber;
  }
  return attributes;
}
