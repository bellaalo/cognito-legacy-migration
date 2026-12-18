import { writeFileSync } from 'node:fs';
import { sampleUsers } from '../migrate-user/sample-users';
import { buildDormantImport } from './csv';

/**
 * Writes a Cognito user-import file for the fictional dormant sample users.
 *
 * The default file leaves `password_hash` empty so those users are imported
 * as `RESET_REQUIRED`. Pass `--include-password-hashes` only when you intend
 * to create the job with `--password-hashing-algorithm BCRYPT` and accept
 * `CONFIRMED` users. See docs/bulk-import.md.
 */
function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1 || index + 1 >= process.argv.length) {
    return undefined;
  }
  return process.argv[index + 1];
}

const out = option('--out');
if (!out) {
  process.stderr.write('Usage: tsx src/import/cli.ts --out <file> [--include-password-hashes]\n');
  process.exit(2);
}

const includePasswordHashes = process.argv.includes('--include-password-hashes');
const plan = buildDormantImport(sampleUsers, { includePasswordHashes });
writeFileSync(out, plan.csv, { encoding: 'utf8' });
process.stdout.write(
  `wrote=${plan.included} skipped=${plan.skipped.length} password_hashes=${includePasswordHashes ? 'included' : 'empty'} file=${out}\n`,
);
