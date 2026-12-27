# Cutover runbook

Zero downtime here means the application starts sending sign-in to Cognito before the users exist in the pool. The first successful password sign-in creates the user. There is no outage window where the directory is offline and the application is waiting. There is a product change: the application must use `USER_PASSWORD_AUTH` on the migration client until that user exists.

This runbook does not include a numeric drain threshold, error budget, or latency target. Set those from your own baseline. This repository has no measured traffic.

![Cutover phases for the migration window](diagrams/cutover-phases.png)

Editable source: [diagrams/cutover-phases.drawio](diagrams/cutover-phases.drawio)

## Before you start

- Deploy the stack in a non-production account and run the sample users in [SAMPLE_CREDENTIALS.md](../sample-data/SAMPLE_CREDENTIALS.md) through the migration client. Ada should come back `CONFIRMED`. Edsger should come back `RESET_REQUIRED`. Linus should not be created. A wrong password and an unknown email should look the same to the client.
- The legacy table is readable by the function for the whole window. Writes of new passwords to that table stop when the window opens.
- New accounts are created in Cognito. Self-service sign-up on this pool is off, so the application uses your admin or sign-up path against Cognito, not an insert into `legacy_users`.
- Subscribe the `AlarmTopicArn` stack output before the window. The topic is created with no subscription.
- Tell support what a generic `NotAuthorizedException` means during the window. It can be a wrong password, a missing user the Lambda rejected, or a disabled user. Directory outages show up as Lambda errors and `DependencyFailures`, not as a distinct client error.
- Confirm the app handles both tokens and `PasswordResetRequiredException` on the authentication trigger. Confirm separately, in the test pool, what `PreventUserExistenceErrors` does to that exception. For CSV-imported users the documented result is a generic not-authorized error, not `PasswordResetRequiredException`.

## Phase 0 — Deploy, no traffic

Deploy the stack. Leave the application on the legacy authenticator.

Check:

- User pool id, migration client id, and post-cutover client id are in the stack outputs.
- The migration client's explicit auth flows include `ALLOW_USER_PASSWORD_AUTH` and `ALLOW_REFRESH_TOKEN_AUTH`, and do not include `ALLOW_USER_SRP_AUTH`.
- A synthetic sign-in for a sample user creates exactly one Cognito user and a log line with `outcome` `migrated` and no password.
- `DependencyFailures` is zero while the stub or the database is healthy.

Rollback: `cdk destroy` if nothing real has been migrated. If you already migrated a real user, do not destroy the pool to roll back. Use phase 2's application rollback instead. Destroying the pool deletes migrated users.

## Phase 1 — Prove the trigger on a copy of production data

Point a test pool at a read-only copy of the legacy directory (`LEGACY_STORE=postgres` or a restored snapshot). Do not point the test function at the production writer.

Check the cases in phase 0 against real rows: a normal user, a short password, a disabled user, a dormant user, an unknown user, and a forgot-password for a verified email. Time the Lambda duration in that account. The platform limit is 5 seconds and it is not configurable. If the directory or bcrypt cannot finish inside it, fix that before phase 2. Cognito may retry a slow call. It does not retry an invoke error in the HTTP 500-599 range from Lambda's invoke path.

Rollback: delete the test pool. Production traffic has not moved.

## Phase 2 — Open the window

1. Stop password changes and new-user inserts on the legacy store.
2. Release the application so sign-in uses `InitiateAuth` with `USER_PASSWORD_AUTH` and the migration client id.
3. Users already in the pool authenticate without the Lambda. Users who are not in the pool cause Cognito to invoke it.
4. Forgot-password for a user who is not in the pool also invokes the Lambda (`UserMigration_ForgotPassword`), then Cognito sends the reset code. The function does not see a password on that call.

Watch, in the account you deployed, not from numbers in this repo:

- `AWS/Cognito` `SignInSuccesses` (Average and Sum) and `SignInThrottles` for the migration client.
- `AWS/Lambda` Errors, Throttles, Duration, and ConcurrentExecutions for the function.
- `LegacyMigrationDemo` `UsersMigrated`, `UsersRejected`, `DependencyFailures`.
- The WAF sampled requests. The example rate limit is 1000 per five minutes per IP and will block a busy NAT or a test harness.

