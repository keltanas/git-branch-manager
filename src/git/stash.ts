import { currentBranchName, getUnmergedPaths } from './model';
import { GitClient } from './runner';

export interface StashInfo {
  sha: string;
  message: string;
  branch: string | null;
}

export async function isDirty(git: GitClient): Promise<boolean> {
  const result = await git.runSafe(['status', '--porcelain=v1']);
  return result.exitCode === 0 && result.stdout.trim().length > 0;
}

export function stashMessage(reason: string): string {
  return `git-branch-manager:${reason}:${Date.now()}`;
}

export async function createTransparentStash(
  git: GitClient,
  reason: string,
): Promise<StashInfo | null> {
  if (!(await isDirty(git))) {
    return null;
  }
  const branch = await currentBranchName(git);
  const message = stashMessage(reason);
  const result = await git.runSafe([
    'stash',
    'push',
    '--include-untracked',
    '-m',
    message,
  ]);
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || 'git stash push failed');
  }
  const topSubject = await git.tryText(['log', '-1', '--format=%s', 'refs/stash']);
  if (!topSubject || !topSubject.includes(message)) {
    // git reported success without creating a stash (e.g. the tree became clean
    // between the status check and the stash). Do not claim an older stash.
    return null;
  }
  const sha = await git.tryText(['rev-parse', '--verify', 'refs/stash']);
  if (!sha) {
    return null;
  }
  return { sha, message, branch };
}

/**
 * Returns the stash ref for a commit, `null` when the list was read but the
 * entry is gone, and `undefined` when the stash list itself could not be read.
 */
export async function findStashRef(
  git: GitClient,
  sha: string,
): Promise<string | null | undefined> {
  const result = await git.runSafe(['stash', 'list', '--format=%H%x1f%gd']);
  if (result.exitCode !== 0) {
    return undefined;
  }
  for (const line of result.stdout.split('\n')) {
    const [entrySha, ref] = line.split('\x1f');
    if (entrySha === sha && ref) {
      return ref;
    }
  }
  return null;
}

export interface RestoreStashResult {
  ok: boolean;
  conflicts: string[];
  error?: string;
  missing?: boolean;
}

export async function restoreStash(git: GitClient, sha: string): Promise<RestoreStashResult> {
  const ref = await findStashRef(git, sha);
  if (ref === undefined) {
    return {
      ok: false,
      conflicts: [],
      error: 'git stash list failed',
    };
  }
  if (ref === null) {
    return {
      ok: false,
      conflicts: [],
      error: 'stash entry not found',
      missing: true,
    };
  }
  const result = await git.runSafe(['stash', 'pop', '--index', ref]);
  if (result.exitCode === 0) {
    return { ok: true, conflicts: [] };
  }
  const conflicts = await getUnmergedPaths(git);
  return {
    ok: false,
    conflicts,
    error: result.stderr.trim() || 'git stash pop failed',
  };
}
