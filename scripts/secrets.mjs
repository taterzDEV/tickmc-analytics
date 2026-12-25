// Usage: node scripts/secrets.mjs key   |   node scripts/secrets.mjs hash
import { randomBytes, pbkdf2Sync } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
const mode = process.argv[2];
if (mode === 'key') console.log(randomBytes(32).toString('hex'));
else if (mode === 'hash') {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const password = await rl.question('Dashboard password (8+ characters, visible while typing): ');
  rl.close();
  if (password.length < 8) throw new Error('Password must be at least 8 characters.');
  const salt = randomBytes(16);
  // 50,000 iterations keeps login within the Workers Free CPU limit.
  console.log(`pbkdf2$50000$${salt.toString('base64')}$${pbkdf2Sync(password, salt, 50000, 32, 'sha256').toString('base64')}`);
} else console.log('Use "key" or "hash".');
