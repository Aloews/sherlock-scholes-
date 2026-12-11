import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const env = readFileSync('.env.production', 'utf8');
const values = new Map();

for (const rawLine of env.split(/\r?\n/u)) {
  const line = rawLine.trim();
  if (!line || line.startsWith('#')) continue;

  const separator = line.indexOf('=');
  if (separator <= 0) {
    throw new Error('.env.production contains a malformed assignment');
  }

  const name = line.slice(0, separator).trim();
  const value = line.slice(separator + 1).trim();
  if (values.has(name)) throw new Error(`Duplicate public build variable: ${name}`);
  values.set(name, value);
}

const url = values.get('VITE_SUPABASE_URL');
const anonKey = values.get('VITE_SUPABASE_ANON_KEY');

if (url !== 'https://konoavrduynecxblqfvq.supabase.co') {
  throw new Error('Production Supabase URL is missing or points to the wrong project');
}
if (!anonKey || /your-anon-key|service_role|secret/i.test(anonKey)) {
  throw new Error('A public Supabase anon key is missing or an unsafe key was supplied');
}

const tokenParts = anonKey.split('.');
if (tokenParts.length !== 3) {
  throw new Error('The configured Supabase anon key is not a legacy JWT anon key');
}

let payload;
try {
  payload = JSON.parse(Buffer.from(tokenParts[1], 'base64url').toString('utf8'));
} catch {
  throw new Error('The configured Supabase anon key has an invalid JWT payload');
}

if (payload.role !== 'anon' || payload.ref !== 'konoavrduynecxblqfvq') {
  throw new Error('The configured public key does not belong to the expected Supabase project');
}

const assetDirectory = 'dist/assets';
const bundles = readdirSync(assetDirectory)
  .filter((name) => name.endsWith('.js'))
  .map((name) => readFileSync(join(assetDirectory, name), 'utf8'));

if (bundles.length === 0) throw new Error('Vite did not emit JavaScript bundles');
const bundleText = bundles.join('\n');
if (!bundleText.includes(url) || !bundleText.includes(anonKey)) {
  throw new Error('Vite output does not contain the expected public Supabase configuration');
}

console.log('Cloudflare production bundle contains the expected public Supabase URL and anon key.');
