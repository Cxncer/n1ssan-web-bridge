/**
 * Prints the stored hash for the Rada administrator password.
 *
 *   npx tsx bridge/make-admin-hash.ts <password>
 *
 * The Bridge prefers `N1SSAN_RADA_ADMIN_PASSWORD_HASH`, so what this prints is
 * what belongs in the gitignored `.env`; the plaintext then never sits on disk.
 * It reads the password from argv only, writes no file, and never logs the
 * password itself: the launcher captures the Bridge's stdout into a log file,
 * so anything printed here may be read by whoever owns that log.
 */

import { hashAdminPassword } from './radar-auth.ts'

const [password] = process.argv.slice(2)

if (!password) {
  console.error('usage: npx tsx bridge/make-admin-hash.ts <password>')
  process.exitCode = 1
} else {
  console.log(hashAdminPassword(password))
}
