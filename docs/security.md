# Security notes

This stack illustrates controls for a migration window. It does not, by itself, satisfy any control, and it is not a production accreditation package. Sample data only.

Reviewed against the Cognito developer guide and NIST SP 800-63B-4 on 2026-12-05. NIST SP 800-53 Rev. 5 names are used in the mapping table. "Illustrated" means the demo lines up with the control's intent. It does not mean the control is met.

## KMS

The customer managed key has annual rotation enabled. It encrypts:

- The Secrets Manager secret that holds the legacy database credential (a generated placeholder in stub mode, the RDS-managed secret when `enableLegacyRds` is set).
- The migration function's CloudWatch log group.
- The optional RDS storage volume.

It does not encrypt the Cognito user directory. Cognito stores its own password verifiers. A customer managed key for Cognito shows up when you use a custom email or SMS sender, because Cognito encrypts the code with the AWS Encryption SDK. This demo suppresses the welcome message and uses Cognito's default email, so that key use is not configured.

The function role is allowed `kms:Decrypt` on this key only, and only when `kms:ViaService` is Secrets Manager. The key policy allows the account root and the CloudWatch Logs service principal for this account's log groups. The role is not written into the key policy. That avoids a CloudFormation cycle between the key, the secret, and the role, and it keeps the identity policy as the grant you can review on the role.

Destroying the stack schedules the key for deletion after 7 days.

## WAF

A regional web ACL is associated with the user pool through `AWS::WAFv2::WebACLAssociation`. Cognito does not have a separate association API. The association covers the classic hosted UI, managed login, and user-pool API endpoints. Cognito forwards a subset of the request. It does not forward the managed-login body.

Rules:

| Priority | Rule | Action | Why it is here |
| --- | --- | --- | --- |
| 10 | IP rate limit, 1000 per five minutes | Block | Example only. Replace it from your own baseline. A load test will trip it. |
| 20 | `AWSManagedRulesAmazonIpReputationList` | Use the group's actions | Address reputation. |
| 30 | `AWSManagedRulesKnownBadInputsRuleSet` | Use the group's actions | Known exploit payloads. |

`AWSManagedRulesCommonRuleSet` is not attached. Size and body rules in that group are a frequent false positive on API calls, and they do not see the managed-login body anyway. Watch sampled requests in `AWS/WAFV2` during the window before you tighten anything.

The first association sometimes returns `WAFUnavailableEntityException` until the web ACL has propagated. Redeploy if that happens. Propagation can take minutes.

WAF is not a substitute for removing `USER_PASSWORD_AUTH` when the window ends. During the window the password is sent to Cognito over TLS. SRP does not do that.

## `PreventUserExistenceErrors`

Both app clients set `PreventUserExistenceErrors` to `ENABLED`. The API default for a new client is `LEGACY`, which returns `UserNotFoundException` for a missing user. `ENABLED` is what this stack sets on purpose.

For `USER_PASSWORD_AUTH`, a missing user produces `NotAuthorizedException` ("Incorrect username or password") instead of `UserNotFoundException`. Forgot-password for a missing, disabled, or unreachable user returns simulated `CodeDeliveryDetails` or `InvalidParameterException`, alternating, rather than a clean "no such user."

The migrate-user trigger still runs when the user is absent. `ENABLED` does not skip migration. If the Lambda returns an empty response, Cognito returns a simulated failure. This function never returns an empty success. It either fills `userAttributes` or throws one generic error.

Imported users are a special case documented by Cognito: with this setting, sign-in does not return `PasswordResetRequiredException`. It returns the generic not-authorized error. The application must offer forgot-password anyway. See [bulk import](bulk-import.md).

The Lambda's own error string is always `User migration failed`, for a missing user, a bad password, a disabled user, and a directory outage. The reason code is only in the structured log, and that log has no username.

## Least privilege

![Trust boundaries and least privilege for the migration function and the CSV import role](diagrams/iam-trust.png)

Editable source: [diagrams/iam-trust.drawio](diagrams/iam-trust.drawio)

The migration function's role can:

