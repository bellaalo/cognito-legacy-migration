# Design decisions

This is a reference for how the pieces fit together. It is not a claim that the defaults are right for a production directory.

Behavior below was checked against the Amazon Cognito Developer Guide on 2026-12-05. The pages are linked from the [README](../README.md).

## Lazy migration, then a CSV for whoever never signed in

A user who still knows their password can move the first time they sign in. Cognito calls the migrate-user Lambda only when the user is not already in the pool, creates the profile from the Lambda response, and stores the password the user just submitted when `finalUserStatus` is `CONFIRMED`. Users who never show up are not in that path. The CSV job creates them later without copying a password, so their state is `RESET_REQUIRED`.

Importing every user up front, including active users, would force a password reset on people who could have kept their password. Leaving dormant accounts unimported leaves them unable to sign in after the legacy directory is read-only. The two paths cover those two populations. A dormant user who does sign in during the window is migrated by the Lambda and must be left out of the later CSV. Cognito records an existing user as skipped in the import log.

## `USER_PASSWORD_AUTH` is temporary, and it is a separate app client

Cognito invokes the migrate-user trigger for `USER_PASSWORD_AUTH`, `ADMIN_USER_PASSWORD_AUTH`, and `USER_AUTH` when that flow presents a password. It does not invoke the trigger for `USER_SRP_AUTH`, because the password never reaches the function, and it does not invoke it for passwordless sign-in.

The migration client therefore allows `USER_PASSWORD_AUTH` and refresh tokens. It does not allow `USER_SRP_AUTH` or choice-based `USER_AUTH`. Choice-based sign-in with `PreventUserExistenceErrors` enabled returns an authentication challenge for a username that does not exist, which is the wrong signal while the directory is still being filled.

A second client, `srp-post-cutover`, allows only `USER_SRP_AUTH` and refresh tokens. Cutover is a client-id change in the application. Rollback during the hold period points the application back at the migration client. The trigger is on the user pool, so it runs only for a client that is still allowed to send a password.

After the hold, remove `ALLOW_USER_PASSWORD_AUTH` from the migration client. SRP does not send the password to Cognito or to the Lambda.

## Password policy is not applied by Cognito during migration

The trigger documentation says Cognito accepts the submitted password even when it misses the pool policy, so that migration can finish. It also says to enforce the policy in the function and to set `finalUserStatus` to `RESET_REQUIRED` when the password does not qualify.

This function does that for length. NIST SP 800-63B-4 section 3.1.1.2 requires 15 characters when a password is a single factor. MFA here is optional, so a migrated user may be single-factor, and the pool minimum is 15 with no composition rules. A shorter password is still migrated, because rejecting it would strand the user, but the status is `RESET_REQUIRED`.

`UserMigration_ForgotPassword` omits `finalUserStatus`. The AWS sample for that trigger source sets attributes and `messageAction` only. The user is about to set a new password with the reset code.

`messageAction` is `SUPPRESS` on both trigger sources. If it is omitted, Cognito sends the new-user welcome message. Forgot-password should send the reset code, not a second welcome message.

`forceAliasCreation` is `false`. An email that already belongs to another user fails the migration instead of moving the alias.

## Disabled, dormant, and unverified users

A disabled legacy row is not created in Cognito. The client error is the same generic failure as a wrong password.

A dormant row can still migrate if that person signs in or finishes forgot-password. Dormant in this model means "candidate for the CSV if they never appear," not "forbidden to migrate."

Forgot-password migration requires a verified email. Cognito sends the reset code to an email or phone marked verified in the Lambda response. An unverified row is rejected there. The same row is omitted from the CSV, because this pool's only auto-verified attribute is email and the import job requires that attribute to be true. The authentication trigger can still migrate them with `email_verified` set to the string `"false"`.

## The legacy store is a stub unless you ask for Postgres

`cdk deploy` with no extra context ships the sample directory inside the function (`LEGACY_STORE=stub`). That is what CI synthesizes and what a reviewer can deploy without a database. The sample passwords are not in that bundle.

`cdk deploy -c enableLegacyRds=true` adds a private Postgres instance, places the function in isolated subnets, and sets `LEGACY_STORE=postgres`. There is no NAT gateway. Interface endpoints cover Secrets Manager, KMS, and CloudWatch Logs. The function's security group may open 5432 to the database and 443 to those endpoints. This path is the production shape, and it is also the expensive one. It is off by default so a demo does not create a VPC, three interface endpoints, and an RDS instance by surprise.

