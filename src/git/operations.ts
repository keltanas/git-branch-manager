import type {
  OperationReport,
  ReleaseCheckpoint,
  ReportItem,
  ReportKind,
  Translator,
} from '../shared/types';
import { GitClient, GitResult, lastLines } from './runner';
import {
  currentBranchName,
  getMergedLocalBranches,
  getUnmergedPaths,
  headSha,
  isMergeInProgress,
  listWorktrees,
  refExists,
  samePath,
} from './model';
import { createTransparentStash, restoreStash, StashInfo } from './stash';

export interface OperationHooks {
  t: Translator;
  log?: (line: string) => void;
  progress?: (message: string) => void;
  isCancelled?: () => boolean;
  onStash?: (info: StashInfo | null) => void | Promise<void>;
}

export interface RepoFacts {
  remote: string;
  hasRemote: boolean;
  currentBranch: string | null;
  detached: boolean;
  mainline: string | null;
  mainlineRef: string | null;
  stopOnFirstError: boolean;
}

export interface DivergedBranch {
  branch: string;
  localOnly: number;
  subjects: string[];
}

export interface UpdateOutcome {
  report: OperationReport;
  diverged: DivergedBranch[];
}

export interface MergeOptions {
  /** Push each merged branch after a successful merge. */
  push: boolean;
}

export interface ReleaseParams {
  name: string;
  base: string;
  sources: string[];
  push: boolean;
}

export interface ReleaseResult {
  report: OperationReport;
  checkpoint: ReleaseCheckpoint | null;
}

export interface FetchOutcome {
  ok: boolean;
  error?: string;
}

export function createReport(kind: ReportKind): OperationReport {
  return { kind, title: kind, startedAt: Date.now(), items: [] };
}

export function finishReport(report: OperationReport): OperationReport {
  report.finishedAt = Date.now();
  return report;
}

