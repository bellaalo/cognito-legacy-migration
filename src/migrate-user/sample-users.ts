import type { LegacyUser } from './types';

/**
 * Fictional directory used when `LEGACY_STORE=stub` (the default).
 *
 * These are sample accounts for this reference project. They are not real
 * people and the bcrypt verifiers are not credentials for any production
 * system. Plaintext values used to generate the verifiers are documented in
 * `sample-data/SAMPLE_CREDENTIALS.md` so a reviewer can exercise the trigger.
 * Those plaintext values are intentionally not imported by this module, so
 * they are not part of the Lambda bundle.
 *
 * bcrypt cost is 10, which is within the cost-12 maximum Amazon Cognito
 * documents for CSV password-hash import.
 */
export const sampleUsers: readonly LegacyUser[] = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    email: 'ada@example.com',
    passwordHash: '$2b$10$PVZbZbOTgejSZqcLBXgvPuO6AfhHBTWH3zFYgSC14dt0.de4SzmkK',
    givenName: 'Ada',
    familyName: 'Lovelace',
    status: 'active',
    emailVerified: true,
    phoneNumber: '+12025550101',
    updatedAtEpochSeconds: 1767225600,
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    email: 'grace@example.com',
    passwordHash: '$2b$10$bMJRmUrfiP7ZYdt9I/x0OeQLT2k3UuP9d94TrIst6ta1Y.33KVJ8O',
    givenName: 'Grace',
    familyName: 'Hopper',
    status: 'active',
    emailVerified: true,
    updatedAtEpochSeconds: 1767225601,
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    email: 'linus@example.com',
    passwordHash: '$2b$10$nvwy3vJb.586saKvXIkmY.BEoZELvv3QXr7wj6O20fBj.lGQ2KAzi',
    givenName: 'Linus',
    familyName: 'Torvalds',
    status: 'disabled',
    emailVerified: true,
    updatedAtEpochSeconds: 1767225602,
  },
  {
    id: '00000000-0000-4000-8000-000000000004',
    email: 'edsger@example.com',
    passwordHash: '$2b$10$GcagleRyD50M3XjFBYjgMOfx9T5atRhaS2jZuYoET4vcNCg8glHNa',
    givenName: 'Edsger',
    familyName: 'Dijkstra',
    status: 'active',
    emailVerified: true,
    updatedAtEpochSeconds: 1767225603,
  },
  {
    id: '00000000-0000-4000-8000-000000000005',
    email: 'ken@example.com',
    passwordHash: '$2b$10$QObL95fVbFInX7wKmhXVheYMkvE4LxSsyDiJimc9bKWZAb6Dcp6kO',
    givenName: 'Ken',
    familyName: 'Thompson',
    status: 'dormant',
    emailVerified: true,
    updatedAtEpochSeconds: 1767225604,
  },
  {
    id: '00000000-0000-4000-8000-000000000006',
    email: 'radia@example.com',
    passwordHash: '$2b$10$yvVI44XU2j8078VfMWg/yeq0.t2wuLXbiXWtJog7ccl/4JsJWEtDK',
    givenName: 'Radia',
    familyName: 'van, Dam',
    status: 'dormant',
    emailVerified: true,
    updatedAtEpochSeconds: 1767225605,
  },
  {
    id: '00000000-0000-4000-8000-000000000007',
    email: 'barbara@example.com',
    passwordHash: '$2b$10$OTWy9sCPU2U8v0Vh70eT4uRY2Seu4g2DYnWpG77uxFFhqr9U78AW.',
    givenName: 'Barbara',
    familyName: 'Liskov',
    status: 'dormant',
    emailVerified: false,
    updatedAtEpochSeconds: 1767225606,
  },
];