The SQL client uses a parameterized statement. Unit tests assert the email is bound as `$1` and is not concatenated into the statement.

## TypeScript for the function and the stack

The function is TypeScript, bundled by esbuild through `NodejsFunction`. `bcryptjs` is pure JavaScript, so bundling does not need Docker or a native module. CI can synthesize the asset on a stock runner. A production load test that shows bcrypt dominating the 5 second trigger budget can swap in a native verifier. This repo does not contain that measurement.

The Cognito trigger has to return within 5 seconds. That limit is not configurable. The RDS client therefore uses a 1.5 second connection timeout and a 1.5 second statement timeout, which leaves time for one bcrypt compare. The sample hashes use cost 10 so unit tests finish quickly and so they stay under the cost-12 CSV import maximum.

## Fail closed, and one error string

Every terminal failure throws `User migration failed`. The log line carries the reason (`not_found`, `bad_password`, `disabled`, `unverified_contact`, `legacy_store_unavailable`, and so on). The thrown error does not. A directory outage does not migrate the user and does not return attributes. A missing user still pays one bcrypt compare against a dummy hash so the function's runtime is closer to a real compare. That is a mitigation, not a proof against timing.

The log writer accepts a fixed field list and drops anything else. The function does not log the event, the password, the email, or the username. X-Ray tracing is on, and the code does not add the event as trace metadata. Lambda will still record the invocation itself.

## `custom:legacy_user_id`

The pool defines an immutable string attribute, 1 to 64 characters, and the function copies the legacy primary key into `custom:legacy_user_id`. Custom attributes cannot be removed later, and the length bounds cannot be relaxed in place. Change them before any real pool is created. The CSV header includes the same column.

The pool uses the email address as the username (`UsernameAttributes: email`). On that configuration the trigger response omits `username`. Alias pools have a different rule: the response must write the submitted alias onto the alias attribute and supply a separate `username`. This stack does not use alias attributes.

## Dormant CSV leaves `password_hash` empty

Cognito can import bcrypt, scrypt, Argon2id, and PBKDF2-SHA256 hashes. Bcrypt cost must be 12 or less. Users imported with a hash are `CONFIRMED`, and they cannot use SRP until the first successful password sign-in rewrites the verifier.

That feature is real, and the script can fill the column with `--include-password-hashes`. It is not the default for dormant users. A dormant password is stale, the pool policy was not enforced when the hash was created, and the point of the CSV path in this design is a reset. Empty `password_hash` values, on a job created with `--password-hashing-algorithm BCRYPT`, are defined as `RESET_REQUIRED`.

`PreventUserExistenceErrors` changes the client-visible error for those imported users: Cognito returns `NotAuthorizedException` ("Incorrect username or password") instead of `PasswordResetRequiredException`. The application has to offer the forgot-password flow after a failed password sign-in during this phase. It cannot wait for `PasswordResetRequiredException`. The migration-trigger docs still name `PasswordResetRequiredException` for a Lambda response of `RESET_REQUIRED`. Confirm that case in a test pool before cutover. This repo does not claim they are the same.

## WAF, feature plan, and what is deliberately absent

The web ACL is regional and associated with the user pool. The rate-based rule blocks at 1000 requests per five-minute window per IP. That number is an example so the template has a valid rule. It is not a measured threshold. `AWSManagedRulesCommonRuleSet` is not attached. Its body rules are a common source of false positives, and Cognito does not forward the managed-login body to WAF. IP reputation and known-bad-inputs are attached. Sampled requests should be watched during the window.

The user pool feature plan is Essentials. Threat-protection metrics (`CompromisedCredentialRisk`, `AccountTakeoverRisk`, and the related metrics) require Plus. Plus is not enabled, because this demo should not turn on that plan by default. SP 800-63B-4 also requires a blocklist check when a password is set or changed. This stack does not implement that check. Both gaps are called out in the [security notes](security.md).

Self-service sign-up is off. New accounts during the window are created in Cognito, not in the legacy table. The legacy table is a read path for people who are not in the pool yet.

## Demo resources are destroyable

The user pool, key, secret, and log group use a delete removal policy, and deletion protection is off. `cdk destroy` can remove the demo. A production pool would turn deletion protection on and retain the key and the directory. The KMS key still waits out a 7 day pending window after destroy. The optional database deletes automated backups.

## What this project will not pretend to know

There is no measured error rate, latency, or throughput in the repository. Alarm thresholds are "at least one error, throttle, or directory failure." A success-rate alarm has to be built from a baseline this repo does not have. See [load testing](load-testing.md).
