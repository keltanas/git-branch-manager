import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';

const candidates = readdirSync(process.cwd())
  .filter((file) => /^git-branch-manager-.*\.vsix$/.test(file))
  .map((file) => ({ file, mtime: statSync(file).mtimeMs }))
  .sort((a, b) => b.mtime - a.mtime);

if (candidates.length === 0) {
  console.error('No .vsix found. Run "pnpm package" first.');
  process.exit(1);
}

const vsix = candidates[0].file;
// VS Code 1.148's CLI uses the legacy url.parse() in its gallery proxy helper
// (src/vs/platform/request/node/proxy.ts) and therefore prints DEP0169 on
// install. This warning is not from the extension; suppress exactly this code
// for this one command.
const nodeOptions = [process.env.NODE_OPTIONS, '--disable-warning=DEP0169']
  .filter(Boolean)
  .join(' ');

console.log(`Installing ${vsix}…`);
const result = spawnSync('code', ['--install-extension', vsix, '--force'], {
  stdio: 'inherit',
  env: { ...process.env, NODE_OPTIONS: nodeOptions },
});

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