function addItem(
  report: OperationReport,
  branch: string,
  step: string,
  status: ReportItem['status'],
  message?: string,
  details?: string[],
): void {
  const item: ReportItem = { branch, step, status };
  if (message !== undefined) {
    item.message = message;
  }
  if (details && details.length > 0) {
    item.details = details;
  }
  report.items.push(item);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errText(result: GitResult): string {
  return lastLines(result.stderr || result.stdout) || 'git failed';
}

function remoteRef(facts: RepoFacts, branch: string): string {
  return `refs/remotes/${facts.remote}/${branch}`;
}

async function getConfig(git: GitClient, key: string): Promise<string | null> {
  const result = await git.runSafe(['config', '--get', key]);
  if (result.exitCode !== 0) {
    return null;
  }
  const value = result.stdout.trim();
  return value.length > 0 ? value : null;
}

async function determinePullFlags(git: GitClient, branch: string): Promise<string[]> {
  const branchRebase = await getConfig(git, `branch.${branch}.rebase`);
  const pullRebase = branchRebase ?? (await getConfig(git, 'pull.rebase'));
  let explicitMerge = false;
  if (pullRebase !== null) {
    const value = pullRebase.toLowerCase();
    if (['false', 'no', 'off', '0'].includes(value)) {
      explicitMerge = true;
    } else if (value === 'merges' || value === 'm') {
      return ['--rebase=merges'];
    } else {
      // "interactive" would launch an editor and hang the extension host, so it
      // is deliberately downgraded to a non-interactive rebase.
      return ['--rebase'];
    }
  }

  const pullFf = await getConfig(git, 'pull.ff');
  if (pullFf !== null) {
    const value = pullFf.toLowerCase();
    if (value === 'only') {
      return ['--ff-only'];
    }
    if (['false', 'no', 'off', '0'].includes(value)) {
      return ['--no-ff'];
    }
    if (['true', 'yes', 'on', '1'].includes(value)) {
      return ['--ff'];
    }
  }

  // An explicit merge strategy means "use git's normal merge behaviour"; only
  // with no configuration at all do we fall back to the safe FF-only default.
  return explicitMerge ? [] : ['--ff-only'];
}

async function worktreeOwners(git: GitClient): Promise<Map<string, string>> {
  const worktrees = await listWorktrees(git);
  const owners = new Map<string, string>();
  for (const worktree of worktrees) {
    if (worktree.branch) {
      owners.set(worktree.branch, worktree.path);
    }
  }
  return owners;
}

async function localCommitSubjects(
  git: GitClient,
  remoteRef: string,
  localRef: string,
  limit = 10,
): Promise<string[]> {
  const result = await git.runSafe([
    'log',
    '--format=%s',
    '-n',
    String(limit),
    `${remoteRef}..${localRef}`,
  ]);
  if (result.exitCode !== 0) {
    return [];
  }
  return result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

async function restoreStashItems(
  git: GitClient,
  branch: string,
  stash: StashInfo,
  hooks: OperationHooks,
): Promise<ReportItem[]> {
  const t = hooks.t;
  const restored = await restoreStash(git, stash.sha);
  if (restored.missing) {
    await hooks.onStash?.(null);
    return [
      {
        branch,
        step: t('Restore stash'),
        status: 'failed',
        message: t('Stash entry not found; the marker was cleared'),
      },
    ];
  }
  if (restored.ok) {
    await hooks.onStash?.(null);
    return [
      {
        branch,
        step: t('Restore stash'),
        status: 'ok',
        message: t('Changes restored from stash'),
      },
    ];
  }
  const message = t('Stash could not be restored: {0}', [restored.error ?? '']);
  if (restored.conflicts.length > 0) {
    return [
      {
        branch,
        step: t('Restore stash'),
        status: 'conflict',
        message,
        details: restored.conflicts,
      },
    ];
  }
  return [{ branch, step: t('Restore stash'), status: 'failed', message }];
}

async function restoreItems(
  git: GitClient,
  branch: string,
  stash: StashInfo,
  hooks: OperationHooks,
): Promise<ReportItem[]> {
  const t = hooks.t;
  if (stash.branch) {
    const current = await currentBranchName(git);
    if (current !== stash.branch) {
      return [
        {
          branch: stash.branch,
          step: t('Restore stash'),
          status: 'skipped',
          message: t('Stash kept: switch back to {0} to restore it', [stash.branch]),
        },
      ];
    }
  }
  return restoreStashItems(git, branch, stash, hooks);
}

async function pullCurrentInternal(
  git: GitClient,
  facts: RepoFacts,
  hooks: OperationHooks,
  options: { fetchFirst: boolean },
): Promise<ReportItem[]> {
  const t = hooks.t;
  const items: ReportItem[] = [];
  const branch = await currentBranchName(git);
  if (!branch) {
    items.push({
      branch: '',
      step: t('Pull'),
      status: 'failed',
      message: t('Detached HEAD'),
    });
    return items;
  }

  if (options.fetchFirst && facts.hasRemote) {
    hooks.progress?.(t('Fetching {0}…', [facts.remote]));
    const fetched = await git.runSafe(['fetch', facts.remote, '--prune'], { timeout: 120000 });
    if (fetched.exitCode !== 0) {
      items.push({
        branch,
        step: t('Fetch'),
        status: 'failed',
        message: errText(fetched),
      });
      return items;
    }
  }

  const upstream = await git.tryText([
    'rev-parse',
    '--abbrev-ref',
    '--symbolic-full-name',
    '@{u}',
  ]);
  if (!upstream) {
    items.push({
      branch,
      step: t('Pull'),
      status: 'failed',
      message: t('No upstream configured for {0}', [branch]),
    });
    return items;
  }

  let stash: StashInfo | null = null;
  try {
    stash = await createTransparentStash(git, 'pull');
    if (stash) {
      await hooks.onStash?.(stash);
    }
  } catch (error) {
    items.push({
      branch,
      step: t('Pull'),
      status: 'failed',
      message: errorMessage(error),
    });
    return items;
  }

  const before = await headSha(git);
  const flags = await determinePullFlags(git, branch);
  hooks.progress?.(t('Pulling {0}…', [branch]));
  const pulled = await git.runSafe(['pull', ...flags]);
  const conflicts = await getUnmergedPaths(git);
  const merging = await isMergeInProgress(git);

  if (pulled.exitCode !== 0) {
    if (conflicts.length > 0 || merging) {
      items.push({
        branch,
        step: t('Pull'),
        status: 'conflict',
        message: t('Pull stopped with conflicts in {0} file(s); stashed changes were kept', [
          conflicts.length,
        ]),
        details: conflicts,
      });
      return items;
    }
    items.push({
      branch,
      step: t('Pull'),
      status: 'failed',
      message: errText(pulled),
    });
    if (stash) {
      items.push(...(await restoreItems(git, branch, stash, hooks)));
    }
    return items;
  }

  const after = await headSha(git);
  if (before && after && before === after) {
    items.push({
      branch,
      step: t('Pull'),
      status: 'up-to-date',
      message: t('Already up to date'),
    });
  } else {
    let count = 0;
    if (before && after) {
      const text = await git.tryText(['rev-list', '--count', `${before}..${after}`]);
      count = Number(text) || 0;
    }
    items.push({
      branch,
      step: t('Pull'),
      status: 'ok',
      message: t('Pulled {0} commit(s)', [count]),
    });
  }

  if (stash) {
    items.push(...(await restoreItems(git, branch, stash, hooks)));
  }
  return items;
}

export async function pullCurrentBranch(
  git: GitClient,
  facts: RepoFacts,
  hooks: OperationHooks,
): Promise<OperationReport> {
  const report = createReport('pull');
  if (hooks.isCancelled?.()) {
    report.cancelled = true;
    return finishReport(report);
  }
  const items = await pullCurrentInternal(git, facts, hooks, {
    fetchFirst: facts.hasRemote,
  });
  report.items.push(...items);
  if (hooks.isCancelled?.()) {
    report.cancelled = true;
  }
  return finishReport(report);
}

export async function updateFromOrigin(
  git: GitClient,
  names: string[],
  facts: RepoFacts,
  hooks: OperationHooks,
): Promise<UpdateOutcome> {
  const t = hooks.t;
  const report = createReport('update');
  const diverged: DivergedBranch[] = [];
  const unique = [...new Set(names)];

  if (unique.length === 0) {
    return { report: finishReport(report), diverged };
  }

  if (!facts.hasRemote) {
    for (const name of unique) {
      addItem(
        report,
        name,
        t('Update'),
        'failed',
        t('Remote {0} is not configured', [facts.remote]),
      );
    }
    return { report: finishReport(report), diverged };
  }

  hooks.progress?.(t('Fetching {0}…', [facts.remote]));
  const fetched = await git.runSafe(['fetch', facts.remote, '--prune'], { timeout: 120000 });
  if (fetched.exitCode !== 0) {
    for (const name of unique) {
      addItem(report, name, t('Fetch'), 'failed', errText(fetched));
    }
    return { report: finishReport(report), diverged };
  }

  const current = await currentBranchName(git);
  const owners = await worktreeOwners(git);
  let stopped = false;

  if (current && unique.includes(current)) {
    const items = await pullCurrentInternal(git, facts, hooks, { fetchFirst: false });
    report.items.push(...items);
    if (items.some((item) => item.status === 'failed' || item.status === 'conflict')) {
      stopped = facts.stopOnFirstError;
    }
  }

  for (const name of unique) {
    if (name === current) {
      continue;
    }
    if (hooks.isCancelled?.()) {
      report.cancelled = true;
      break;
    }
    if (stopped) {
      addItem(report, name, t('Update'), 'skipped', t('Skipped after an error'));
      continue;
    }

    const localRef = `refs/heads/${name}`;
    const remote = remoteRef(facts, name);
    if (!(await refExists(git, localRef))) {
      addItem(report, name, t('Update'), 'failed', t('Branch {0} does not exist', [name]));
      if (facts.stopOnFirstError) {
        stopped = true;
      }
      continue;
    }
    const owner = owners.get(name);
    if (owner) {
      addItem(
        report,
        name,
        t('Update'),
        'skipped',
        t('Branch {0} is checked out in another worktree', [name]),
      );
      continue;
    }
    if (!(await refExists(git, remote))) {
      addItem(
        report,
        name,
        t('Update'),
        'skipped',
        t('Branch {0} has no {1} counterpart', [name, facts.remote]),
      );
      continue;
    }

    const localSha = await git.tryText(['rev-parse', localRef]);
    const remoteSha = await git.tryText(['rev-parse', remote]);
    if (!localSha || !remoteSha) {
      addItem(report, name, t('Update'), 'failed', t('Could not resolve {0}', [name]));
      if (facts.stopOnFirstError) {
        stopped = true;
      }
      continue;
    }
    if (localSha === remoteSha) {
      addItem(report, name, t('Update'), 'up-to-date', t('Already up to date'));
      continue;
    }
    const canFastForward = await git.ok(['merge-base', '--is-ancestor', localRef, remote]);
    if (!canFastForward) {
      const countText = await git.tryText(['rev-list', '--count', `${remote}..${localRef}`]);
      const localOnly = Number(countText) || 0;
      const subjects = await localCommitSubjects(git, remote, localRef);
      addItem(
        report,
        name,
        t('Update'),
        'diverged',
        t('Diverged from {0}: {1} local commit(s)', [`${facts.remote}/${name}`, localOnly]),
        subjects,
      );
      diverged.push({ branch: name, localOnly, subjects });
      continue;
    }

    const updated = await git.runSafe(['update-ref', localRef, remote, localSha]);
    if (updated.exitCode === 0) {
      addItem(
        report,
        name,
        t('Update'),
        'ok',
        t('Fast-forwarded to {0}', [`${facts.remote}/${name}`]),
      );
    } else {
      addItem(report, name, t('Update'), 'failed', errText(updated));
      if (facts.stopOnFirstError) {
        stopped = true;
      }
    }
  }

  return { report: finishReport(report), diverged };
}

async function pushBranch(
  git: GitClient,
  facts: RepoFacts,
  branch: string,
  report: OperationReport,
  hooks: OperationHooks,
): Promise<boolean> {
  const t = hooks.t;
  const hasCounterpart = await refExists(git, remoteRef(facts, branch));
  const args = hasCounterpart
    ? ['push', facts.remote, branch]
    : ['push', '-u', facts.remote, branch];
  const pushed = await git.runSafe(args, { timeout: 300000 });
  if (pushed.exitCode !== 0) {
    addItem(report, branch, t('Push'), 'failed', errText(pushed));
    return false;
  }
  addItem(
    report,
    branch,
    t('Push'),
    'ok',
    hasCounterpart
      ? t('Pushed {0}', [branch])
      : t('Created {0} on {1}', [branch, facts.remote]),
  );
  return true;
}

export async function mergeMainlineInto(
  git: GitClient,
  names: string[],
  facts: RepoFacts,
  hooks: OperationHooks,
  options: MergeOptions,
): Promise<OperationReport> {
  const t = hooks.t;
  const report = createReport('merge-mainline');
  const unique = [...new Set(names)];

  if (!facts.mainline || !facts.mainlineRef) {
    for (const name of unique) {
      addItem(
        report,
        name,
        t('Merge'),
        'failed',
        t('Mainline is unknown; configure gitBranchManager.mainline'),
      );
    }
    return finishReport(report);
  }
  // A local merge uses the mainline as it already is; only pushing needs a
  // remote. Without one, mainlineRef points at the local mainline branch.
  if (options.push && !facts.hasRemote) {
    for (const name of unique) {
      addItem(
        report,
        name,
        t('Merge'),
        'failed',
        t('Remote {0} is not configured', [facts.remote]),
      );
    }
    return finishReport(report);
  }
  if (unique.length === 0) {
    return finishReport(report);
  }

  // Merge & push and Merge both fetch first so the merge starts from the
  // freshest mainline; only the push step depends on the chosen button.
  if (facts.hasRemote) {
    hooks.progress?.(t('Fetching {0}…', [facts.remote]));
    const fetched = await git.runSafe(['fetch', facts.remote, '--prune'], {
      timeout: 120000,
    });
    if (fetched.exitCode !== 0) {
      for (const name of unique) {
        addItem(report, name, t('Fetch'), 'failed', errText(fetched));
      }
      return finishReport(report);
    }
  }

  const original = await currentBranchName(git);
  if (!original) {
    for (const name of unique) {
      addItem(report, name, t('Merge'), 'failed', t('Detached HEAD'));
    }
    return finishReport(report);
  }

  const owners = await worktreeOwners(git);
  let stash: StashInfo | null = null;
  try {
    stash = await createTransparentStash(git, 'merge-mainline');
    if (stash) {
      await hooks.onStash?.(stash);
    }
  } catch (error) {
    for (const name of unique) {
      addItem(report, name, t('Merge'), 'failed', errorMessage(error));
    }
    return finishReport(report);
  }

  let stopped = false;
  try {
    for (const name of unique) {
      if (hooks.isCancelled?.()) {
        report.cancelled = true;
        break;
      }
      if (stopped) {
        addItem(report, name, t('Merge'), 'skipped', t('Skipped after an error'));
        continue;
      }
      if (name === facts.mainline) {
        addItem(report, name, t('Merge'), 'skipped', t('Branch {0} is the mainline', [name]));
        continue;
      }
      if (!(await refExists(git, `refs/heads/${name}`))) {
        addItem(report, name, t('Merge'), 'failed', t('Branch {0} does not exist', [name]));
        if (facts.stopOnFirstError) {
          stopped = true;
        }
        continue;
      }
      const owner = owners.get(name);
      if (owner && !samePath(owner, git.root)) {
        addItem(
          report,
          name,
          t('Merge'),
          'skipped',
          t('Branch {0} is checked out in another worktree', [name]),
        );
        continue;
      }

      if ((await currentBranchName(git)) !== name) {
        const checkedOut = await git.runSafe(['checkout', name]);
        if (checkedOut.exitCode !== 0) {
          addItem(
            report,
            name,
            t('Checkout'),
            'failed',
            t('Could not check out {0}: {1}', [name, errText(checkedOut)]),
          );
          if (facts.stopOnFirstError) {
            stopped = true;
          }
          continue;
        }
      }

      const before = await headSha(git);
      hooks.progress?.(t('Merging {0} into {1}…', [facts.mainline, name]));
      const merged = await git.runSafe(['merge', '--no-edit', facts.mainlineRef]);
      const conflicts = await getUnmergedPaths(git);
      if (merged.exitCode !== 0) {
        if (conflicts.length > 0) {
          addItem(
            report,
            name,
            t('Merge'),
            'conflict',
            t('Merge conflict; the merge was aborted'),
            conflicts,
          );
          await git.runSafe(['merge', '--abort']);
          if (facts.stopOnFirstError) {
            stopped = true;
          }
          continue;
        }
        if (await isMergeInProgress(git)) {
          await git.runSafe(['merge', '--abort']);
        }
        addItem(report, name, t('Merge'), 'failed', errText(merged));
        if (facts.stopOnFirstError) {
          stopped = true;
        }
        continue;
      }

      const after = await headSha(git);
      if (before && after && before === after) {
        addItem(
          report,
          name,
          t('Merge'),
          'up-to-date',
          t('Already contains {0}', [facts.mainline]),
        );
      } else {
        addItem(report, name, t('Merge'), 'ok', t('Merged {0}', [facts.mainline]));
      }

      if (options.push) {
        const pushed = await pushBranch(git, facts, name, report, hooks);
        if (!pushed && facts.stopOnFirstError) {
          stopped = true;
        }
      }
    }
  } finally {
    const now = await currentBranchName(git);
    if (original && now !== original) {
      const restored = await git.runSafe(['checkout', original]);
      if (restored.exitCode === 0) {
        addItem(
          report,
          original,
          t('Restore branch'),
          'ok',
          t('Switched back to {0}', [original]),
        );
      } else {
        addItem(report, original, t('Restore branch'), 'failed', errText(restored));
      }
    }
    if (stash) {
      report.items.push(...(await restoreItems(git, original, stash, hooks)));
    }
  }

  return finishReport(report);
}

interface ReleaseRuntime {
  name: string;
  base: string;
  sources: string[];
  push: boolean;
  originalBranch: string | null;
  stash: StashInfo | null;
  startedAt: number;
}

interface MergeLoopResult {
  checkpoint: ReleaseCheckpoint | null;
  cancelled: boolean;
  failed: boolean;
  failedIndex: number | null;
}

async function mergeRemainingSources(
  git: GitClient,
  runtime: ReleaseRuntime,
  startIndex: number,
  facts: RepoFacts,
  hooks: OperationHooks,
  report: OperationReport,
): Promise<MergeLoopResult> {
  const t = hooks.t;
  for (let index = startIndex; index < runtime.sources.length; index += 1) {
    if (hooks.isCancelled?.()) {
      report.cancelled = true;
      return {
        checkpoint: null,
        cancelled: true,
        failed: false,
        failedIndex: null,
      };
    }
    const source = runtime.sources[index];
    if (!source) {
      continue;
    }
    if (!(await refExists(git, `refs/heads/${source}`))) {
      addItem(
        report,
        source,
        t('Merge'),
        'failed',
        t('Branch {0} does not exist', [source]),
      );
      return {
        checkpoint: null,
        cancelled: false,
        failed: true,
        failedIndex: index,
      };
    }

    const before = await headSha(git);
    hooks.progress?.(t('Merging {0}…', [source]));
    const merged = await git.runSafe([
      'merge',
      '--no-ff',
      '--no-edit',
      `refs/heads/${source}`,
    ]);
    const conflicts = await getUnmergedPaths(git);
    if (merged.exitCode !== 0) {
      if (conflicts.length > 0) {
        addItem(
          report,
          source,
          t('Merge'),
          'conflict',
          t('Conflicts in {0} file(s)', [conflicts.length]),
          conflicts,
        );
        return {
          checkpoint: {
            kind: 'release',
            name: runtime.name,
            base: runtime.base,
            sources: [...runtime.sources],
            index,
            originalBranch: runtime.originalBranch,
            push: runtime.push,
            stashSha: runtime.stash?.sha ?? null,
            stashMessage: runtime.stash?.message ?? null,
            startedAt: runtime.startedAt,
            conflictBranch: source,
            unmergedPaths: conflicts,
            pausedReason: 'conflict',
          },
          cancelled: false,
          failed: false,
          failedIndex: null,
        };
      }
      if (await isMergeInProgress(git)) {
        await git.runSafe(['merge', '--abort']);
      }
      addItem(report, source, t('Merge'), 'failed', errText(merged));
      return {
        checkpoint: null,
        cancelled: false,
        failed: true,
        failedIndex: index,
      };
    }

    const after = await headSha(git);
    if (before && after && before === after) {
      addItem(report, source, t('Merge'), 'up-to-date', t('Already included'));
    } else {
      addItem(report, source, t('Merge'), 'ok', t('Merged {0}', [source]));
    }
  }
  return {
    checkpoint: null,
    cancelled: false,
    failed: false,
    failedIndex: null,
  };
}

async function restoreOriginalBranch(
  git: GitClient,
  original: string | null,
  report: OperationReport,
  hooks: OperationHooks,
): Promise<void> {
  if (!original) {
    return;
  }
  const current = await currentBranchName(git);
  if (current === original) {
    return;
  }
  const t = hooks.t;
  const restored = await git.runSafe(['checkout', original]);
  if (restored.exitCode === 0) {
    addItem(report, original, t('Restore branch'), 'ok', t('Switched back to {0}', [original]));
  } else {
    addItem(report, original, t('Restore branch'), 'failed', errText(restored));
  }
}

async function cleanupRelease(
  git: GitClient,
  runtime: ReleaseRuntime,
  keepBranch: boolean,
  report: OperationReport,
  hooks: OperationHooks,
): Promise<void> {
  const t = hooks.t;
  const current = await currentBranchName(git);
  if (current === runtime.name && (await isMergeInProgress(git))) {
    const aborted = await git.runSafe(['merge', '--abort']);
    if (aborted.exitCode === 0) {
      addItem(report, runtime.name, t('Abort'), 'ok', t('The conflicted merge was aborted'));
    } else {
      addItem(report, runtime.name, t('Abort'), 'failed', errText(aborted));
    }
  }
  await restoreOriginalBranch(git, runtime.originalBranch, report, hooks);
  if (keepBranch) {
    addItem(report, runtime.name, t('Release branch'), 'skipped', t('Kept release branch {0}', [runtime.name]));
  } else {
    const deleted = await git.runSafe(['branch', '-D', runtime.name]);
    if (deleted.exitCode === 0) {
      addItem(report, runtime.name, t('Release branch'), 'ok', t('Deleted release branch {0}', [runtime.name]));
    } else {
      addItem(report, runtime.name, t('Release branch'), 'failed', errText(deleted));
    }
  }
  if (runtime.stash) {
    report.items.push(
      ...(await restoreItems(git, runtime.originalBranch ?? runtime.name, runtime.stash, hooks)),
    );
  }
}

async function finalizeRelease(
  git: GitClient,
  runtime: ReleaseRuntime,
  facts: RepoFacts,
  report: OperationReport,
  hooks: OperationHooks,
): Promise<void> {
  const t = hooks.t;
  if (runtime.stash) {
    if (
      runtime.originalBranch &&
      (await currentBranchName(git)) !== runtime.originalBranch
    ) {
      // Restore the stash on the branch it was taken from, then return to the
      // release branch so the user still ends up where the build left them.
      const checkedOut = await git.runSafe(['checkout', runtime.originalBranch]);
      if (checkedOut.exitCode === 0) {
        const items = await restoreItems(
          git,
          runtime.originalBranch,
          runtime.stash,
          hooks,
        );
        report.items.push(...items);
        const restored = items.every((item) => item.status === 'ok');
        if (restored) {
          const back = await git.runSafe(['checkout', runtime.name]);
          if (back.exitCode !== 0) {
            addItem(report, runtime.name, t('Checkout'), 'failed', errText(back));
          }
        }
      } else {
        addItem(
          report,
          runtime.originalBranch,
          t('Restore branch'),
          'failed',
          errText(checkedOut),
        );
        addItem(
          report,
          runtime.name,
          t('Restore stash'),
          'skipped',
          t('Stash kept: switch back to {0} to restore it', [runtime.originalBranch]),
        );
      }
    } else {
      report.items.push(
        ...(await restoreItems(git, runtime.name, runtime.stash, hooks)),
      );
    }
  }
  if (!runtime.push) {
    return;
  }
  if (!facts.hasRemote) {
    addItem(
      report,
      runtime.name,
      t('Push'),
      'failed',
      t('Remote {0} is not configured', [facts.remote]),
    );
    return;
  }
  const hasCounterpart = await refExists(git, remoteRef(facts, runtime.name));
  const args = hasCounterpart
    ? ['push', facts.remote, runtime.name]
    : ['push', '-u', facts.remote, runtime.name];
  const pushed = await git.runSafe(args, { timeout: 300000 });
  if (pushed.exitCode !== 0) {
    addItem(report, runtime.name, t('Push'), 'failed', errText(pushed));
  } else {
    addItem(report, runtime.name, t('Push'), 'ok', t('Pushed {0}', [runtime.name]));
  }
}

function runtimeFromCheckpoint(checkpoint: ReleaseCheckpoint): ReleaseRuntime {
  return {
    name: checkpoint.name,
    base: checkpoint.base,
    sources: [...checkpoint.sources],
    push: checkpoint.push,
    originalBranch: checkpoint.originalBranch,
    stash: checkpoint.stashSha
      ? {
          sha: checkpoint.stashSha,
          message: checkpoint.stashMessage ?? '',
          branch: checkpoint.originalBranch,
        }
      : null,
    startedAt: checkpoint.startedAt,
  };
}

export async function releaseBuild(
  git: GitClient,
  params: ReleaseParams,
  facts: RepoFacts,
  hooks: OperationHooks,
): Promise<ReleaseResult> {
  const t = hooks.t;
  const report = createReport('release');

  if (!facts.hasRemote) {
    addItem(
      report,
      '',
      t('Fetch'),
      'failed',
      t('Remote {0} is not configured', [facts.remote]),
    );
    return { report: finishReport(report), checkpoint: null };
  }

  hooks.progress?.(t('Fetching {0}…', [facts.remote]));
  const fetched = await git.runSafe(['fetch', facts.remote, '--prune'], { timeout: 120000 });
  if (fetched.exitCode !== 0) {
    addItem(report, '', t('Fetch'), 'failed', errText(fetched));
    return { report: finishReport(report), checkpoint: null };
  }

  const name = params.name.trim();
  const valid = name
    ? await git.runSafe(['check-ref-format', '--branch', name])
    : { exitCode: 1 } as GitResult;
  if (!name || valid.exitCode !== 0) {
    addItem(report, name, t('Release branch'), 'failed', t('Invalid branch name'));
    return { report: finishReport(report), checkpoint: null };
  }
  if (await refExists(git, `refs/heads/${name}`)) {
    addItem(
      report,
      name,
      t('Release branch'),
      'failed',
      t('Branch {0} already exists', [name]),
    );
    return { report: finishReport(report), checkpoint: null };
  }
  if (!(await refExists(git, params.base))) {
    addItem(
      report,
      name,
      t('Release branch'),
      'failed',
      t('Base {0} does not exist', [params.base]),
    );
    return { report: finishReport(report), checkpoint: null };
  }
  const sources = [...new Set(params.sources)];
  if (sources.length === 0) {
    addItem(report, name, t('Release branch'), 'failed', t('No source branches selected'));
    return { report: finishReport(report), checkpoint: null };
  }

  const original = await currentBranchName(git);
  if (!original) {
    addItem(report, name, t('Release branch'), 'failed', t('Detached HEAD'));
    return { report: finishReport(report), checkpoint: null };
  }

  let stash: StashInfo | null = null;
  try {
    stash = await createTransparentStash(git, 'release');
    if (stash) {
      await hooks.onStash?.(stash);
    }
  } catch (error) {
    addItem(report, name, t('Release branch'), 'failed', errorMessage(error));
    return { report: finishReport(report), checkpoint: null };
  }

  const created = await git.runSafe(['checkout', '-b', name, params.base]);
  if (created.exitCode !== 0) {
    addItem(
      report,
      name,
      t('Checkout'),
      'failed',
      t('Could not create {0}: {1}', [name, errText(created)]),
    );
    if (stash) {
      report.items.push(...(await restoreItems(git, original, stash, hooks)));
    }
    return { report: finishReport(report), checkpoint: null };
  }
  addItem(
    report,
    name,
    t('Checkout'),
    'ok',
    t('Created release branch {0} from {1}', [name, params.base]),
  );

  const runtime: ReleaseRuntime = {
    name,
    base: params.base,
    sources,
    push: params.push,
    originalBranch: original,
    stash,
    startedAt: report.startedAt,
  };

  const loop = await mergeRemainingSources(git, runtime, 0, facts, hooks, report);
  if (loop.checkpoint) {
    report.paused = true;
    report.pausedReason = 'conflict';
    return { report: finishReport(report), checkpoint: loop.checkpoint };
  }
  if (loop.cancelled) {
    await restoreOriginalBranch(git, original, report, hooks);
    if (stash) {
      report.items.push(...(await restoreItems(git, original, stash, hooks)));
    }
    addItem(
      report,
      name,
      t('Release branch'),
      'skipped',
      t('Kept release branch {0}', [name]),
    );
    return { report: finishReport(report), checkpoint: null };
  }
  if (loop.failed) {
    await cleanupRelease(git, runtime, false, report, hooks);
    return { report: finishReport(report), checkpoint: null };
  }

  await finalizeRelease(git, runtime, facts, report, hooks);
  return { report: finishReport(report), checkpoint: null };
}

export async function resumeRelease(
  git: GitClient,
  checkpoint: ReleaseCheckpoint,
  facts: RepoFacts,
  hooks: OperationHooks,
): Promise<ReleaseResult> {
  const t = hooks.t;
  const report = createReport('release');
  const current = await currentBranchName(git);
  if (current !== checkpoint.name) {
    addItem(
      report,
      checkpoint.name,
      t('Continue'),
      'failed',
      t('Branch {0} must be checked out to resume', [checkpoint.name]),
    );
    report.paused = true;
    report.pausedReason = 'error';
    return { report: finishReport(report), checkpoint };
  }

  const conflicts = await getUnmergedPaths(git);
  if (conflicts.length > 0) {
    addItem(
      report,
      checkpoint.conflictBranch,
      t('Continue'),
      'conflict',
      t('Conflicts are still present in {0} file(s)', [conflicts.length]),
      conflicts,
    );
    report.paused = true;
    report.pausedReason = 'conflict';
    return {
      report: finishReport(report),
      checkpoint: { ...checkpoint, unmergedPaths: conflicts },
    };
  }

  if (await isMergeInProgress(git)) {
    const committed = await git.runSafe(['commit', '--no-edit']);
    if (committed.exitCode !== 0) {
      addItem(
        report,
        checkpoint.conflictBranch,
        t('Continue'),
        'failed',
        t('Could not commit the merge: {0}', [errText(committed)]),
      );
      report.paused = true;
      report.pausedReason = 'error';
      return { report: finishReport(report), checkpoint };
    }
    addItem(
      report,
      checkpoint.conflictBranch,
      t('Continue'),
      'ok',
      t('Merge conflict resolved'),
    );
  } else {
    const completed = await git.ok([
      'merge-base',
      '--is-ancestor',
      `refs/heads/${checkpoint.conflictBranch}`,
      'HEAD',
    ]);
    if (!completed) {
      addItem(
        report,
        checkpoint.conflictBranch,
        t('Continue'),
        'failed',
        t('Merge of {0} is not completed', [checkpoint.conflictBranch]),
      );
      report.paused = true;
      report.pausedReason = 'error';
      return { report: finishReport(report), checkpoint };
    }
  }

  const runtime = runtimeFromCheckpoint(checkpoint);
  const loop = await mergeRemainingSources(
    git,
    runtime,
    checkpoint.index + 1,
    facts,
    hooks,
    report,
  );
  if (loop.checkpoint) {
    report.paused = true;
    report.pausedReason = 'conflict';
    return { report: finishReport(report), checkpoint: loop.checkpoint };
  }
  if (loop.cancelled) {
    await restoreOriginalBranch(git, runtime.originalBranch, report, hooks);
    if (runtime.stash) {
      report.items.push(
        ...(await restoreItems(
          git,
          runtime.originalBranch ?? runtime.name,
          runtime.stash,
          hooks,
        )),
      );
    }
    addItem(
      report,
      runtime.name,
      t('Release branch'),
      'skipped',
      t('Kept release branch {0}', [runtime.name]),
    );
    return { report: finishReport(report), checkpoint: null };
  }
  if (loop.failed) {
    // The user may already have resolved and committed the conflict; deleting
    // the branch here would destroy that work. Keep it and let an explicit
    // Abort decide what happens to it.
    const failedIndex = loop.failedIndex;
    const retainedBase =
      failedIndex !== null && failedIndex > 0
        ? {
            ...checkpoint,
            index: failedIndex - 1,
            conflictBranch:
              checkpoint.sources[failedIndex - 1] ?? checkpoint.conflictBranch,
            unmergedPaths: [],
          }
        : checkpoint;
    const retained: ReleaseCheckpoint = { ...retainedBase, pausedReason: 'error' };
    report.paused = true;
    report.pausedReason = 'error';
    addItem(
      report,
      checkpoint.name,
      t('Release branch'),
      'skipped',
      t('Kept release branch {0}', [checkpoint.name]),
    );
    return { report: finishReport(report), checkpoint: retained };
  }

  await finalizeRelease(git, runtime, facts, report, hooks);
  return { report: finishReport(report), checkpoint: null };
}

export async function abortRelease(
  git: GitClient,
  checkpoint: ReleaseCheckpoint,
  keepBranch: boolean,
  hooks: OperationHooks,
): Promise<OperationReport> {
  const report = createReport('release');
  const runtime = runtimeFromCheckpoint(checkpoint);
  await cleanupRelease(git, runtime, keepBranch, report, hooks);
  return finishReport(report);
}

export interface DeleteOptions {
  force: boolean;
  deleteRemote: boolean;
}

export async function deleteBranches(
  git: GitClient,
  names: string[],
  options: DeleteOptions,
  facts: RepoFacts,
  hooks: OperationHooks,
): Promise<OperationReport> {
  const t = hooks.t;
  const report = createReport('delete');
  const current = await currentBranchName(git);
  const owners = await worktreeOwners(git);
  const merged = facts.mainlineRef
    ? await getMergedLocalBranches(git, facts.mainlineRef)
    : null;
  let stopped = false;

  for (const name of [...new Set(names)]) {
    if (hooks.isCancelled?.()) {
      report.cancelled = true;
      break;
    }
    if (stopped) {
      addItem(report, name, t('Delete'), 'skipped', t('Skipped after an error'));
      continue;
    }
    if (name === current) {
      addItem(
        report,
        name,
        t('Delete'),
        'skipped',
        t('Branch {0} is the current branch', [name]),
      );
      continue;
    }
    if (name === facts.mainline) {
      addItem(
        report,
        name,
        t('Delete'),
        'skipped',
        t('Branch {0} is the mainline', [name]),
      );
      continue;
    }
    if (owners.has(name)) {
      addItem(
        report,
        name,
        t('Delete'),
        'skipped',
        t('Branch {0} is checked out in another worktree', [name]),
      );
      continue;
    }
    if (!(await refExists(git, `refs/heads/${name}`))) {
      addItem(report, name, t('Delete'), 'failed', t('Branch {0} does not exist', [name]));
      if (facts.stopOnFirstError) {
        stopped = true;
      }
      continue;
    }
    if (!options.force) {
      if (!merged) {
        addItem(
          report,
          name,
          t('Delete'),
          'skipped',
          t('Cannot verify merge status: mainline is unknown'),
        );
        continue;
      }
      if (!merged.has(name)) {
        addItem(
          report,
          name,
          t('Delete'),
          'skipped',
          t('Branch {0} is not merged into {1}; use force delete', [
            name,
            facts.mainline ?? '',
          ]),
        );
        continue;
      }
    }

    const deleted = await git.runSafe(['branch', options.force ? '-D' : '-d', name]);
    if (deleted.exitCode !== 0) {
      // git branch -d checks the current HEAD/upstream; when the branch is
      // merged into the mainline but not into HEAD, retry with -D. The
      // safety check above already proved it is merged.
      const safeFallback =
        !options.force && merged?.has(name)
          ? await git.runSafe(['branch', '-D', name])
          : null;
      if (safeFallback && safeFallback.exitCode === 0) {
        addItem(report, name, t('Delete'), 'ok', t('Deleted local branch {0}', [name]));
      } else {
        addItem(report, name, t('Delete'), 'failed', errText(deleted));
        if (facts.stopOnFirstError) {
          stopped = true;
        }
        continue;
      }
    } else {
      addItem(report, name, t('Delete'), 'ok', t('Deleted local branch {0}', [name]));
    }

    if (!options.deleteRemote) {
      continue;
    }
    if (name === facts.mainline) {
      addItem(
        report,
        name,
        t('Delete on {0}', [facts.remote]),
        'skipped',
        t('Branch {0} is the mainline', [name]),
      );
      continue;
    }
    if (!facts.hasRemote) {
      addItem(
        report,
        name,
        t('Delete on {0}', [facts.remote]),
        'skipped',
        t('Remote {0} is not configured', [facts.remote]),
      );
      continue;
    }
    if (!(await refExists(git, remoteRef(facts, name)))) {
      addItem(
        report,
        name,
        t('Delete on {0}', [facts.remote]),
        'skipped',
        t('Branch {0} has no {1} counterpart', [name, facts.remote]),
      );
      continue;
    }
    const remoteDeleted = await git.runSafe(
      ['push', facts.remote, '--delete', name],
      { timeout: 300000 },
    );
    if (remoteDeleted.exitCode === 0) {
      addItem(
        report,
        name,
        t('Delete on {0}', [facts.remote]),
        'ok',
        t('Deleted {0} on {1}', [name, facts.remote]),
      );
    } else {
      addItem(
        report,
        name,
        t('Delete on {0}', [facts.remote]),
        'failed',
        errText(remoteDeleted),
      );
      if (facts.stopOnFirstError) {
        stopped = true;
      }
    }
  }

  return finishReport(report);
}

export async function analyzeDivergedBranches(
  git: GitClient,
  names: string[],
  facts: RepoFacts,
): Promise<DivergedBranch[]> {
  const result: DivergedBranch[] = [];
  for (const name of [...new Set(names)]) {
    const local = `refs/heads/${name}`;
    const remote = remoteRef(facts, name);
    if (!(await refExists(git, local)) || !(await refExists(git, remote))) {
      continue;
    }
    const localSha = await git.tryText(['rev-parse', local]);
    const remoteSha = await git.tryText(['rev-parse', remote]);
    if (!localSha || !remoteSha || localSha === remoteSha) {
      continue;
    }
    const countText = await git.tryText(['rev-list', '--count', `${remote}..${local}`]);
    result.push({
      branch: name,
      localOnly: Number(countText) || 0,
      subjects: await localCommitSubjects(git, remote, local),
    });
  }
  return result;
}

export async function forceUpdateBranches(
  git: GitClient,
  names: string[],
  facts: RepoFacts,
  hooks: OperationHooks,
): Promise<OperationReport> {
  const t = hooks.t;
  const report = createReport('force-update');
  const unique = [...new Set(names)];

  if (!facts.hasRemote) {
    for (const name of unique) {
      addItem(
        report,
        name,
        t('Force update'),
        'failed',
        t('Remote {0} is not configured', [facts.remote]),
      );
    }
    return finishReport(report);
  }

  hooks.progress?.(t('Fetching {0}…', [facts.remote]));
  const fetched = await git.runSafe(['fetch', facts.remote, '--prune'], { timeout: 120000 });
  if (fetched.exitCode !== 0) {
    for (const name of unique) {
      addItem(report, name, t('Fetch'), 'failed', errText(fetched));
    }
    return finishReport(report);
  }

  const owners = await worktreeOwners(git);
  let stopped = false;
  for (const name of unique) {
    if (hooks.isCancelled?.()) {
      report.cancelled = true;
      break;
    }
    if (stopped) {
      addItem(report, name, t('Force update'), 'skipped', t('Skipped after an error'));
      continue;
    }
    if (owners.has(name)) {
      addItem(
        report,
        name,
        t('Force update'),
        'skipped',
        t('Branch {0} is checked out in another worktree', [name]),
      );
      continue;
    }
    const local = `refs/heads/${name}`;
    const remote = remoteRef(facts, name);
    if (!(await refExists(git, local))) {
      addItem(
        report,
        name,
        t('Force update'),
        'failed',
        t('Branch {0} does not exist', [name]),
      );
      if (facts.stopOnFirstError) {
        stopped = true;
      }
      continue;
    }
    if (!(await refExists(git, remote))) {
      addItem(
        report,
        name,
        t('Force update'),
        'skipped',
        t('Branch {0} has no {1} counterpart', [name, facts.remote]),
      );
      continue;
    }
    const localSha = await git.tryText(['rev-parse', local]);
    const remoteSha = await git.tryText(['rev-parse', remote]);
    if (!localSha || !remoteSha) {
      addItem(report, name, t('Force update'), 'failed', t('Could not resolve {0}', [name]));
      if (facts.stopOnFirstError) {
        stopped = true;
      }
      continue;
    }
    if (localSha === remoteSha) {
      addItem(report, name, t('Force update'), 'up-to-date', t('Already up to date'));
      continue;
    }
    const countText = await git.tryText(['rev-list', '--count', `${remote}..${local}`]);
    const localOnly = Number(countText) || 0;
    const updated = await git.runSafe(['update-ref', local, remoteSha, localSha]);
    if (updated.exitCode === 0) {
      addItem(
        report,
        name,
        t('Force update'),
        'ok',
        t('Reset {0} to {1} ({2} local commit(s) discarded)', [
          name,
          `${facts.remote}/${name}`,
          localOnly,
        ]),
      );
    } else {
      addItem(report, name, t('Force update'), 'failed', errText(updated));
      if (facts.stopOnFirstError) {
        stopped = true;
      }
    }
  }

  return finishReport(report);
}

export async function createLocalBranches(
  git: GitClient,
  names: string[],
  facts: RepoFacts,
  hooks: OperationHooks,
): Promise<OperationReport> {
  const t = hooks.t;
  const report = createReport('create-local');
  const unique = [...new Set(names)];

  if (unique.length === 0) {
    return finishReport(report);
  }

  if (!facts.hasRemote) {
    for (const name of unique) {
      addItem(
        report,
        name,
        t('Create locally'),
        'failed',
        t('Remote {0} is not configured', [facts.remote]),
      );
    }
    return finishReport(report);
  }

  hooks.progress?.(t('Fetching {0}…', [facts.remote]));
  const fetched = await git.runSafe(['fetch', facts.remote, '--prune'], { timeout: 120000 });
  if (fetched.exitCode !== 0) {
    for (const name of unique) {
      addItem(report, name, t('Fetch'), 'failed', errText(fetched));
    }
    return finishReport(report);
  }

  let stopped = false;
  for (const name of unique) {
    if (hooks.isCancelled?.()) {
      report.cancelled = true;
      break;
    }
    if (stopped) {
      addItem(report, name, t('Create locally'), 'skipped', t('Skipped after an error'));
      continue;
    }

    const localRef = `refs/heads/${name}`;
    if (await refExists(git, localRef)) {
      addItem(
        report,
        name,
        t('Create locally'),
        'skipped',
        t('Branch {0} already exists locally', [name]),
      );
      continue;
    }
    const remote = remoteRef(facts, name);
    if (!(await refExists(git, remote))) {
      addItem(
        report,
        name,
        t('Create locally'),
        'skipped',
        t('Branch {0} has no {1} counterpart', [name, facts.remote]),
      );
      continue;
    }

    hooks.progress?.(t('Creating {0} locally…', [name]));
    const created = await git.runSafe(['branch', '--track', name, remote]);
    if (created.exitCode === 0) {
      addItem(
        report,
        name,
        t('Create locally'),
        'ok',
        t('Branch {0} created locally', [name]),
      );
    } else {
      addItem(report, name, t('Create locally'), 'failed', errText(created));
      if (facts.stopOnFirstError) {
        stopped = true;
      }
    }
  }

  return finishReport(report);
}

export async function checkoutBranch(
  git: GitClient,
  name: string,
  facts: RepoFacts,
  hooks: OperationHooks,
): Promise<OperationReport> {
  const t = hooks.t;
  const report = createReport('checkout');
  if (!name) {
    addItem(report, '', t('Checkout'), 'failed', t('Invalid branch name'));
    return finishReport(report);
  }

  const localRef = `refs/heads/${name}`;
  const localExists = await refExists(git, localRef);
  if (!localExists) {
    if (!facts.hasRemote) {
      addItem(
        report,
        name,
        t('Checkout'),
        'failed',
        t('Remote {0} is not configured', [facts.remote]),
      );
      return finishReport(report);
    }
    if (!(await refExists(git, remoteRef(facts, name)))) {
      addItem(
        report,
        name,
        t('Checkout'),
        'failed',
        t('Branch {0} has no {1} counterpart', [name, facts.remote]),
      );
      return finishReport(report);
    }
  } else {
    const current = await currentBranchName(git);
    if (current === name) {
      addItem(report, name, t('Checkout'), 'up-to-date', t('Already on {0}', [name]));
      return finishReport(report);
    }
    const owner = (await worktreeOwners(git)).get(name);
    if (owner && !samePath(owner, git.root)) {
      addItem(
        report,
        name,
        t('Checkout'),
        'failed',
        t('Branch {0} is checked out in another worktree', [name]),
      );
      return finishReport(report);
    }
  }

  let created = false;
  if (!localExists) {
    hooks.progress?.(t('Creating {0} locally…', [name]));
    const result = await git.runSafe(['branch', '--track', name, remoteRef(facts, name)]);
    if (result.exitCode !== 0) {
      addItem(
        report,
        name,
        t('Checkout'),
        'failed',
        t('Could not create {0}: {1}', [name, errText(result)]),
      );
      return finishReport(report);
    }
    created = true;
  }

  let stash: StashInfo | null = null;
  try {
    stash = await createTransparentStash(git, 'checkout');
    if (stash) {
      await hooks.onStash?.(stash);
      addItem(
        report,
        stash.branch ?? name,
        t('Stash'),
        'ok',
        t('Changes stashed temporarily'),
      );
    }
  } catch (error) {
    addItem(report, name, t('Checkout'), 'failed', errorMessage(error));
    return finishReport(report);
  }

  hooks.progress?.(t('Checking out {0}…', [name]));
  const checkedOut = await git.runSafe(['checkout', name]);
  if (checkedOut.exitCode !== 0) {
    addItem(
      report,
      name,
      t('Checkout'),
      'failed',
      t('Could not check out {0}: {1}', [name, errText(checkedOut)]),
    );
    if (stash) {
      // The checkout failed, so the stash goes back to the branch it came from.
      report.items.push(
        ...(await restoreItems(git, stash.branch ?? name, stash, hooks)),
      );
    }
    return finishReport(report);
  }

  addItem(
    report,
    name,
    t('Checkout'),
    'ok',
    created
      ? t('Created {0} and switched to it', [name])
      : t('Switched to {0}', [name]),
  );
  if (stash) {
    // Unlike the batch operations, check out carries the user's work to the
    // destination branch instead of restoring it on the branch it left.
    report.items.push(...(await restoreStashItems(git, name, stash, hooks)));
  }
  return finishReport(report);
}

export async function fetchRemote(
  git: GitClient,
  remote: string,
  hooks: OperationHooks,
): Promise<FetchOutcome> {
  hooks.progress?.(hooks.t('Fetching {0}…', [remote]));
  const fetched = await git.runSafe(['fetch', remote, '--prune'], { timeout: 120000 });
  if (fetched.exitCode !== 0) {
    return { ok: false, error: errText(fetched) };
  }
  return { ok: true };
}
