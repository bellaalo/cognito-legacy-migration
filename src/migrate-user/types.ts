export type FinalUserStatus = 'CONFIRMED' | 'RESET_REQUIRED';

export type LegacyStatus = 'active' | 'disabled' | 'dormant';

/** Fictional legacy directory row. `passwordHash` is a bcrypt verifier, never a plaintext password. */
export interface LegacyUser {
  readonly id: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly givenName: string;
  readonly familyName: string;
  readonly status: LegacyStatus;
  readonly emailVerified: boolean;
  readonly phoneNumber?: string;
  readonly updatedAtEpochSeconds: number;
}

/**
 * Subset of the Cognito migrate-user trigger event this function reads.
 * The live event also carries `request.password` for `UserMigration_Authentication`.
 * Callers must not log the event.
 *
 * @see https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-migrate-user.html
 */
export interface MigrateUserTriggerEvent {
  version?: string;
  triggerSource?: string;
  region?: string;
  userPoolId?: string;
  userName?: string;
  callerContext?: unknown;
  request?: {
    password?: string;
    validationData?: Record<string, string>;
    clientMetadata?: Record<string, string>;
  };
  response?: MigrateUserResponse;
}

export interface MigrateUserResponse {
  userAttributes?: Record<string, string>;
  finalUserStatus?: FinalUserStatus;
  messageAction?: 'SUPPRESS';
  desiredDeliveryMediums?: string[];
  forceAliasCreation?: boolean;
  enableSMSMFA?: boolean;
}

export type AuthOutcome =
  | { readonly outcome: 'match'; readonly user: LegacyUser }
  | { readonly outcome: 'not_found' }
  | { readonly outcome: 'bad_password' }
  | { readonly outcome: 'disabled'; readonly user: LegacyUser }
  | { readonly outcome: 'unavailable'; readonly dbCode?: string };

export interface LegacyStore {
  authenticate(username: string, password: string): Promise<AuthOutcome>;
  lookup(username: string): Promise<AuthOutcome>;
}
