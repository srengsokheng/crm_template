/**
 * For whoever runs the server: turns off two-step sign-in for someone who lost their phone and their recovery codes, when
 * no admin can do it (docs/DEPLOY.md).
 * Usage: node apps/api/src/twoStepOff.ts person@example.com
 */
import { config } from './config.ts';
import { q1, sql, tx } from './db/index.ts';
import { pool } from './db/pool.ts';
import { queueMail, twoStepMail } from './lib/mailer.ts';
import { stopTwoStep } from './lib/twoStep.ts';

const email = process.argv[2]?.trim();
let message = 'Usage: node apps/api/src/twoStepOff.ts person@example.com';
let ok = false;
if (email) {
  const user = await q1<{ id: number; name: string; email: string }>(sql`SELECT id, name, email FROM users WHERE email = ${email}`);
  ok = !!user && await tx(async (db) => {
    if (!(await stopTwoStep(user.id, db))) return false;
    await queueMail(twoStepMail({ to: user.email, name: user.name, on: false, by: 'The person who runs the server', url: `${config.appUrl}/settings/account` }), db);
    return true;
  });
  message = !user ? `No account with the email ${email}` : ok ? `Two-step sign-in is off for ${user.email}. Their password is enough now.` : `Two-step sign-in is not on for ${user.email}`;
}
console[ok ? 'log' : 'error'](message);
await pool.end();
process.exitCode = ok ? 0 : 1;