- `logs:CreateLogStream` and `logs:PutLogEvents` on its log group and that group's streams.
- `secretsmanager:GetSecretValue` and `secretsmanager:DescribeSecret` on the one legacy secret.
- `kms:Decrypt` on the one key, via Secrets Manager.
- `xray:PutTraceSegments` and `xray:PutTelemetryRecords` on `*`. X-Ray does not support a resource ARN for those actions.
- When the optional VPC is enabled, the AWS managed `AWSLambdaVPCAccessExecutionRole` policy, which is what Lambda needs to manage the function's network interfaces.

The role cannot call `cognito-idp`. Cognito creates the user from the trigger response. The function does not need `AdminCreateUser` or `AdminSetUserPassword`, and granting them would let a directory bug write the pool directly.

Cognito invokes the function through a resource-based policy that allows `lambda:InvokeFunction` for `cognito-idp.amazonaws.com`, scoped to this user pool. That is the service principal AWS documents for the trigger. It is not an identity policy on the function.

The CSV import role is separate. It trusts `cognito-idp.amazonaws.com` and can write logs under `/aws/cognito/*` only, including log streams. It cannot read the legacy secret and it cannot be assumed by the function.

Stub mode still has the secret and the decrypt statement. The code does not call Secrets Manager unless `LEGACY_STORE=postgres`. The policy is the production shape, present so a reviewer can see it without enabling RDS.

App clients do not have a client secret. A confidential client must send `SECRET_HASH` and should be a different client. These two clients are public clients for the demo. Read attributes are email, given name, family name, phone number, and `custom:legacy_user_id`. The clients are not granted a write list.

Self-service sign-up is disabled.

## Passwords and the trigger

`USER_PASSWORD_AUTH` puts the password in the Lambda event. The AWS guide says not to log that event. The function's log writer drops every field outside a fixed list, unit tests fail if a sample password is logged, and the synthesized bundle test fails if a sample password is in the asset. The password remains on the event object that the function returns, because that is the trigger contract. It is not copied into `userAttributes`.

Legacy verifiers are bcrypt. Comparison uses `bcryptjs`. A missing user is compared against a dummy hash. Disabled users are not migrated even when the password matches.

Cognito will not enforce the pool password policy on the trigger. The function sets `RESET_REQUIRED` when the password is shorter than 15 characters. There is no breached-password blocklist in this function. SP 800-63B-4 section 3.1.1.2 requires that check when a password is set or changed. Cognito threat protection can do a compromised-credential check on the Plus feature plan. This stack is Essentials and does not enable it.

Composition rules are off, which matches the same section's requirement not to impose them. Periodic rotation is not configured.

## Logging and metrics

Each invocation writes one JSON line: component, trigger source, outcome, reason, duration of that invocation, and an optional five-character SQLSTATE. No email, username, password, or event body.

Import-job logs, per Cognito, identify users by CSV line number and do not include user data.

`SignUpSuccesses` is not emitted for user import or user migration. Do not alarm on that metric during the window and read a zero as "nobody migrated."

Useful published metrics, with no baseline attached:

| Namespace | Metric | What it is |
| --- | --- | --- |
| `AWS/Cognito` | `SignInSuccesses` | 1 when a token is issued, otherwise 0. Average is the success ratio. Sample count is the attempt count. Refresh is excluded. |
| `AWS/Cognito` | `SignInThrottles` | Throttled sign-in. |
| `AWS/Cognito` | `TokenRefreshSuccesses`, `TokenRefreshThrottles` | Refresh, separate from sign-in. |
| `AWS/Usage` | `CallCount`, `ThrottleCount` | Account-level category quotas. Dimensions include Service, Type, Resource, Class. |
| `AWS/Lambda` | Invocations, Errors, Throttles, Duration | The trigger function. |
| `LegacyMigrationDemo` | `UsersMigrated`, `UsersRejected`, `DependencyFailures` | Metric filters on the redacted log line. |

Threat-protection metrics (`CompromisedCredentialRisk`, `AccountTakeoverRisk`, `OverrideBlock`, `Risk`, `NoRisk`) are published for Plus pools. This pool will not publish them.

Alarms in the stack fire when any Lambda error, Lambda throttle, sign-in throttle, or directory failure is at least 1 in a minute. Missing data does not breach. Those are any-occurrence signals, not a service level objective from a test.

## NIST SP 800-53 Rev. 5 mapping

