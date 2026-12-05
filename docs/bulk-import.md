# Bulk CSV import for dormant users

Use this path for legacy users who did not sign in during the migration window. It does not replace the migrate-user trigger for people who still authenticate.

Checked against [Importing users into user pools from a CSV file](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-using-import-tool.html) on 2026-12-05.

## What the default file does

`npm run generate:import-csv` reads the fictional sample directory and writes `sample-data/dormant-users.csv`.

- Only `status = dormant` rows are included.
- The email must already be verified. This pool's only auto-verified attribute is email, and an import job will not create a user unless an auto-verified attribute is true. Unverified dormant users stay on the Lambda path or get fixed in the source data first.
- `password_hash` is present and empty. Create the job with `--password-hashing-algorithm BCRYPT`. Cognito documents that an empty hash imports that user with no password and sets `RESET_REQUIRED`.
- The file does not contain plaintext passwords.
- Commas inside values are escaped with a backslash. Values are not quoted. That is the Cognito rule, not RFC 4180.
- Usernames are the email address, matching a pool whose username attribute is email.
- `custom:legacy_user_id` is the legacy primary key.
- `cognito:mfa_enabled` is `FALSE`. The pool MFA setting is optional. Confirm this column against a one-row job if you later require MFA.
- The generator refuses more than 500,000 users and refuses a row longer than 16,000 characters. Those are the documented file limits. The documented file size limit is 100 MB.

The committed sample file is checked in tests against the generator so the two cannot drift.

## Hash import is opt-in

```bash
npx tsx src/import/cli.ts --include-password-hashes --out sample-data/dormant-users-with-hashes.csv
```

Cognito accepts bcrypt, scrypt, Argon2id, and PBKDF2-SHA256. For bcrypt it reads the cost and salt from the hash string and rejects a cost above 12. The script skips a hash it cannot parse and skips a cost above 12. Users it skips are absent from the file, not written with a bad hash.

A non-empty hash imports the user as `CONFIRMED`. Until that user signs in once with `USER_PASSWORD_AUTH` or `ADMIN_USER_PASSWORD_AUTH`, SRP will not work for them. Cognito rewrites the verifier after the first successful password check. This repository does not use hash import for dormant users. A dormant password is stale, and the CSV path is the reset path. Treat a file that contains hashes as sensitive, transfer it only to the presigned URL, and delete the local copy when the job finishes. Cognito documents that it removes the uploaded CSV from its temporary storage after the job.

## Header check

The generator's header matches this user pool: the standard import columns, `custom:legacy_user_id`, and `password_hash`. A real job must use the header from the deployed pool. Custom attributes and the service template can differ.

```bash
aws cognito-idp get-csv-header --user-pool-id "$USER_POOL_ID"
```

Diff that list against the first line of the CSV. Every returned column has to be present. Order does not matter. Empty cells are allowed. Do not start a large job until a one-row file has succeeded in a test pool.

## Create, upload, start

The stack outputs `UserImportLogRoleArn`. That role trusts `cognito-idp.amazonaws.com` and can write log groups and streams under `/aws/cognito/*` only. It is not the migration function's role. The migration function has no Cognito permissions and cannot start an import.

Only one import job can be active at a time per account.

```bash
USER_POOL_ID=$(aws cloudformation describe-stacks \
  --stack-name CognitoLegacyMigration \
  --query "Stacks[0].Outputs[?OutputKey=='UserPoolId'].OutputValue" \
  --output text)
ROLE_ARN=$(aws cloudformation describe-stacks \
  --stack-name CognitoLegacyMigration \
  --query "Stacks[0].Outputs[?OutputKey=='UserImportLogRoleArn'].OutputValue" \
  --output text)

aws cognito-idp create-user-import-job \
  --job-name dormant-reset-$(date -u +%Y%m%dT%H%M%SZ) \
  --user-pool-id "$USER_POOL_ID" \
  --cloud-watch-logs-role-arn "$ROLE_ARN" \
  --password-hashing-algorithm BCRYPT
```

Upload to the `PreSignedUrl` in the response. The header below is the one in the import documentation:

```bash
curl -v -T sample-data/dormant-users.csv \
  -H "x-amz-server-side-encryption:aws:kms" \
  "$PRE_SIGNED_URL"

aws cognito-idp start-user-import-job \
  --user-pool-id "$USER_POOL_ID" \
  --job-id "$JOB_ID"

aws cognito-idp describe-user-import-job \
  --user-pool-id "$USER_POOL_ID" \
  --job-id "$JOB_ID"
```

Do not run an import while a user-pool point-in-time recovery is in progress, and do not start a recovery while an import is running.

## How to read the result

CloudWatch log group names look like `{job-id}/{job-name}`. Cognito documents that the log refers to users by line number and that no user data is written. Lines are `SUCCEEDED`, `SKIPPED` (the user already exists), or `FAILED`.

A skipped line is expected for anyone the Lambda already migrated. Do not generate the CSV until the sign-in window has drained, or you will skip the active population and learn that only from the log.

## What the application must do after a reset-required import

With `PreventUserExistenceErrors` set to `ENABLED` on this client, a CSV-imported user who tries `USER_PASSWORD_AUTH` does not receive `PasswordResetRequiredException`. Cognito returns `NotAuthorizedException` with the message that the username or password was incorrect. Send that user through `ForgotPassword` and `ConfirmForgotPassword`. The imported email is verified, so Cognito has a destination for the code.

Managed login users use the forgot-password link instead of that API sequence.

If you imported hashes, those users are `CONFIRMED` and sign in with the existing password on `USER_PASSWORD_AUTH` until the first success. Do not point them at the SRP client first.

## Users this file will not fix

- Disabled legacy users. The Lambda also refuses them.
- Unverified emails, until the source row is verified or you add a verified phone and mark `phone_number_verified` true.
- Bcrypt cost above 12, if you chose hash import. Leave the hash empty for those rows, or let the Lambda migrate them at sign-in. The Lambda's bcrypt compare is not subject to the import cost cap. It is subject to the 5 second trigger limit.