`SignUpSuccesses` stays quiet for migration and for CSV import. That is documented. Do not read it as a failed cutover.

Rollback: point the application back at the legacy authenticator. Users who already migrated still exist in Cognito. Their legacy row still has the old verifier, which works only if they have not changed the password in Cognito since migration. Passwords changed in Cognito during the window are not written back. Keep a list of those users (Cognito can tell you who has a `custom:legacy_user_id`) before you tell anyone the legacy password is authoritative again. Leave the pool and the function in place.

## Phase 3 — Dormant import

When sign-in traffic no longer represents people you still expect to lazy-migrate, generate the CSV from the legacy rows that are still absent from the pool. The sample generator is the pattern, not the query you run against production. Exclude anyone already in the pool. Cognito will skip existing users and continue, and the log will say `SKIPPED`, but a file full of skips is a sign the extract was wrong.

Follow [bulk import](bulk-import.md). Default is an empty `password_hash` and `RESET_REQUIRED`.

Rollback: you cannot unimport cleanly. Disable the imported users (`AdminDisableUser`) if the file was wrong, fix the file, and import the missing rows. Do not delete the pool.

## Phase 4 — Drain

Define "drained" from your baseline before the window starts. A shape that is usually enough, stated without a number:

- `UsersMigrated` for `UserMigration_Authentication` has fallen to the residual you agreed, for the duration you agreed.
- `DependencyFailures` is zero across that same period.
- Lambda errors are zero across that period.
- The dormant import job has finished and its failed-line count is understood.

If you cannot say what residual is acceptable, you are not ready to leave the window. Do not copy a percentage from anywhere in this repository. There isn't one.

Rollback: stay on the migration client. There is nothing to undo in this phase.

## Phase 5 — Cut over to SRP

1. Release the application on the post-cutover client (`USER_SRP_AUTH` only).
2. Keep the migration client and the trigger for the hold period you agreed, so a bad release can be pointed back.
3. Users who were imported with an empty hash still need forgot-password. SRP will not set their first password for them. Do not send that population to the SRP client until they have a password.
4. Users imported with a hash, if you chose that option, also cannot use SRP until one successful `USER_PASSWORD_AUTH`.

Rollback: point the application back at the migration client. The trigger is still on the pool. Users not yet in the pool can migrate again. Users already in the pool sign in with the password Cognito holds.

## Phase 6 — Close the window

After the hold:

1. Update the migration client and remove `ALLOW_USER_PASSWORD_AUTH`.
2. Remove the user-migration trigger from the pool when you are sure no client can send a password flow.
3. Keep the legacy table read-only until you have reconciled `custom:legacy_user_id` against the source primary keys and you accept the delta.
4. Then revoke the function's network path and secret, and archive or drop the legacy credential store under your own retention rule.

Rollback from this phase is a redeploy of the trigger and the password auth flow, plus the legacy table still being readable. Once the legacy table is gone, rollback is a Cognito password reset, not a migration. Do not drop the table in the same change that removes the trigger.

## Monitoring during the window

The dashboard name is `cognito-legacy-migration`. It graphs the metrics above. It does not contain a recorded baseline annotation.

Page on the any-occurrence alarms already in the stack:

- Lambda errors
- Lambda throttles
- `SignInThrottles` on the migration client
- `DependencyFailures`

Add, from your baseline, a `SignInSuccesses` alarm using the Average statistic or metric math (`Sum` of successes versus `SampleCount` of attempts). The Cognito metrics page describes those statistics. Put the threshold in the alarm you create from observed traffic. Do not put it in this repo after the fact and call it a result of this project.

Account-level `AWS/Usage` `ThrottleCount` matters because the quota is per account and Region, across user pools, not per pool. A load test in the same account as production shares that quota.

## Known sharp edges

- Two concurrent first sign-ins for the same absent user can race. Cognito's own guide says the user may or may not have been created if the call fails, and the user should try again. The function is safe to retry: a second call after a successful create does not run, because the user exists.
- `USER_PASSWORD_AUTH` on a shared NAT address can look like one IP to the example WAF rate rule.
- Password changes during the window belong in Cognito for users who exist there. The legacy store is read-only for credentials from phase 2 on.
- Hash-imported users and `RESET_REQUIRED` users are different populations. Do not mix them in one client rollout.
