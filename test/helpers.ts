import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { OperationHooks } from '../src/git/operations';
import { RepoFacts } from '../src/git/operations';
import { readRepoModel } from '../src/git/model';
import { GitClient } from '../src/git/runner';
import type { StashInfo } from '../src/git/stash';
import { formatMessage } from '../src/shared/format';

export const testEnv: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  LC_ALL: 'C',
  LANG: 'C',
};

// The extension's runner inherits process.env; keep tests isolated from the
// developer's global git configuration.
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';

export function sh(args: string[], cwd: string): string {
  return execFileSync(args[0] as string, args.slice(1), {
    cwd,
    env: testEnv,
    encoding: 'utf8',
  });
}

function gitIn(cwd: string, args: string[]): string {
  return sh(['git', ...args], cwd);
}

export class Sandbox {
  readonly dir: string;
  readonly origin: string;
  readonly work: string;

  constructor(initialReadme = 'base\n') {
    this.dir = mkdtempSync(join(tmpdir(), 'gbm-test-'));
    this.origin = join(this.dir, 'origin.git');
    this.work = join(this.dir, 'work');
    gitIn(this.dir, ['init', '--bare', '-b', 'main', this.origin]);
    gitIn(this.dir, ['clone', this.origin, this.work]);
    this.configure(this.work);
    this.write('README.md', initialReadme);
    this.git(['add', '-A']);
    this.git(['commit', '-m', 'initial']);
    this.git(['push', '-u', 'origin', 'main']);
  }

  configure(cwd: string): void {
    gitIn(cwd, ['config', 'user.name', 'Test User']);
    gitIn(cwd, ['config', 'user.email', 'test@example.com']);
  }

  git(args: string[], cwd = this.work): string {
    return gitIn(cwd, args);
  }

  clonePeer(name = 'peer'): string {
    const path = join(this.dir, name);
    gitIn(this.dir, ['clone', this.origin, path]);
    this.configure(path);
    return path;
  }

  write(relativePath: string, content: string, cwd = this.work): void {
    const target = join(cwd, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }

  commit(message: string, relativePath?: string, content?: string, cwd = this.work): string {
    if (relativePath !== undefined) {
      this.write(relativePath, content ?? '', cwd);
    }
    gitIn(cwd, ['add', '-A']);
    gitIn(cwd, ['commit', '-m', message]);
    return this.revParse('HEAD', cwd);
  }

  push(branch: string, cwd = this.work): void {
    gitIn(cwd, ['push', '-u', 'origin', branch]);
  }

  pushCurrent(cwd = this.work): void {
    const branch = gitIn(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    this.push(branch, cwd);
  }

  checkout(branch: string, cwd = this.work): void {
    gitIn(cwd, ['checkout', branch]);
  }

  createBranch(
    name: string,
    options: { from?: string; push?: boolean; cwd?: string } = {},
  ): void {
    const cwd = options.cwd ?? this.work;
    gitIn(cwd, ['checkout', '-b', name, options.from ?? 'main']);
    if (options.push !== false) {
      this.push(name, cwd);
    }
  }

  revParse(ref: string, cwd = this.work): string {
    return gitIn(cwd, ['rev-parse', ref]).trim();
  }

  fetch(cwd = this.work): void {
    gitIn(cwd, ['fetch', 'origin', '--prune']);
  }

  branchExists(name: string, cwd = this.work): boolean {
    try {
      gitIn(cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`]);
      return true;
    } catch {
      return false;
    }
  }

  remoteBranchExists(name: string, cwd = this.work): boolean {
    try {
      gitIn(cwd, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${name}`]);
      return true;
    } catch {
      return false;
    }
  }

  stashCount(cwd = this.work): number {
    const output = gitIn(cwd, ['stash', 'list']);
    return output.split('\n').filter((line) => line.trim().length > 0).length;
  }

  cleanup(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

export async function factsFor(
  root: string,
  overrides: Partial<RepoFacts> = {},
): Promise<RepoFacts> {
  const git = new GitClient(root);
  const model = await readRepoModel(git, { remote: 'origin', mainline: '' });
  return {
    remote: model.remote,
    hasRemote: model.hasRemote,
    currentBranch: model.currentBranch,
    detached: model.detached,
    mainline: model.mainline,
    mainlineRef: model.mainlineRef,
    stopOnFirstError: false,
    ...overrides,
  };
}

export interface TestHooks extends OperationHooks {
  stashEvents: Array<StashInfo | null>;
}

export function createHooks(overrides: Partial<OperationHooks> = {}): TestHooks {
  const stashEvents: Array<StashInfo | null> = [];
  return {
    t: formatMessage,
    log: () => undefined,
    isCancelled: () => false,
    onStash: (info) => {
      stashEvents.push(info);
    },
    ...overrides,
    stashEvents,
  };
}
