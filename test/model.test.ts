import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  listWorktrees,
  parseTrack,
  readRepoModel,
  suggestReleaseName,
} from '../src/git/model';
import { GitClient } from '../src/git/runner';
import { Sandbox } from './helpers';

const sandboxes: Sandbox[] = [];

function newSandbox(initialReadme?: string): Sandbox {
  const sandbox = new Sandbox(initialReadme);
  sandboxes.push(sandbox);
  return sandbox;
}

afterEach(() => {
  while (sandboxes.length > 0) {
    sandboxes.pop()?.cleanup();
  }
});

describe('parseTrack', () => {
  it('parses ahead, behind and gone markers', () => {
    expect(parseTrack('[ahead 2, behind 3]')).toEqual({ ahead: 2, behind: 3, gone: false });
    expect(parseTrack('[ahead 1]')).toEqual({ ahead: 1, behind: 0, gone: false });
    expect(parseTrack('[behind 4]')).toEqual({ ahead: 0, behind: 4, gone: false });
    expect(parseTrack('[gone]')).toEqual({ ahead: 0, behind: 0, gone: true });
    expect(parseTrack('')).toEqual({ ahead: 0, behind: 0, gone: false });
  });
});

describe('suggestReleaseName', () => {
  it('increments the highest patch across local and remote branches', () => {
    expect(
      suggestReleaseName(
        {
          branchNames: ['release-v2.4.38', 'release-v2.4.9'],
          remoteNames: ['release-v2.5.0'],
          tags: [],
        },
        'release-v*',
      ),
    ).toBe('release-v2.5.1');
  });

  it('falls back to tags when no branch matches', () => {
    expect(
      suggestReleaseName(
        { branchNames: [], remoteNames: [], tags: ['v3.1.4', 'v3.0.9'] },
        'release-v*',
      ),
    ).toBe('release-v3.1.5');
  });

  it('falls back to the first patch when nothing matches', () => {
    expect(
      suggestReleaseName({ branchNames: ['feature'], remoteNames: [], tags: [] }, 'release-v*'),
    ).toBe('release-v0.0.1');
  });
});

describe('readRepoModel', () => {
  it('reports branches, ahead/behind, merged status and origin-only refs', async () => {
    const sandbox = newSandbox();
    const peer = sandbox.clonePeer();

    sandbox.createBranch('feature');
    sandbox.commit('feature work', 'feature.txt', 'feature\n');
    sandbox.pushCurrent();
    sandbox.checkout('main');
    sandbox.git(['merge', '--no-ff', '-m', 'merge feature', 'feature']);
    sandbox.pushCurrent();

    sandbox.createBranch('behind');
    sandbox.checkout('main');

    sandbox.createBranch('ahead');
    sandbox.commit('ahead work', 'ahead.txt', 'ahead\n');
    sandbox.checkout('main');

    sandbox.fetch(peer);
    sandbox.git(['checkout', '-b', 'behind', 'origin/behind'], peer);
    sandbox.commit('peer work', 'peer.txt', 'peer\n', peer);
    sandbox.push('behind', peer);

    sandbox.git(['checkout', '-b', 'remote-only', 'origin/main'], peer);
    sandbox.commit('remote work', 'remote.txt', 'remote\n', peer);
    sandbox.push('remote-only', peer);

    sandbox.fetch();

    const model = await readRepoModel(new GitClient(sandbox.work), {
      remote: 'origin',
      mainline: '',
    });

    expect(model.currentBranch).toBe('main');
    expect(model.detached).toBe(false);
    expect(model.hasRemote).toBe(true);
    expect(model.mainline).toBe('main');
    expect(model.mainlineRef).toBe('refs/remotes/origin/main');

    const byName = new Map(model.branches.map((branch) => [branch.name, branch]));
    expect(byName.get('feature')?.mergedIntoMainline).toBe(true);
    expect(byName.get('feature')?.hasOrigin).toBe(true);
    expect(byName.get('behind')?.behind).toBe(1);
    expect(byName.get('behind')?.ahead).toBe(0);
    // The local tip is still the mainline commit; only origin has moved on,
    // so nothing would be lost by deleting the local branch.
    expect(byName.get('behind')?.mergedIntoMainline).toBe(true);
    expect(byName.get('ahead')?.ahead).toBe(1);
    expect(byName.get('ahead')?.behind).toBe(0);
    expect(byName.get('ahead')?.mergedIntoMainline).toBe(false);
    expect(byName.get('main')?.isCurrent).toBe(true);

    expect(model.originOnly.map((branch) => branch.name)).toContain('remote-only');
    expect(model.originOnly.some((branch) => branch.name === 'feature')).toBe(false);
  });

  it('honours a configured mainline override', async () => {
    const sandbox = newSandbox();
    sandbox.createBranch('develop');
    sandbox.pushCurrent();
    sandbox.checkout('main');

    const model = await readRepoModel(new GitClient(sandbox.work), {
      remote: 'origin',
      mainline: 'develop',
    });

    expect(model.mainline).toBe('develop');
    expect(model.mainlineRef).toBe('refs/remotes/origin/develop');
  });

  it('marks branches checked out in another worktree', async () => {
    const sandbox = newSandbox();
    sandbox.createBranch('wt');
    sandbox.pushCurrent();
    sandbox.checkout('main');
    const worktreePath = join(sandbox.dir, 'wt-worktree');
    sandbox.git(['worktree', 'add', worktreePath, 'wt']);

    const model = await readRepoModel(new GitClient(sandbox.work), {
      remote: 'origin',
      mainline: '',
    });
    const branch = model.branches.find((candidate) => candidate.name === 'wt');
    expect(branch?.inOtherWorktree).toBe(true);
    expect(branch?.worktreePath).toBe(worktreePath);

    const worktrees = await listWorktrees(new GitClient(sandbox.work));
    expect(worktrees.length).toBeGreaterThanOrEqual(2);
  });

  it('reports detached HEAD', async () => {
    const sandbox = newSandbox();
    sandbox.git(['checkout', '--detach', 'HEAD']);

    const model = await readRepoModel(new GitClient(sandbox.work), {
      remote: 'origin',
      mainline: '',
    });

    expect(model.detached).toBe(true);
    expect(model.currentBranch).toBeNull();
  });
});
