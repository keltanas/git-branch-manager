import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  abortRelease,
  analyzeDivergedBranches,
  checkoutBranch,
  createLocalBranches,
  deleteBranches,
  forceUpdateBranches,
  mergeMainlineInto,
  releaseBuild,
  resumeRelease,
  updateFromOrigin,
} from '../src/git/operations';
import { GitClient } from '../src/git/runner';
import {
  createHooks,
  factsFor,
  Sandbox,
} from './helpers';

const sandboxes: Sandbox[] = [];

function newSandbox(initialReadme?: string): Sandbox {
  const sandbox = new Sandbox(initialReadme);
  sandboxes.push(sandbox);
  return sandbox;
}

function gitFor(sandbox: Sandbox): GitClient {
  return new GitClient(sandbox.work);
}

function read(sandbox: Sandbox, path: string): string {
  return readFileSync(join(sandbox.work, path), 'utf8');
}

afterEach(() => {
  while (sandboxes.length > 0) {
    sandboxes.pop()?.cleanup();
  }
});

describe('updateFromOrigin', () => {
  it('fast-forwards an inactive branch from the remote', async () => {
    const sandbox = newSandbox();
    sandbox.createBranch('shared');
    sandbox.checkout('main');
    const peer = sandbox.clonePeer();
    sandbox.git(['checkout', 'shared'], peer);
    sandbox.commit('peer work', 'peer.txt', 'peer\n', peer);
    sandbox.push('shared', peer);
    sandbox.fetch();

    const facts = await factsFor(sandbox.work);
    const outcome = await updateFromOrigin(gitFor(sandbox), ['shared'], facts, createHooks());

    expect(outcome.diverged).toEqual([]);
    expect(
      outcome.report.items.some(
        (item) => item.branch === 'shared' && item.status === 'ok',
      ),
    ).toBe(true);
    expect(sandbox.revParse('shared')).toBe(sandbox.revParse('origin/shared'));
  });

  it('reports divergence and force-updates only after the analysis', async () => {
    const sandbox = newSandbox();
    sandbox.createBranch('div');
    sandbox.checkout('main');
    const peer = sandbox.clonePeer();
    sandbox.git(['checkout', 'div'], peer);
    sandbox.commit('peer work', 'peer.txt', 'peer\n', peer);
    sandbox.push('div', peer);

    sandbox.checkout('div');
    sandbox.commit('local work', 'local.txt', 'local\n');
    const localSha = sandbox.revParse('div');
    sandbox.checkout('main');
    sandbox.fetch();

    const facts = await factsFor(sandbox.work);
    const hooks = createHooks();
    const outcome = await updateFromOrigin(gitFor(sandbox), ['div'], facts, hooks);

    expect(outcome.diverged).toEqual([
      { branch: 'div', localOnly: 1, subjects: ['local work'] },
    ]);
    expect(sandbox.revParse('div')).toBe(localSha);
    expect(
      outcome.report.items.some(
        (item) => item.branch === 'div' && item.status === 'diverged',
      ),
    ).toBe(true);

    const analysis = await analyzeDivergedBranches(gitFor(sandbox), ['div'], facts);
    expect(analysis).toEqual([
      { branch: 'div', localOnly: 1, subjects: ['local work'] },
    ]);

    const forced = await forceUpdateBranches(
      gitFor(sandbox),
      ['div'],
      facts,
      createHooks(),
    );
    expect(
      forced.items.some((item) => item.branch === 'div' && item.status === 'ok'),
    ).toBe(true);
    expect(sandbox.revParse('div')).toBe(sandbox.revParse('origin/div'));
  });

  it('pulls the current branch through a transparent stash', async () => {
    const sandbox = newSandbox();
    sandbox.commit('notes', 'notes.txt', 'notes\n');
    sandbox.pushCurrent();
    const peer = sandbox.clonePeer();
    sandbox.commit('peer change', 'README.md', 'peer\n', peer);
    sandbox.pushCurrent(peer);

    sandbox.write('notes.txt', 'notes local\n');
    sandbox.write('untracked.txt', 'new\n');
    sandbox.fetch();

    const facts = await factsFor(sandbox.work);
    const hooks = createHooks();
    const outcome = await updateFromOrigin(gitFor(sandbox), ['main'], facts, hooks);

    expect(
      outcome.report.items.some(
        (item) => item.branch === 'main' && item.step === 'Pull' && item.status === 'ok',
      ),
    ).toBe(true);
    expect(
      outcome.report.items.some(
        (item) => item.step === 'Restore stash' && item.status === 'ok',
      ),
    ).toBe(true);
    expect(read(sandbox, 'notes.txt')).toBe('notes local\n');
    expect(existsSync(join(sandbox.work, 'untracked.txt'))).toBe(true);
    expect(sandbox.stashCount()).toBe(0);
    expect(hooks.stashEvents.length).toBe(2);
    expect(hooks.stashEvents[1]).toBeNull();
  });

  it('restores the stash when a strict fast-forward pull fails', async () => {
    const sandbox = newSandbox();
    sandbox.commit('notes', 'notes.txt', 'notes\n');
    sandbox.pushCurrent();
    const peer = sandbox.clonePeer();
    sandbox.commit('local main work', 'local.txt', 'local\n');
    sandbox.commit('peer main work', 'README.md', 'peer\n', peer);
    sandbox.pushCurrent(peer);
    sandbox.write('notes.txt', 'dirty notes\n');
    sandbox.fetch();

    const facts = await factsFor(sandbox.work);
    const hooks = createHooks();
    const outcome = await updateFromOrigin(gitFor(sandbox), ['main'], facts, hooks);

    expect(
      outcome.report.items.some(
        (item) => item.branch === 'main' && item.step === 'Pull' && item.status === 'failed',
      ),
    ).toBe(true);
    expect(read(sandbox, 'notes.txt')).toBe('dirty notes\n');
    expect(sandbox.stashCount()).toBe(0);
  });

  it('keeps the stash when a rebasing pull stops on conflicts', async () => {
    const sandbox = newSandbox('base\n');
    sandbox.commit('notes', 'notes.txt', 'notes\n');
    sandbox.pushCurrent();
    const peer = sandbox.clonePeer();
    sandbox.git(['config', 'pull.rebase', 'true']);

    sandbox.commit('local change', 'README.md', 'local\n');
    sandbox.commit('peer change', 'README.md', 'peer\n', peer);
    sandbox.pushCurrent(peer);
    sandbox.write('notes.txt', 'dirty notes\n');
    sandbox.fetch();

    const facts = await factsFor(sandbox.work);
    const hooks = createHooks();
    const outcome = await updateFromOrigin(gitFor(sandbox), ['main'], facts, hooks);

    expect(
      outcome.report.items.some(
        (item) => item.branch === 'main' && item.step === 'Pull' && item.status === 'conflict',
      ),
    ).toBe(true);
    expect(sandbox.stashCount()).toBe(1);
    expect(hooks.stashEvents.length).toBe(1);
    expect(hooks.stashEvents[0]).not.toBeNull();
    const status = sandbox.git(['status', '--porcelain']);
    expect(status).toContain('UU README.md');
  });
});

