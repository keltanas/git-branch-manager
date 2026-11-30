#!/usr/bin/env node
// Installs or updates Git Branch Manager from its GitHub Releases page.
// No dependencies; Node.js 18+ and the `code` CLI are required.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const DEFAULT_REPO = 'keltanas/git-branch-manager';
const REPO = process.env.GBM_REPO || DEFAULT_REPO;
const USER_AGENT = 'git-branch-manager-installer';

function usage() {
  console.log(`Usage: node install-from-github.mjs [--tag vX.Y.Z]

Downloads the .vsix from the latest GitHub release (or the given tag), checks it
against SHA256SUMS.txt and installs it with \`code --install-extension --force\`.

Options:
  -t, --tag <tag>   Install a specific release tag (vX.Y.Z)
  -h, --help        Show this help

Environment:
  GBM_REPO          owner/repo to use instead of ${DEFAULT_REPO}
  NODE_OPTIONS      passed through; deprecation warnings are disabled for the
                    VS Code CLI call (VS Code 1.90 ships Node 20.9, which does
                    not know --disable-warning)`);
}

function parseArgs(argv) {
  const result = { tag: null, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '-h' || arg === '--help') {
      result.help = true;
    } else if (arg === '-t' || arg === '--tag') {
      result.tag = argv[index + 1] ?? null;
      index += 1;
    } else if (arg.startsWith('--tag=')) {
      result.tag = arg.slice('--tag='.length);
    } else if (!arg.startsWith('-') && result.tag === null) {
      result.tag = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return result;
}

async function getJson(url) {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': USER_AGENT,
    },
  });
  if (!response.ok) {
    const rateLimit = response.headers.get('x-ratelimit-remaining');
    const details =
      response.status === 404
        ? 'release or repository not found'
        : response.status === 403 && rateLimit === '0'
          ? 'GitHub API rate limit reached; try again later'
          : `${response.status} ${response.statusText}`;
    throw new Error(`GitHub request failed (${url}): ${details}`);
  }
  return response.json();
}

async function download(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    redirect: 'follow',
  });
  if (!response.ok) {
    throw new Error(`Download failed (${url}): ${response.status} ${response.statusText}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

function codeCommand() {
  return process.platform === 'win32' ? 'code.cmd' : 'code';
}

function codeCandidates() {
  const candidates = [codeCommand()];
  if (process.platform === 'darwin') {
    for (const app of ['Visual Studio Code.app', 'Visual Studio Code - Insiders.app']) {
      candidates.push(`/Applications/${app}/Contents/Resources/app/bin/code`);
      candidates.push(
        join(homedir(), 'Applications', app, 'Contents', 'Resources', 'app', 'bin', 'code'),
      );
    }
  } else if (process.platform === 'linux') {
    candidates.push('/usr/share/code/bin/code', '/snap/bin/code', '/usr/bin/code');
  }
  return [...new Set(candidates)];
}

function childEnv() {
  const options = [process.env.NODE_OPTIONS, '--no-deprecation']
    .filter(Boolean)
    .join(' ');
  return { ...process.env, NODE_OPTIONS: options };
}

function findCode() {
  for (const command of codeCandidates()) {
    if (command.includes('/') && !existsSync(command)) {
      continue;
    }
    const result = spawnSync(command, ['--version'], {
      encoding: 'utf8',
      env: childEnv(),
      shell: process.platform === 'win32',
    });
    if (!result.error && result.status === 0) {
      return command;
    }
  }
  return null;
}

function warnAboutOldLocalBuild(command) {
  const result = spawnSync(command, ['--list-extensions'], {
    encoding: 'utf8',
    env: childEnv(),
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    return;
  }
  const installed = (result.stdout ?? '').split(/\r?\n/);
  if (installed.includes('local.git-branch-manager')) {
    console.warn(
      'Warning: the old test build local.git-branch-manager is installed. ' +
        'Remove it to avoid duplicate commands: code --uninstall-extension local.git-branch-manager',
    );
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return 0;
  }

  const tag = args.tag
    ? args.tag.startsWith('v')
      ? args.tag
      : `v${args.tag}`
    : null;
  const releaseUrl = tag
    ? `https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(tag)}`
    : `https://api.github.com/repos/${REPO}/releases/latest`;

  console.log(`Looking up ${tag ?? 'the latest release'} in ${REPO}…`);
  const release = await getJson(releaseUrl);
  const vsix = (release.assets ?? []).find((asset) => asset.name.endsWith('.vsix'));
  if (!vsix) {
    throw new Error(`Release ${release.tag_name} has no .vsix asset`);
  }
  const sums = (release.assets ?? []).find((asset) => asset.name === 'SHA256SUMS.txt');

  console.log(`Downloading ${vsix.name} (${release.tag_name})…`);
  const buffer = await download(vsix.browser_download_url);

  if (sums) {
    const text = (await download(sums.browser_download_url)).toString('utf8');
    const line = text
      .split('\n')
      .map((entry) => entry.trim())
      .find((entry) => entry.endsWith(vsix.name));
    const expected = line?.split(/\s+/)[0];
    const actual = createHash('sha256').update(buffer).digest('hex');
    if (!expected) {
      console.warn('SHA256SUMS.txt has no entry for this file; skipping verification.');
    } else if (expected !== actual) {
      throw new Error(
        `Checksum mismatch for ${vsix.name}: expected ${expected}, got ${actual}`,
      );
    } else {
      console.log('Checksum verified.');
    }
  } else {
    console.warn('Release has no SHA256SUMS.txt; skipping verification.');
  }

  const code = findCode();
  if (!code) {
    throw new Error(
      'The `code` command was not found. In VS Code run "Shell Command: Install code command in PATH", or install the .vsix from the Extensions view.',
    );
  }
  warnAboutOldLocalBuild(code);

  const directory = await mkdtemp(join(tmpdir(), 'git-branch-manager-'));
  const file = join(directory, vsix.name);
  try {
    await writeFile(file, buffer);
    console.log(`Installing ${vsix.name}…`);
    const result = spawnSync(
      code,
      ['--install-extension', file, '--force'],
      {
        stdio: 'inherit',
        env: childEnv(),
        shell: process.platform === 'win32',
      },
    );
    if (result.error) {
      throw result.error;
    }
    if (result.status !== 0) {
      throw new Error(`VS Code CLI exited with code ${result.status}`);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }

  console.log(`Done: ${release.tag_name} installed.`);
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
