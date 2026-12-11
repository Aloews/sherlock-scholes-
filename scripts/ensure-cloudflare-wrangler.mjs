import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import path from 'node:path';

const version = '4.173.0';

// Local builds do not need Wrangler. Cloudflare Workers Builds sets
// WORKERS_CI=1; this keeps the repository's Preview and deploy commands on
// the exact supported CLI version without adding an unlocked package to the
// application's npm dependency graph.
if (process.env.WORKERS_CI !== '1') {
  process.exit(0);
}

const root = process.cwd();
const isolatedPrefix = path.join(root, '.cloudflare-cli');
const install = spawnSync(
  'npm',
  [
    'install',
    '--prefix',
    isolatedPrefix,
    '--no-save',
    '--package-lock=false',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    `wrangler@${version}`,
  ],
  { stdio: 'inherit', env: process.env },
);

if (install.error) throw install.error;
if (install.status !== 0) {
  throw new Error(`Could not install pinned Wrangler ${version}`);
}

const localBinDirectory = path.join(root, 'node_modules', '.bin');
const installedBinary = path.join(
  isolatedPrefix,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler',
);

if (!existsSync(installedBinary)) {
  throw new Error('Pinned Wrangler installation did not produce its CLI binary');
}

mkdirSync(localBinDirectory, { recursive: true });

const localBinary = path.join(
  localBinDirectory,
  process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler',
);

// Replace only the transient project-local launcher. The actual dependency
// remains isolated under .cloudflare-cli/ and is excluded from Git.
rmSync(localBinary, { force: true });
if (process.platform === 'win32') {
  throw new Error('Cloudflare Workers Builds must run on its supported Linux build image');
}
symlinkSync(path.relative(localBinDirectory, installedBinary), localBinary);

const versionCheck = spawnSync(localBinary, ['--version'], {
  encoding: 'utf8',
  env: process.env,
});

if (versionCheck.error) throw versionCheck.error;
if (versionCheck.status !== 0 || !versionCheck.stdout.includes(version)) {
  throw new Error(`Expected Wrangler ${version}; got ${versionCheck.stdout || versionCheck.stderr}`);
}

console.log(`Cloudflare build prepared with Wrangler ${version}.`);