describe('mergeMainlineInto', () => {
  it('merges, fast-forwards, pushes and skips conflicted branches', async () => {
    const sandbox = newSandbox('main\n');
    sandbox.createBranch('ff');
    sandbox.checkout('main');

    sandbox.createBranch('work');
    sandbox.commit('work change', 'work.txt', 'work\n');
    sandbox.pushCurrent();
    sandbox.checkout('main');

    sandbox.createBranch('conflict');
    sandbox.commit('conflict change', 'README.md', 'conflict\n');
    sandbox.pushCurrent();
    const conflictSha = sandbox.revParse('conflict');
    sandbox.checkout('main');

    sandbox.commit('mainline change', 'README.md', 'mainline\n');
    sandbox.pushCurrent();

    const facts = await factsFor(sandbox.work);
    const report = await mergeMainlineInto(
      gitFor(sandbox),
      ['ff', 'work', 'conflict'],
      facts,
      createHooks(),
      { push: true },
    );

    expect(
      report.items.some(
        (item) => item.branch === 'ff' && item.step === 'Merge' && item.status === 'ok',
      ),
    ).toBe(true);
    expect(
      report.items.some(
        (item) => item.branch === 'work' && item.step === 'Push' && item.status === 'ok',
      ),
    ).toBe(true);
    expect(
      report.items.some(
        (item) =>
          item.branch === 'conflict' && item.step === 'Merge' && item.status === 'conflict',
      ),
    ).toBe(true);

    expect(sandbox.revParse('origin/ff')).toBe(sandbox.revParse('origin/main'));
    expect(
      sandbox.git(['merge-base', '--is-ancestor', 'origin/main', 'origin/work']).trim(),
    ).toBe('');
    expect(sandbox.revParse('origin/conflict')).toBe(conflictSha);
    expect(sandbox.revParse('conflict')).toBe(conflictSha);
    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe('main');
    expect(() => sandbox.git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'])).toThrow();
  });

  it('creates the remote branch when the local branch has no counterpart', async () => {
    const sandbox = newSandbox();
    sandbox.createBranch('local-only', { push: false });
    sandbox.commit('local work', 'local.txt', 'local\n');
    sandbox.checkout('main');

    const facts = await factsFor(sandbox.work);
    const report = await mergeMainlineInto(
      gitFor(sandbox),
      ['local-only'],
      facts,
      createHooks(),
      { push: true },
    );

    expect(sandbox.remoteBranchExists('local-only')).toBe(true);
    expect(
      report.items.some(
        (item) => item.branch === 'local-only' && item.step === 'Push' && item.status === 'ok',
      ),
    ).toBe(true);
  });

  it('merges locally without pushing or creating remote branches', async () => {
    const sandbox = newSandbox('main\n');
    sandbox.createBranch('work');
    sandbox.commit('work change', 'work.txt', 'work\n');
    sandbox.pushCurrent();
    sandbox.createBranch('local-only', { push: false });
    sandbox.commit('local work', 'local.txt', 'local\n');
    sandbox.checkout('main');

    sandbox.commit('mainline change', 'README.md', 'mainline\n');
    sandbox.pushCurrent();

    const workSha = sandbox.revParse('work');
    const facts = await factsFor(sandbox.work);
    const report = await mergeMainlineInto(
      gitFor(sandbox),
      ['work', 'local-only'],
      facts,
      createHooks(),
      { push: false },
    );

    expect(report.items.some((item) => item.step === 'Push')).toBe(false);
    expect(
      report.items.some(
        (item) => item.branch === 'work' && item.step === 'Merge' && item.status === 'ok',
      ),
    ).toBe(true);
    expect(
      report.items.some(
        (item) =>
          item.branch === 'local-only' && item.step === 'Merge' && item.status === 'ok',
      ),
    ).toBe(true);
    expect(
      sandbox.git(['merge-base', '--is-ancestor', 'origin/main', 'work']).trim(),
    ).toBe('');
    expect(sandbox.revParse('origin/work')).toBe(workSha);
    expect(sandbox.remoteBranchExists('local-only')).toBe(false);
    expect(
      sandbox
        .git(['merge-base', '--is-ancestor', 'refs/heads/main', 'local-only'])
        .trim(),
    ).toBe('');
    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe('main');
  });

  it('merges locally when no remote is configured', async () => {
    const sandbox = newSandbox('main\n');
    sandbox.createBranch('feature');
    sandbox.commit('feature work', 'feature.txt', 'feature\n');
    sandbox.checkout('main');
    sandbox.commit('mainline work', 'README.md', 'mainline\n');
    sandbox.git(['remote', 'remove', 'origin']);

    const facts = await factsFor(sandbox.work);
    expect(facts.hasRemote).toBe(false);
    const report = await mergeMainlineInto(
      gitFor(sandbox),
      ['feature'],
      facts,
      createHooks(),
      { push: false },
    );

    expect(
      report.items.some(
        (item) =>
          item.branch === 'feature' && item.step === 'Merge' && item.status === 'ok',
      ),
    ).toBe(true);
    expect(
      sandbox.git(['merge-base', '--is-ancestor', 'main', 'feature']).trim(),
    ).toBe('');
    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe('main');
  });

  it('skips branches checked out in another worktree', async () => {
    const sandbox = newSandbox();
    sandbox.createBranch('wt');
    sandbox.pushCurrent();
    sandbox.checkout('main');
    sandbox.git(['worktree', 'add', join(sandbox.dir, 'wt-worktree'), 'wt']);

    const facts = await factsFor(sandbox.work);
    const report = await mergeMainlineInto(gitFor(sandbox), ['wt'], facts, createHooks(), {
      push: true,
    });
    const item = report.items.find((entry) => entry.branch === 'wt');
    expect(item?.status).toBe('skipped');
  });

  it('refuses to run from a detached HEAD', async () => {
    const sandbox = newSandbox();
    sandbox.git(['checkout', '--detach', 'HEAD']);
    const facts = await factsFor(sandbox.work);
    const report = await mergeMainlineInto(gitFor(sandbox), ['main'], facts, createHooks(), {
      push: true,
    });
    expect(report.items.every((item) => item.status === 'failed')).toBe(true);
  });
});

describe('releaseBuild', () => {
  it('builds a release branch from ordered sources', async () => {
    const sandbox = newSandbox();
    sandbox.createBranch('b1');
    sandbox.commit('b1 work', 'b1.txt', 'b1\n');
    sandbox.pushCurrent();
    sandbox.checkout('main');
    sandbox.createBranch('b2');
    sandbox.commit('b2 work', 'b2.txt', 'b2\n');
    sandbox.pushCurrent();
    sandbox.checkout('main');

    const facts = await factsFor(sandbox.work);
    const hooks = createHooks();
    const result = await releaseBuild(
      gitFor(sandbox),
      {
        name: 'release-v1.0.0',
        base: 'refs/remotes/origin/main',
        sources: ['b1', 'b2'],
        push: false,
      },
      facts,
      hooks,
    );

    expect(result.checkpoint).toBeNull();
    expect(result.report.paused).not.toBe(true);
    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe(
      'release-v1.0.0',
    );
    expect(existsSync(join(sandbox.work, 'b1.txt'))).toBe(true);
    expect(existsSync(join(sandbox.work, 'b2.txt'))).toBe(true);
    expect(sandbox.remoteBranchExists('release-v1.0.0')).toBe(false);
  });

  it('pauses on a conflict and resumes after resolution', async () => {
    const sandbox = newSandbox('base\n');
    sandbox.createBranch('feat');
    sandbox.commit('feat change', 'README.md', 'feat\n');
    sandbox.pushCurrent();
    sandbox.checkout('main');
    sandbox.commit('mainline change', 'README.md', 'main\n');
    sandbox.pushCurrent();

    const facts = await factsFor(sandbox.work);
    const result = await releaseBuild(
      gitFor(sandbox),
      {
        name: 'release-v1.0.1',
        base: 'refs/remotes/origin/main',
        sources: ['feat'],
        push: false,
      },
      facts,
      createHooks(),
    );

    expect(result.checkpoint).not.toBeNull();
    expect(result.report.paused).toBe(true);
    expect(result.checkpoint?.unmergedPaths).toContain('README.md');

    sandbox.write('README.md', 'resolved\n');
    sandbox.git(['add', 'README.md']);
    const resumed = await resumeRelease(
      gitFor(sandbox),
      result.checkpoint!,
      facts,
      createHooks(),
    );

    expect(resumed.checkpoint).toBeNull();
    expect(resumed.report.paused).not.toBe(true);
    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe(
      'release-v1.0.1',
    );
    expect(read(sandbox, 'README.md')).toBe('resolved\n');
    const parents = sandbox.git(['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(/\s+/);
    expect(parents.length).toBe(3);
  });

  it('aborts the release, restores the original branch and the stash', async () => {
    const sandbox = newSandbox('base\n');
    sandbox.createBranch('feat');
    sandbox.commit('feat change', 'README.md', 'feat\n');
    sandbox.pushCurrent();
    sandbox.checkout('main');
    sandbox.commit('mainline change', 'README.md', 'main\n');
    sandbox.pushCurrent();
    sandbox.commit('notes', 'notes.txt', 'notes\n');
    sandbox.pushCurrent();
    sandbox.write('notes.txt', 'dirty notes\n');

    const facts = await factsFor(sandbox.work);
    const result = await releaseBuild(
      gitFor(sandbox),
      {
        name: 'release-v1.0.2',
        base: 'refs/remotes/origin/main',
        sources: ['feat'],
        push: false,
      },
      facts,
      createHooks(),
    );
    expect(result.checkpoint).not.toBeNull();
    expect(result.checkpoint?.stashSha).not.toBeNull();

    const report = await abortRelease(
      gitFor(sandbox),
      result.checkpoint!,
      false,
      createHooks(),
    );

    expect(report.items.length).toBeGreaterThan(0);
    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe('main');
    expect(sandbox.branchExists('release-v1.0.2')).toBe(false);
    expect(read(sandbox, 'notes.txt')).toBe('dirty notes\n');
    expect(sandbox.stashCount()).toBe(0);
  });

  it('refuses to run from a detached HEAD', async () => {
    const sandbox = newSandbox();
    sandbox.git(['checkout', '--detach', 'HEAD']);
    const facts = await factsFor(sandbox.work);
    const result = await releaseBuild(
      gitFor(sandbox),
      {
        name: 'release-v9.9.9',
        base: 'refs/remotes/origin/main',
        sources: ['main'],
        push: false,
      },
      facts,
      createHooks(),
    );
    expect(result.checkpoint).toBeNull();
    expect(result.report.items.some((item) => item.status === 'failed')).toBe(true);
  });
});

describe('deleteBranches', () => {
  it('deletes only safely merged branches unless force is requested', async () => {
    const sandbox = newSandbox('main\n');
    sandbox.createBranch('merged');
    sandbox.commit('merged work', 'merged.txt', 'merged\n');
    sandbox.pushCurrent();
    sandbox.checkout('main');
    sandbox.git(['merge', '--no-ff', '-m', 'merge merged', 'merged']);
    sandbox.pushCurrent();

    sandbox.createBranch('unmerged');
    sandbox.commit('unmerged work', 'unmerged.txt', 'unmerged\n');
    sandbox.pushCurrent();
    sandbox.checkout('main');

    const facts = await factsFor(sandbox.work);
    const hooks = createHooks();
    const report = await deleteBranches(
      gitFor(sandbox),
      ['merged', 'unmerged', 'main'],
      { force: false, deleteRemote: false },
      facts,
      hooks,
    );

    expect(sandbox.branchExists('merged')).toBe(false);
    expect(sandbox.branchExists('unmerged')).toBe(true);
    expect(sandbox.branchExists('main')).toBe(true);
    expect(
      report.items.some(
        (item) => item.branch === 'unmerged' && item.status === 'skipped',
      ),
    ).toBe(true);
    expect(
      report.items.some((item) => item.branch === 'main' && item.status === 'skipped'),
    ).toBe(true);

    await deleteBranches(
      gitFor(sandbox),
      ['unmerged'],
      { force: true, deleteRemote: false },
      facts,
      createHooks(),
    );
    expect(sandbox.branchExists('unmerged')).toBe(false);
  });

  it('deletes the branch on the remote when requested', async () => {
    const sandbox = newSandbox();
    sandbox.createBranch('todelete');
    sandbox.commit('work', 'todelete.txt', 'x\n');
    sandbox.pushCurrent();
    sandbox.checkout('main');
    sandbox.git(['merge', '--no-ff', '-m', 'merge todelete', 'todelete']);
    sandbox.pushCurrent();

    const facts = await factsFor(sandbox.work);
    const report = await deleteBranches(
      gitFor(sandbox),
      ['todelete'],
      { force: false, deleteRemote: true },
      facts,
      createHooks(),
    );

    expect(sandbox.branchExists('todelete')).toBe(false);
    expect(sandbox.remoteBranchExists('todelete')).toBe(false);
    expect(
      report.items.some(
        (item) => item.step === 'Delete on origin' && item.status === 'ok',
      ),
    ).toBe(true);
  });
});

describe('additional safety paths', () => {
  it('merges into the currently checked out branch', async () => {
    const sandbox = newSandbox('main\n');
    sandbox.createBranch('feature');
    sandbox.commit('feature work', 'feature.txt', 'feature\n');
    sandbox.pushCurrent();
    sandbox.checkout('main');
    sandbox.commit('mainline work', 'README.md', 'mainline\n');
    sandbox.pushCurrent();
    sandbox.checkout('feature');

    const facts = await factsFor(sandbox.work);
    const report = await mergeMainlineInto(
      gitFor(sandbox),
      ['feature'],
      facts,
      createHooks(),
      { push: true },
    );

    expect(
      report.items.some(
        (item) =>
          item.branch === 'feature' && item.step === 'Merge' && item.status === 'ok',
      ),
    ).toBe(true);
    expect(
      report.items.some(
        (item) =>
          item.branch === 'feature' && item.step === 'Push' && item.status === 'ok',
      ),
    ).toBe(true);
    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe('feature');
    expect(
      sandbox.git(['merge-base', '--is-ancestor', 'origin/main', 'origin/feature']).trim(),
    ).toBe('');
  });

  it('honours pull.ff=only when pull.rebase is explicitly false', async () => {
    const sandbox = newSandbox();
    sandbox.commit('notes', 'notes.txt', 'notes\n');
    sandbox.pushCurrent();
    const peer = sandbox.clonePeer();
    sandbox.commit('local main work', 'local.txt', 'local\n');
    sandbox.commit('peer main work', 'README.md', 'peer\n', peer);
    sandbox.pushCurrent(peer);
    sandbox.git(['config', 'pull.rebase', 'false']);
    sandbox.git(['config', 'pull.ff', 'only']);
    sandbox.fetch();

    const facts = await factsFor(sandbox.work);
    const outcome = await updateFromOrigin(
      gitFor(sandbox),
      ['main'],
      facts,
      createHooks(),
    );

    expect(
      outcome.report.items.some(
        (item) =>
          item.branch === 'main' && item.step === 'Pull' && item.status === 'failed',
      ),
    ).toBe(true);
    expect(sandbox.git(['log', '-1', '--format=%s', 'HEAD']).trim()).toBe(
      'local main work',
    );
  });

  it('restores the stash on the original branch and returns to the release branch', async () => {
    const sandbox = newSandbox();
    sandbox.createBranch('b1');
    sandbox.commit('b1 work', 'b1.txt', 'b1\n');
    sandbox.pushCurrent();
    sandbox.checkout('main');
    sandbox.commit('notes', 'notes.txt', 'notes\n');
    sandbox.pushCurrent();
    sandbox.write('notes.txt', 'dirty notes\n');

    const facts = await factsFor(sandbox.work);
    const result = await releaseBuild(
      gitFor(sandbox),
      {
        name: 'release-v1.0.5',
        base: 'refs/remotes/origin/main',
        sources: ['b1'],
        push: false,
      },
      facts,
      createHooks(),
    );

    expect(result.checkpoint).toBeNull();
    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe(
      'release-v1.0.5',
    );
    expect(read(sandbox, 'notes.txt')).toBe('dirty notes\n');
    expect(sandbox.stashCount()).toBe(0);
    expect(
      result.report.items.some(
        (item) => item.step === 'Restore stash' && item.status === 'ok',
      ),
    ).toBe(true);
  });

  it('keeps the release branch when resuming fails after a user commit', async () => {
    const sandbox = newSandbox('base\n');
    sandbox.createBranch('feat');
    sandbox.commit('feat change', 'README.md', 'feat\n');
    sandbox.pushCurrent();
    sandbox.checkout('main');
    sandbox.createBranch('second');
    sandbox.commit('second change', 'second.txt', 'second\n');
    sandbox.pushCurrent();
    sandbox.checkout('main');
    sandbox.commit('mainline change', 'README.md', 'main\n');
    sandbox.pushCurrent();

    const facts = await factsFor(sandbox.work);
    const result = await releaseBuild(
      gitFor(sandbox),
      {
        name: 'release-v1.0.3',
        base: 'refs/remotes/origin/main',
        sources: ['feat', 'second'],
        push: false,
      },
      facts,
      createHooks(),
    );
    expect(result.checkpoint).not.toBeNull();

    sandbox.write('README.md', 'resolved\n');
    sandbox.git(['add', 'README.md']);
    sandbox.git(['branch', '-D', 'second']);

    const resumed = await resumeRelease(
      gitFor(sandbox),
      result.checkpoint!,
      facts,
      createHooks(),
    );

    expect(resumed.checkpoint).not.toBeNull();
    expect(resumed.report.paused).toBe(true);
    expect(resumed.report.pausedReason).toBe('error');
    expect(sandbox.branchExists('release-v1.0.3')).toBe(true);
    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe(
      'release-v1.0.3',
    );
    expect(read(sandbox, 'README.md')).toBe('resolved\n');
  });

  it('can keep the release branch when aborting', async () => {
    const sandbox = newSandbox('base\n');
    sandbox.createBranch('feat');
    sandbox.commit('feat change', 'README.md', 'feat\n');
    sandbox.pushCurrent();
    sandbox.checkout('main');
    sandbox.commit('mainline change', 'README.md', 'main\n');
    sandbox.pushCurrent();

    const facts = await factsFor(sandbox.work);
    const result = await releaseBuild(
      gitFor(sandbox),
      {
        name: 'release-v1.0.4',
        base: 'refs/remotes/origin/main',
        sources: ['feat'],
        push: false,
      },
      facts,
      createHooks(),
    );
    expect(result.checkpoint).not.toBeNull();

    const report = await abortRelease(
      gitFor(sandbox),
      result.checkpoint!,
      true,
      createHooks(),
    );

    expect(sandbox.branchExists('release-v1.0.4')).toBe(true);
    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe('main');
    expect(
      report.items.some(
        (item) => item.step === 'Release branch' && item.status === 'skipped',
      ),
    ).toBe(true);
  });
});

describe('createLocalBranches', () => {
  it('creates local tracking branches without switching the working tree', async () => {
    const sandbox = newSandbox();
    const peer = sandbox.clonePeer();
    sandbox.createBranch('feature/one', { cwd: peer });
    sandbox.createBranch('feature/two', { cwd: peer });

    const facts = await factsFor(sandbox.work);
    const report = await createLocalBranches(
      gitFor(sandbox),
      ['feature/one', 'feature/two'],
      facts,
      createHooks(),
    );

    expect(
      report.items.filter((item) => item.status === 'ok').map((item) => item.branch),
    ).toEqual(['feature/one', 'feature/two']);
    expect(sandbox.branchExists('feature/one')).toBe(true);
    expect(sandbox.branchExists('feature/two')).toBe(true);
    expect(sandbox.revParse('feature/one')).toBe(sandbox.revParse('origin/feature/one'));
    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe('main');
    expect(
      sandbox.git(['config', '--get', 'branch.feature/one.remote']).trim(),
    ).toBe('origin');
    expect(
      sandbox.git(['config', '--get', 'branch.feature/one.merge']).trim(),
    ).toBe('refs/heads/feature/one');
  });

  it('skips a branch that already exists locally', async () => {
    const sandbox = newSandbox();
    sandbox.createBranch('existing');

    const facts = await factsFor(sandbox.work);
    const report = await createLocalBranches(
      gitFor(sandbox),
      ['existing'],
      facts,
      createHooks(),
    );

    expect(report.items).toHaveLength(1);
    expect(report.items[0]?.status).toBe('skipped');
    expect(report.items[0]?.message).toContain('already exists locally');
  });

  it('stops between branches when the operation is cancelled', async () => {
    const sandbox = newSandbox();
    const peer = sandbox.clonePeer();
    sandbox.createBranch('feature/one', { cwd: peer });
    sandbox.createBranch('feature/two', { cwd: peer });

    let calls = 0;
    const hooks = createHooks({ isCancelled: () => calls++ > 0 });
    const facts = await factsFor(sandbox.work);
    const report = await createLocalBranches(
      gitFor(sandbox),
      ['feature/one', 'feature/two'],
      facts,
      hooks,
    );

    expect(report.cancelled).toBe(true);
    expect(sandbox.branchExists('feature/one')).toBe(true);
    expect(sandbox.branchExists('feature/two')).toBe(false);
  });
});

describe('checkoutBranch', () => {
  it('creates the tracking branch and switches to it', async () => {
    const sandbox = newSandbox();
    const peer = sandbox.clonePeer();
    sandbox.createBranch('feature/one', { cwd: peer });
    // The Remote tab lists what the last fetch brought in; the row action
    // itself does not fetch.
    sandbox.fetch();

    const facts = await factsFor(sandbox.work);
    const report = await checkoutBranch(
      gitFor(sandbox),
      'feature/one',
      facts,
      createHooks(),
    );

    expect(sandbox.branchExists('feature/one')).toBe(true);
    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe(
      'feature/one',
    );
    expect(report.kind).toBe('checkout');
    expect(
      report.items.some(
        (item) =>
          item.step === 'Checkout' &&
          item.status === 'ok' &&
          item.message === 'Created feature/one and switched to it',
      ),
    ).toBe(true);
  });

  it('switches to an existing local branch without creating it', async () => {
    const sandbox = newSandbox();
    sandbox.createBranch('local-only');
    sandbox.checkout('main');

    const facts = await factsFor(sandbox.work);
    const report = await checkoutBranch(
      gitFor(sandbox),
      'local-only',
      facts,
      createHooks(),
    );

    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe(
      'local-only',
    );
    expect(
      report.items.some(
        (item) =>
          item.step === 'Checkout' &&
          item.status === 'ok' &&
          item.message === 'Switched to local-only',
      ),
    ).toBe(true);
  });

  it('reports a missing counterpart without touching the working tree', async () => {
    const sandbox = newSandbox();
    const facts = await factsFor(sandbox.work);
    const report = await checkoutBranch(
      gitFor(sandbox),
      'missing',
      facts,
      createHooks(),
    );

    expect(
      report.items.some(
        (item) =>
          item.step === 'Checkout' &&
          item.status === 'failed' &&
          item.message === 'Branch missing has no origin counterpart',
      ),
    ).toBe(true);
    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe('main');
  });

  it('restores changes on a remote-only branch it creates and switches to', async () => {
    const sandbox = newSandbox();
    const peer = sandbox.clonePeer();
    sandbox.createBranch('feature/remote', { cwd: peer });
    sandbox.fetch();
    sandbox.write('README.md', 'dirty\n');

    const facts = await factsFor(sandbox.work);
    const report = await checkoutBranch(
      gitFor(sandbox),
      'feature/remote',
      facts,
      createHooks(),
    );

    expect(sandbox.branchExists('feature/remote')).toBe(true);
    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe(
      'feature/remote',
    );
    expect(read(sandbox, 'README.md')).toBe('dirty\n');
    expect(sandbox.stashCount()).toBe(0);
    expect(
      report.items.some(
        (item) => item.step === 'Checkout' && item.status === 'ok',
      ),
    ).toBe(true);
  });

  it('stashes uncommitted and untracked changes and restores them on the target branch', async () => {
    const sandbox = newSandbox();
    sandbox.createBranch('feature');
    sandbox.checkout('main');
    sandbox.write('README.md', 'dirty\n');
    sandbox.write('new-file.txt', 'untracked\n');

    const facts = await factsFor(sandbox.work);
    const hooks = createHooks();
    const report = await checkoutBranch(gitFor(sandbox), 'feature', facts, hooks);

    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe('feature');
    expect(read(sandbox, 'README.md')).toBe('dirty\n');
    expect(read(sandbox, 'new-file.txt')).toBe('untracked\n');
    expect(sandbox.stashCount()).toBe(0);
    expect(
      report.items.some(
        (item) => item.step === 'Restore stash' && item.status === 'ok',
      ),
    ).toBe(true);
    expect(hooks.stashEvents).toHaveLength(2);
    expect(hooks.stashEvents[0]?.branch).toBe('main');
    expect(hooks.stashEvents[1]).toBeNull();
  });

  it('restores the stash on the original branch when checkout fails', async () => {
    const sandbox = newSandbox();
    const tree = sandbox.revParse('HEAD^{tree}');
    writeFileSync(join(sandbox.work, '.git', 'refs', 'heads', 'broken'), `${tree}\n`);
    sandbox.write('README.md', 'dirty\n');
    sandbox.write('new-file.txt', 'untracked\n');

    const facts = await factsFor(sandbox.work);
    const hooks = createHooks();
    const report = await checkoutBranch(gitFor(sandbox), 'broken', facts, hooks);

    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe('main');
    expect(read(sandbox, 'README.md')).toBe('dirty\n');
    expect(read(sandbox, 'new-file.txt')).toBe('untracked\n');
    expect(sandbox.stashCount()).toBe(0);
    expect(
      report.items.some(
        (item) => item.step === 'Checkout' && item.status === 'failed',
      ),
    ).toBe(true);
    expect(
      report.items.some(
        (item) => item.step === 'Restore stash' && item.status === 'ok',
      ),
    ).toBe(true);
    expect(hooks.stashEvents).toHaveLength(2);
    expect(hooks.stashEvents[1]).toBeNull();
  });

  it('keeps the stash when restoring it conflicts on the target branch', async () => {
    const sandbox = newSandbox();
    sandbox.createBranch('feature', { push: false });
    sandbox.checkout('feature');
    sandbox.commit('feature change', 'README.md', 'feature\n');
    sandbox.checkout('main');
    sandbox.write('README.md', 'dirty\n');

    const facts = await factsFor(sandbox.work);
    const hooks = createHooks();
    const report = await checkoutBranch(gitFor(sandbox), 'feature', facts, hooks);

    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe('feature');
    expect(sandbox.stashCount()).toBe(1);
    expect(hooks.stashEvents).toHaveLength(1);
    const restore = report.items.find((item) => item.step === 'Restore stash');
    expect(restore?.status).toBe('conflict');
    expect(restore?.details).toEqual(['README.md']);
    expect(read(sandbox, 'README.md')).toContain('<<<<<<<');
  });

  it('reports the current branch without taking a stash', async () => {
    const sandbox = newSandbox();
    sandbox.write('README.md', 'dirty\n');

    const facts = await factsFor(sandbox.work);
    const hooks = createHooks();
    const report = await checkoutBranch(gitFor(sandbox), 'main', facts, hooks);

    expect(
      report.items.some(
        (item) =>
          item.step === 'Checkout' &&
          item.status === 'up-to-date' &&
          item.message === 'Already on main',
      ),
    ).toBe(true);
    expect(hooks.stashEvents).toHaveLength(0);
    expect(sandbox.stashCount()).toBe(0);
    expect(read(sandbox, 'README.md')).toBe('dirty\n');
  });

  it('reports a branch checked out in another worktree without touching the working tree', async () => {
    const sandbox = newSandbox();
    sandbox.createBranch('busy', { push: false });
    sandbox.checkout('main');
    sandbox.git(['worktree', 'add', join(sandbox.dir, 'other-worktree'), 'busy']);
    sandbox.write('README.md', 'dirty\n');

    const facts = await factsFor(sandbox.work);
    const hooks = createHooks();
    const report = await checkoutBranch(gitFor(sandbox), 'busy', facts, hooks);

    expect(
      report.items.some(
        (item) =>
          item.step === 'Checkout' &&
          item.status === 'failed' &&
          item.message === 'Branch busy is checked out in another worktree',
      ),
    ).toBe(true);
    expect(sandbox.git(['symbolic-ref', '--short', 'HEAD']).trim()).toBe('main');
    expect(hooks.stashEvents).toHaveLength(0);
    expect(sandbox.stashCount()).toBe(0);
    expect(read(sandbox, 'README.md')).toBe('dirty\n');
  });
});
