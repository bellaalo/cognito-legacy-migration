# Load-test notes

This file is a method. It is not a report. The repository contains no measured latency, throughput, error rate, or concurrency result, and it should stay that way unless you add a dated report from a test you actually ran, with the account and the pool identified.

## Limits that are properties of the service, not of this demo

These are from the Cognito developer guide as reviewed on 2026-12-05. They are constraints, not performance results.

- The migrate-user trigger is synchronous. The function must respond within 5 seconds. You cannot raise that limit. A slow call may be retried. An invoke failure in the HTTP 500-599 range is not retried.
- The function timeout in this stack is 5 seconds so the platform and the function agree. Memory is 512 MB. That memory size is a starting configuration, not a tuned size.
- Sample bcrypt hashes use cost 10. CSV bcrypt import rejects a cost above 12. A higher cost makes the compare slower and can exhaust the 5 second budget once you add a database round trip. Measure that in your account before you raise the cost.
- A CSV file is at most 500,000 users, 100 MB, and 16,000 characters per row.
- Only one user import job can be active per account at a time.
- `SignInSuccesses` counts token issuance. It does not count refresh. `SignUpSuccesses` is not emitted for migration or CSV import.
- `CallCount` and `ThrottleCount` in `AWS/Usage` are account-and-Region category quotas, shared by every user pool in that account. Look up the current value in Service Quotas. It is not copied here because quotas change.

## What to exercise

Run this against a non-production pool. The example WAF rate rule blocks at 1000 requests per five minutes per IP. A load generator behind one address will hit that rule and you will measure WAF, not Cognito. For the test, set that rule to count or raise the limit, and put it back afterward. Say which you did in the report.

Cases worth separating, because they do different work:

| Case | Why it is different |
| --- | --- |
| First sign-in, user absent, password correct | Invoke, legacy read, bcrypt, Cognito writes the user and issues tokens. |
| First sign-in, password wrong | Invoke, bcrypt, no user written. |
| Sign-in, user already migrated | No Lambda invoke. Password auth against Cognito only. |
| Forgot-password, user absent | Invoke, lookup, no bcrypt of the user's password, then Cognito sends a code. |
| Refresh | `TokenRefreshSuccesses`, not `SignInSuccesses`. |
| Already-migrated user on the SRP client | No password to the function. Different crypto on the client. |

Also run a cold-start pass. The bundle includes `bcryptjs` and, on the Postgres path, `pg`. Cold start is part of the 5 second budget.

On the Postgres path, confirm the connection timeout (1.5 seconds) and the statement timeout (1.5 seconds) fire before the trigger limit, and that a dead database increments `DependencyFailures` rather than creating users.

## What to record if you run a test

Record the date, Region, pool id, client id, feature plan, WAF rule state, `LEGACY_STORE`, bcrypt cost, Lambda memory, and whether the execution environment was cold. Then record, from CloudWatch, not from a guess:

- `AWS/Lambda` Duration (Maximum and p99 if you compute it), Errors, Throttles, ConcurrentExecutions, Invocations.
- `AWS/Cognito` `SignInSuccesses` Average and Sum, `SignInThrottles` Sum, for the client under test.
- `LegacyMigrationDemo` `UsersMigrated`, `UsersRejected`, `DependencyFailures`.
- `AWS/Usage` `ThrottleCount` for the Cognito user-pool category, so you can see if you hit the account quota.
- WAF sampled requests, so a block is not mistaken for a Cognito error.

Stop the test if Lambda errors or `DependencyFailures` increase, or if `ThrottleCount` moves and the pool shares an account with anything you care about. Those are stop conditions, not a target error rate.

## Tools

Any client that can call `InitiateAuth` with `USER_PASSWORD_AUTH` is enough. Keep the script out of this repository unless it refuses to run without an explicit opt-in and a non-production pool id. A generator pointed at the sample passwords in a shared account is how a demo becomes an incident.

Do not publish a chart from a laptop run against a stub and describe it as the capacity of Cognito.

## What not to conclude

- A green unit test says the response shape is right. It says nothing about duration under load.
- The 1000-request WAF limit is not a capacity finding.
- The any-occurrence alarms are not an error budget.
- Cost 10 on a stub store is not evidence that cost 12 against RDS in another Region will finish in 5 seconds.