| Control | Name | What this reference illustrates | What it does not do |
| --- | --- | --- | --- |
| AC-2 | Account Management | Legacy status decides who is created. Disabled users are refused. Dormant users are an explicit import. | No joiner-mover-leaver process for a real organization. |
| AC-2(1) | Automated System Account Management | The trigger and the CSV job create accounts from the source directory. | No ongoing reconciliation after cutover. |
| AC-3 | Access Enforcement | Sign-up is off. Each client allows one authentication flow. | No application-level authorization. |
| AC-6 | Least Privilege | Function role is one secret, one key decrypt, one log group. Import role is `/aws/cognito/*` logs. No `cognito-idp` on the function. | VPC mode adds the AWS managed ENI policy, which is broader than a single subnet. |
| IA-2 | Identification and Authentication (Organizational Users) | The user pool is the target authenticator. | No federation, no PIV, no phishing-resistant authenticator requirement. |
| IA-5 | Authenticator Management | Pool minimum length 15, no composition rules, no periodic rotation. Short migrated passwords are `RESET_REQUIRED`. | No blocklist on password set or change. |
| IA-5(1) | Password-Based Authentication | Length-based policy aligned with SP 800-63B-4 for a single factor. bcrypt verifiers in the source. | The trigger path can accept a non-compliant password into `RESET_REQUIRED` rather than reject the user. Plus compromised-credential detection is off. |
| IA-6 | Authenticator Feedback | `PreventUserExistenceErrors` is enabled. The Lambda error string does not distinguish missing, wrong, and disabled. | Forgot-password delivery simulation is Cognito's behavior. Confirm it in a test pool. |
| IA-11 | Re-authentication | Access and ID tokens are 1 hour. Refresh tokens are 30 days. Revocation is enabled. | No step-up authentication. |
| SC-7 | Boundary Protection | Regional WAF on the user pool. Optional database has no public address and no NAT gateway. | The example rate limit is not tuned. |
| SC-8 | Transmission Confidentiality and Integrity | Clients talk to Cognito over TLS. The window uses `USER_PASSWORD_AUTH` and is meant to end. Post-cutover client is SRP. | `USER_PASSWORD_AUTH` still sends the password to Cognito. |
| SC-12 | Cryptographic Key Establishment and Management | Customer managed key, rotation on, alias, 7 day pending deletion. | The key does not wrap Cognito password verifiers. |
| SC-13 | Cryptographic Protection | bcrypt for the legacy verifier. KMS for the secret and logs. RDS storage encryption when RDS is enabled. | Sample hashes are cost 10, which is a demo cost. |
| SC-28 | Protection of Information at Rest | Secret, logs, and optional database use the CMK. | Cognito's own at-rest encryption is the service default. |
| AU-2 | Event Logging | Structured migration outcomes, Cognito metrics, import logs. | No organization-wide audit plan. |
| AU-3 | Content of Audit Records | Outcome, trigger, reason, duration, optional SQLSTATE. | User identity is intentionally absent from the Lambda log. Use a separate audited channel if you need it. |
| AU-9 | Protection of Audit Information | Log group is KMS-encrypted. Retention is 30 days. | No log archive, no object lock. |
| AU-12 | Audit Record Generation | The function writes one line per invocation. Metric filters count outcomes. | A crashed runtime can still emit a platform error. Those messages are kept generic. |
| SI-4 | System Monitoring | Dashboard and any-occurrence alarms. | No baseline, no success-rate alarm, no on-call routing. The topic has no subscription until you add one. |
| SI-10 | Information Input Validation | CSV writer rejects undocumented escape characters. SQL is parameterized. | The CSV is only as good as `get-csv-header` on the real pool. |
| CP-10 | System Recovery and Reconstitution | The [runbook](cutover-runbook.md) keeps the legacy store until decommission and can point the app back at it. | A password changed in Cognito after migration is not written back to the legacy store. |

## Operational cautions

- Freeze legacy password changes when the window opens. After a user is migrated, Cognito is the credential store for that user. A later change in the legacy table is ignored.
- Do not enable passwordless sign-in on this pool if you still need the trigger. Cognito does not call the trigger for passwordless authentication.
- Do not log `event` from a test harness pointed at a real pool. The unit tests use the fictional passwords on purpose.
- Refresh `src/migrate-user/rds-global-bundle.pem` from the Amazon RDS trust store when Amazon rotates those certificates. It is the public global bundle from `truststore.pki.rds.amazonaws.com`. The Postgres path verifies TLS against it.
