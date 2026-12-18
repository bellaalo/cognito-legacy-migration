-- Sample legacy directory for the Cognito migration reference.
-- Fictional accounts only. This file stores bcrypt verifiers, not plaintext passwords.
-- Plaintext values for the demo are in sample-data/SAMPLE_CREDENTIALS.md.
--
-- The migration function looks users up with the statement in
-- src/migrate-user/postgres-store.ts. Keep this table compatible with that query.

CREATE TABLE legacy_users (
    id UUID PRIMARY KEY,
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    given_name TEXT,
    family_name TEXT,
    phone_number TEXT,
    email_verified BOOLEAN NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'disabled', 'dormant')),
    updated_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT legacy_users_email_unique UNIQUE (email),
    CONSTRAINT legacy_users_password_hash_bcrypt CHECK (password_hash ~ '^\$2[aby]\$[0-9]{2}\$')
);

CREATE UNIQUE INDEX legacy_users_email_lower_idx ON legacy_users (lower(email));

INSERT INTO legacy_users (
    id, email, password_hash, given_name, family_name, phone_number, email_verified, status, updated_at
) VALUES
    (
        '00000000-0000-4000-8000-000000000001',
        'ada@example.com',
        '$2b$10$PVZbZbOTgejSZqcLBXgvPuO6AfhHBTWH3zFYgSC14dt0.de4SzmkK',
        'Ada', 'Lovelace', '+12025550101', TRUE, 'active', to_timestamp(1767225600)
    ),
    (
        '00000000-0000-4000-8000-000000000002',
        'grace@example.com',
        '$2b$10$bMJRmUrfiP7ZYdt9I/x0OeQLT2k3UuP9d94TrIst6ta1Y.33KVJ8O',
        'Grace', 'Hopper', NULL, TRUE, 'active', to_timestamp(1767225601)
    ),
    (
        '00000000-0000-4000-8000-000000000003',
        'linus@example.com',
        '$2b$10$nvwy3vJb.586saKvXIkmY.BEoZELvv3QXr7wj6O20fBj.lGQ2KAzi',
        'Linus', 'Torvalds', NULL, TRUE, 'disabled', to_timestamp(1767225602)
    ),
    (
        '00000000-0000-4000-8000-000000000004',
        'edsger@example.com',
        '$2b$10$GcagleRyD50M3XjFBYjgMOfx9T5atRhaS2jZuYoET4vcNCg8glHNa',
        'Edsger', 'Dijkstra', NULL, TRUE, 'active', to_timestamp(1767225603)
    ),
    (
        '00000000-0000-4000-8000-000000000005',
        'ken@example.com',
        '$2b$10$QObL95fVbFInX7wKmhXVheYMkvE4LxSsyDiJimc9bKWZAb6Dcp6kO',
        'Ken', 'Thompson', NULL, TRUE, 'dormant', to_timestamp(1767225604)
    ),
    (
        '00000000-0000-4000-8000-000000000006',
        'radia@example.com',
        '$2b$10$yvVI44XU2j8078VfMWg/yeq0.t2wuLXbiXWtJog7ccl/4JsJWEtDK',
        'Radia', 'van, Dam', NULL, TRUE, 'dormant', to_timestamp(1767225605)
    ),
    (
        '00000000-0000-4000-8000-000000000007',
        'barbara@example.com',
        '$2b$10$OTWy9sCPU2U8v0Vh70eT4uRY2Seu4g2DYnWpG77uxFFhqr9U78AW.',
        'Barbara', 'Liskov', NULL, FALSE, 'dormant', to_timestamp(1767225606)
    );
