# Sample credentials

These accounts are fictional. The email addresses are on `example.com`. The passwords exist so a reviewer can exercise the migrate-user function and the unit tests. Do not reuse them anywhere else. They are not imported by the Lambda bundle. The bundle test fails if any of these strings appear in the synthesized function.

| Email | Password | Status | What the demo does with it |
| --- | --- | --- | --- |
| `ada@example.com` | `sample-Ada-password-1` | active | `CONFIRMED` on `UserMigration_Authentication` |
| `grace@example.com` | `sample-Grace-password-2` | active | Forgot-password lookup |
| `linus@example.com` | `sample-Linus-password-3` | disabled | Rejected. No Cognito user is created |
| `edsger@example.com` | `tiny-secret` | active | Password is shorter than 15 characters, so the trigger returns `RESET_REQUIRED` |
| `ken@example.com` | `sample-Ken-password-4` | dormant | Included in the default CSV with an empty `password_hash` |
| `radia@example.com` | `sample-Radia-password-5` | dormant | Included in the default CSV. The family name contains a comma |
| `barbara@example.com` | `sample-Barbara-password-6` | dormant, email not verified | Omitted from the CSV. Forgot-password migration is rejected |

The bcrypt verifiers (cost 10) live in `src/migrate-user/sample-users.ts` and in `schema/legacy_users.sql`. Cost 10 is under the cost-12 maximum Amazon Cognito documents for CSV bcrypt import.

`updated_at` for every row is a fixed instant on 2026-01-01 UTC so the CSV does not change between runs.
