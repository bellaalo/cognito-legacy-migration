# Zero-downtime migration from a legacy SQL user store to Amazon Cognito

> **Reference / demo implementation.** The users, passwords, and bcrypt hashes in this repository are sample data for a fictional directory. This is not production client code, it is not a migration of a real user population, and it does not report measured latency, error rates, or throughput.

The application starts sending sign-in to Cognito while the legacy directory is still the system of record for anyone who has not signed in yet. Cognito calls a migrate-user Lambda only when the user is absent. A correct password creates the Cognito user in that request. People who never show up are imported later from a CSV, without their password, and must reset.

Infrastructure is AWS CDK (TypeScript). The trigger is TypeScript. Tests and `cdk synth` run without an AWS account. Deploy is optional.

## Architecture

```mermaid
flowchart TD
  app["App on the migration client"]
  later["App on the SRP client"]
  waf["AWS WAF web ACL"]
  pool["Cognito user pool"]
  mig["Client: USER_PASSWORD_AUTH"]
  srp["Client: USER_SRP_AUTH"]
  fn["Migrate-user Lambda"]
  stub["Embedded sample directory"]
  db["Optional private Postgres"]
  secret["Secrets Manager secret"]
  key["Customer managed KMS key"]
  logs["CloudWatch Logs and metrics"]
  csv["Dormant-user CSV import"]

  app --> waf
  later --> waf
  waf --> pool
  mig --> pool
  srp --> pool
  pool -->|"user absent, password flow or forgot-password"| fn
  fn --> stub
  fn --> db
  key --> secret
  key --> logs
  secret --> fn
  fn --> logs
  pool --> logs
  csv -->|"empty password_hash, RESET_REQUIRED"| pool
```

```mermaid
sequenceDiagram
  participant App
  participant Cognito
  participant Lambda
  participant Legacy
  App->>Cognito: InitiateAuth USER_PASSWORD_AUTH
  alt User already in the pool
    Cognito-->>App: Tokens or an authentication error
  else User not in the pool
    Cognito->>Lambda: UserMigration_Authentication
    Lambda->>Legacy: Parameterized lookup and bcrypt compare
    Lambda-->>Cognito: Attributes, CONFIRMED or RESET_REQUIRED, SUPPRESS
    Cognito-->>App: Tokens, or a reset-required outcome
  end
```

Forgot-password for an absent user is the same Lambda with `UserMigration_ForgotPassword`. That event has no password. The function looks the user up, returns attributes, and sets `messageAction` to `SUPPRESS`. Cognito sends the reset code.

## Behavior this project relies on

Checked against the Cognito developer guide on 2026-12-05:

- [Migrate user Lambda trigger](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-migrate-user.html)
- [Importing users with a user migration Lambda trigger](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-import-using-lambda.html)
- [Importing users from a CSV file](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-using-import-tool.html)
- [Managing user existence error responses](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pool-managing-errors.html)
- [User pool metrics in CloudWatch](https://docs.aws.amazon.com/cognito/latest/developerguide/metrics-for-cognito-user-pools.html)
- [Associating AWS WAF with a user pool](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-waf.html)
- [Lambda trigger timing](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-working-with-lambda-triggers.html)

The short version:

- The trigger runs for `USER_PASSWORD_AUTH`, `ADMIN_USER_PASSWORD_AUTH`, and `USER_AUTH` with a password. It does not run for `USER_SRP_AUTH` or for passwordless sign-in. It runs only when the user is not already in the pool.
- `finalUserStatus` `CONFIRMED` keeps the password the user just typed. If you do not set `CONFIRMED`, Cognito uses `RESET_REQUIRED`. Cognito does not enforce the pool password policy on this trigger. This function sets `RESET_REQUIRED` when the password is shorter than 15 characters.
- `messageAction` `SUPPRESS` stops the new-user welcome message. The forgot-password path omits `finalUserStatus`, matching the AWS sample for that trigger source.
- Do not log the event. It contains the password on the authentication trigger. This function logs a fixed field list and nothing else.
- The trigger must return within 5 seconds. That limit is not configurable.
- CSV import does not take a plaintext password. An empty `password_hash`, on a job that declares `BCRYPT`, imports the user as `RESET_REQUIRED`. A real bcrypt hash (cost 12 or less) imports the user as `CONFIRMED`, and SRP does not work for that user until the first password sign-in. This project uses the empty-hash path for dormant users.
- With `PreventUserExistenceErrors` enabled, a CSV-imported user in `RESET_REQUIRED` gets `NotAuthorizedException`, not `PasswordResetRequiredException`.
- `SignUpSuccesses` is not emitted for migration or for CSV import.

## Layout

| Path | What it is |
| --- | --- |
| `bin/app.ts`, `lib/` | CDK stack: user pool, two app clients, Lambda, KMS, secret, WAF, alarms, import role. Optional private Postgres. |
| `src/migrate-user/` | Trigger. Stub directory by default. Postgres implementation behind `LEGACY_STORE=postgres`. |
| `src/import/` | Dormant-user CSV generator. |
| `schema/legacy_users.sql` | Sample table and bcrypt verifiers. No plaintext passwords. |
| `sample-data/` | Fictional passwords and the generated CSV. |
| `docs/cutover-runbook.md` | Phases, rollback, what to watch. |
| `docs/bulk-import.md` | CSV job, including the presigned upload. |
| `docs/load-testing.md` | How to test, and what this repo refuses to invent. |
| `docs/security.md` | KMS, WAF, `PreventUserExistenceErrors`, IAM, NIST SP 800-53 mapping. |
| `docs/design-decisions.md` | Why the window, the two clients, the stub, and the empty hash column exist. |

## Prerequisites

- Node.js 22 or newer.
- An AWS account only if you deploy. CI does not deploy.
- For a deploy: credentials that can create the resources in the stack, and `CDK_DEFAULT_ACCOUNT` plus `CDK_DEFAULT_REGION` if you want the stack bound to that environment. An unbound `cdk synth` works without them.

Docker is not required. The function is bundled with esbuild.

## Setup

```bash
npm ci
npm test
npm run lint
npx cdk synth
```

`npm test` covers the trigger (both trigger sources, disabled users, short passwords, redacted logs), the CSV writer, the parameterized SQL, and the synthesized template. One test fails if a sample password appears in the bundled function.

Regenerate the dormant CSV:

```bash
npm run generate:import-csv
```

## Deploy

```bash
export CDK_DEFAULT_ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
export CDK_DEFAULT_REGION=us-east-1
npx cdk bootstrap   # once per account and Region
npx cdk deploy
```

The default deploy uses the embedded sample directory. It still creates a KMS key, an encrypted placeholder secret, a user pool, two clients, a WAF web ACL, a dashboard, and an alarm topic with no subscription. WAF and the key have ongoing charges. See the AWS pricing pages. This README does not quote prices.

The first WAF association can fail with `WAFUnavailableEntityException` until the web ACL has propagated. Deploy again if that happens.

Optional legacy database, private subnets, no NAT gateway, interface endpoints for Secrets Manager, KMS, and logs:

```bash
npx cdk deploy -c enableLegacyRds=true
```

Load `schema/legacy_users.sql` into that database yourself. The stack does not run the SQL. Turning this context on creates RDS, a VPC, and interface endpoints, which cost more than the stub. Leave it off unless you are exercising the Postgres path.

Stack outputs include the user pool id, both client ids, the function ARN, the import role ARN, and the secret ARN.

Try a sample user only against a pool you just deployed for this demo:

```bash
aws cognito-idp initiate-auth \
  --auth-flow USER_PASSWORD_AUTH \
  --client-id "$MIGRATION_CLIENT_ID" \
  --auth-parameters USERNAME=ada@example.com,PASSWORD='sample-Ada-password-1'
```

The password is the fictional one in [sample-data/SAMPLE_CREDENTIALS.md](sample-data/SAMPLE_CREDENTIALS.md).

## Tear down

```bash
npx cdk destroy
```

The user pool, secret, log group, and optional database are created with delete policies so the demo can be removed. The KMS key then sits in a 7 day pending-deletion window. Deletion protection is off on purpose. Do not point this stack at a pool you need to keep.

Destroying the pool deletes users who have already been migrated. If that is not acceptable, stop and follow the rollback notes in the [runbook](docs/cutover-runbook.md) instead of destroying the stack.

## Design decisions

The long form is [docs/design-decisions.md](docs/design-decisions.md). The decisions that change how you use the demo:

- Two app clients. The migration client is `USER_PASSWORD_AUTH` only, plus refresh. The post-cutover client is `USER_SRP_AUTH` only, plus refresh. Both set `PreventUserExistenceErrors` to `ENABLED`.
- The pool username is the email address. The trigger response does not set `username`. The legacy primary key is stored in immutable `custom:legacy_user_id`.
- Feature plan is Essentials. Threat-protection metrics need Plus and are not enabled. The security notes say what that leaves uncovered, including the SP 800-63B-4 password blocklist.
- Password minimum is 15 characters, with no composition rules, because a password on this pool may be a single factor (MFA is optional TOTP).
- Dormant CSV import leaves `password_hash` empty so those users are `RESET_REQUIRED`. `--include-password-hashes` exists for the documented bcrypt import path and is not the default.
- The function never logs the event. A unit test and a bundle scan enforce that for the sample passwords.

## License

[MIT](LICENSE).
