#!/usr/bin/env node
// Generates a salted scrypt hash + 256-bit pepper + session signing key
// for uploading to Cloudflare Worker secrets via `npx wrangler secret put`.
// Usage: node scripts/hash-master.mjs "your-strong-production-passphrase"

import { randomBytes, scryptSync } from 'node:crypto';

const pass = process.argv[2];
if (!pass || pass.length < 12) {
  console.error('Usage: node scripts/hash-master.mjs "<passphrase-at-least-12-chars>"');
  process.exit(1);
}

const salt = randomBytes(16);
const pepper = randomBytes(32).toString('hex');
const sessionKey = randomBytes(32).toString('hex');
const derived = scryptSync(`${pass}${pepper}`, salt, 32, { N: 16384, r: 8, p: 1 });
const hash = `${salt.toString('hex')}:${derived.toString('hex')}`;

console.log('Run these 3 commands to upload secrets to Cloudflare (NEVER commit to git):\n');
console.log(`printf '%s' '${hash}' | npx wrangler secret put MASTER_PASSPHRASE_HASH`);
console.log(`printf '%s' '${pepper}' | npx wrangler secret put MASTER_PEPPER`);
console.log(`printf '%s' '${sessionKey}' | npx wrangler secret put SESSION_SIGNING_KEY`);
