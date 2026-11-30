import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import type { BranchInfo, OriginOnlyBranchInfo } from '../shared/types';
import { GitClient } from './runner';

export interface WorktreeEntry {
  path: string;
  branch: string | null;
  detached: boolean;
}

export interface RepoModel {
  root: string;
  currentBranch: string | null;
  detached: boolean;
  remote: string;
  hasRemote: boolean;
  mainline: string | null;
  mainlineRef: string | null;
  branches: BranchInfo[];
  originOnly: OriginOnlyBranchInfo[];
  worktrees: WorktreeEntry[];
  unmergedPaths: string[];
  mergeInProgress: boolean;
  hasCommits: boolean;
}

export interface ModelSettings {
  remote: string;
  mainline: string;
}

interface RawRef {
  refname: string;
  date: number | null;
  author: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  gone: boolean;
  isHead: boolean;
}

const FIELD = '\x1f';

export function samePath(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

export function parseTrack(track: string): { ahead: number; behind: number; gone: boolean } {
  const gone = /\bgone\b/.test(track);
  const ahead = /ahead (\d+)/.exec(track);
  const behind = /behind (\d+)/.exec(track);
  return {
    ahead: ahead ? Number(ahead[1]) : 0,
    behind: behind ? Number(behind[1]) : 0,
    gone,
  };
}

function parseDate(value: string | undefined): number | null {
  if (!value) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function listRefs(git: GitClient, remote: string): Promise<RawRef[]> {
  const formatAtoms = [
    '%(refname)',
    '%(committerdate:unix)',
    '%(authorname)',
    '%(upstream:short)',
    '%(upstream:track)',
    '%(HEAD)',
  ];
  const result = await git.run(
    [
      'for-each-ref',
      `--format=${formatAtoms.join('%1f')}`,
      'refs/heads',
      `refs/remotes/${remote}`,
    ],
    { env: { LC_ALL: 'C', LANG: 'C' } },
  );
  const refs: RawRef[] = [];
  for (const line of result.stdout.split('\n')) {
    if (!line) {
      continue;
    }
    const parts = line.split(FIELD);
    const refname = parts[0];
    if (!refname || parts.length < 6) {
      continue;
    }
    const track = parseTrack(parts[4] ?? '');
    refs.push({
      refname,
      date: parseDate(parts[1]),
      author: parts[2] ?? '',
      upstream: parts[3] ? parts[3] : null,
      ahead: track.ahead,
      behind: track.behind,
      gone: track.gone,
      isHead: parts[5] === '*',
    });
  }
  return refs;
}

export async function listWorktrees(git: GitClient): Promise<WorktreeEntry[]> {
  const result = await git.runSafe(['worktree', 'list', '--porcelain']);
  if (result.exitCode !== 0) {
    return [];
  }
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | null = null;
  let bare = false;
  const flush = (): void => {
    if (!current) {
      return;
    }
    if (!bare) {
      entries.push(current);
    }
    current = null;
    bare = false;
  };
  for (const line of result.stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      flush();
      current = { path: line.slice('worktree '.length), branch: null, detached: false };
      continue;
    }
    if (!current) {
      continue;
    }
    if (line === 'bare') {
      bare = true;
    } else if (line === 'detached') {
      current.detached = true;
    } else if (line.startsWith('branch refs/heads/')) {
      current.branch = line.slice('branch refs/heads/'.length);
    }
  }
  flush();
  return entries;
}

export async function refExists(git: GitClient, ref: string): Promise<boolean> {
  return git.ok(['show-ref', '--verify', '--quiet', ref]);
}

export async function currentBranchName(git: GitClient): Promise<string | null> {
  return git.tryText(['symbolic-ref', '--quiet', '--short', 'HEAD']);
}

export async function getUnmergedPaths(git: GitClient): Promise<string[]> {
  const result = await git.runSafe(['diff', '--name-only', '--diff-filter=U', '-z']);
  if (result.exitCode !== 0) {
    return [];
  }
  return result.stdout.split('\0').filter((path) => path.length > 0);
}

export async function isMergeInProgress(git: GitClient): Promise<boolean> {
  return git.ok(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']);
}

export async function headSha(git: GitClient): Promise<string | null> {
  return git.tryText(['rev-parse', '--verify', 'HEAD']);
}

export function normalizeMainlineName(value: string, remote: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith('refs/remotes/')) {
    const remotePrefix = `refs/remotes/${remote}/`;
    return trimmed.startsWith(remotePrefix) ? trimmed.slice(remotePrefix.length) : trimmed;
  }
  if (trimmed.startsWith('refs/heads/')) {
    return trimmed.slice('refs/heads/'.length);
  }
  const remotePrefix = `${remote}/`;
  return trimmed.startsWith(remotePrefix) ? trimmed.slice(remotePrefix.length) : trimmed;
}

export async function resolveMainline(
  git: GitClient,
  remote: string,
  hasRemote: boolean,
  override: string,
): Promise<{ name: string | null; ref: string | null }> {
  const candidates: string[] = [];
  const normalizedOverride = normalizeMainlineName(override, remote);
  if (normalizedOverride) {
    candidates.push(normalizedOverride);
  } else if (hasRemote) {
    const symbolic = await git.tryText([
      'symbolic-ref',
      '--quiet',
      '--short',
      `refs/remotes/${remote}/HEAD`,
    ]);
    if (symbolic) {
      const name = symbolic.startsWith(`${remote}/`)
        ? symbolic.slice(remote.length + 1)
        : symbolic;
      candidates.push(name);
    }
    candidates.push('main', 'master');
  } else {
    candidates.push('main', 'master');
  }

  for (const name of candidates) {
    if (!name) {
      continue;
    }
    if (hasRemote && (await refExists(git, `refs/remotes/${remote}/${name}`))) {
      return { name, ref: `refs/remotes/${remote}/${name}` };
    }
    if (await refExists(git, `refs/heads/${name}`)) {
      return { name, ref: `refs/heads/${name}` };
    }
  }

  if (normalizedOverride) {
    return { name: normalizedOverride, ref: null };
  }
  return { name: null, ref: null };
}

export async function getMergedLocalBranches(
  git: GitClient,
  mainlineRef: string,
): Promise<Set<string> | null> {
  const result = await git.runSafe([
    'for-each-ref',
    `--merged=${mainlineRef}`,
    '--format=%(refname)',
    'refs/heads',
  ]);
  if (result.exitCode !== 0) {
    return null;
  }
  return new Set(
    result.stdout
      .split('\n')
      .filter(Boolean)
      .map((ref) => ref.replace(/^refs\/heads\//, '')),
  );
}

async function aheadBehind(
  git: GitClient,
  localRef: string,
  remoteRef: string,
): Promise<{ ahead: number; behind: number }> {
  const result = await git.runSafe(['rev-list', '--left-right', '--count', `${localRef}...${remoteRef}`]);
  if (result.exitCode !== 0) {
    return { ahead: 0, behind: 0 };
  }
  const [aheadText, behindText] = result.stdout.trim().split(/\s+/);
  return {
    ahead: Number(aheadText) || 0,
    behind: Number(behindText) || 0,
  };
}

export async function readRepoModel(
  git: GitClient,
  settings: ModelSettings,
): Promise<RepoModel> {
  const remote = settings.remote.trim() || 'origin';
  const remotesOutput = await git.runSafe(['remote']);
  const remotes = remotesOutput.stdout
    .split('\n')
    .map((name) => name.trim())
    .filter(Boolean);
  const hasRemote = remotes.includes(remote);

  const branch = await currentBranchName(git);
  const hasCommits = await git.ok(['rev-parse', '--verify', '--quiet', 'HEAD']);
  const detached = branch === null && hasCommits;

  const refs = await listRefs(git, remote);
  const remotePrefix = `refs/remotes/${remote}/`;
  const localRefs = refs.filter((ref) => ref.refname.startsWith('refs/heads/'));
  const remoteRefs = refs.filter(
    (ref) => ref.refname.startsWith(remotePrefix) && ref.refname !== `${remotePrefix}HEAD`,
  );
  const localNames = new Set(
    localRefs.map((ref) => ref.refname.slice('refs/heads/'.length)),
  );

  const worktrees = await listWorktrees(git);
  const worktreeByBranch = new Map<string, string>();
  for (const worktree of worktrees) {
    if (worktree.branch) {
      worktreeByBranch.set(worktree.branch, worktree.path);
    }
  }

  const mainline = await resolveMainline(git, remote, hasRemote, settings.mainline);
  const merged = mainline.ref ? await getMergedLocalBranches(git, mainline.ref) : null;
  const remoteNames = new Set(
    remoteRefs.map((ref) => ref.refname.slice(remotePrefix.length)),
  );

  const aheadBehindTasks = new Map<string, Promise<{ ahead: number; behind: number }>>();
  for (const ref of localRefs) {
    const name = ref.refname.slice('refs/heads/'.length);
    if (!remoteNames.has(name)) {
      continue;
    }
    const tracksCounterpart = ref.upstream === `${remote}/${name}` && !ref.gone;
    if (!tracksCounterpart) {
      aheadBehindTasks.set(
        name,
        aheadBehind(git, `refs/heads/${name}`, `${remotePrefix}${name}`),
      );
    }
  }

  const branches: BranchInfo[] = [];
  for (const ref of localRefs) {
    const name = ref.refname.slice('refs/heads/'.length);
    const hasOrigin = remoteNames.has(name);
    let ahead = 0;
    let behind = 0;
    if (hasOrigin) {
      if (ref.upstream === `${remote}/${name}` && !ref.gone) {
        ahead = ref.ahead;
        behind = ref.behind;
      } else {
        const computed = await (aheadBehindTasks.get(name) ?? Promise.resolve({ ahead: 0, behind: 0 }));
        ahead = computed.ahead;
        behind = computed.behind;
      }
    }
    const worktreePath = worktreeByBranch.get(name) ?? null;
    branches.push({
      name,
      isCurrent: ref.isHead || (branch !== null && branch === name),
      isMainline: mainline.name === name,
      hasOrigin,
      ahead,
      behind,
      lastCommitDate: ref.date,
      lastCommitAuthor: ref.author,
      mergedIntoMainline: merged ? merged.has(name) : null,
      inOtherWorktree: worktreePath !== null && !samePath(worktreePath, git.root),
      worktreePath,
      upstream: ref.upstream,
    });
  }
  branches.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const originOnly: OriginOnlyBranchInfo[] = remoteRefs
    .filter((ref) => !localNames.has(ref.refname.slice(remotePrefix.length)))
    .map((ref) => ({
      name: ref.refname.slice(remotePrefix.length),
      isMainline: mainline.name === ref.refname.slice(remotePrefix.length),
      lastCommitDate: ref.date,
      lastCommitAuthor: ref.author,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const unmergedPaths = await getUnmergedPaths(git);
  const mergeInProgress = await isMergeInProgress(git);

  return {
    root: git.root,
    currentBranch: hasCommits ? branch : null,
    detached,
    remote,
    hasRemote,
    mainline: mainline.name,
    mainlineRef: mainline.ref,
    branches,
    originOnly,
    worktrees,
    unmergedPaths,
    mergeInProgress,
    hasCommits,
  };
}

export async function listTags(git: GitClient): Promise<string[]> {
  const result = await git.runSafe(['tag', '--list']);
  if (result.exitCode !== 0) {
    return [];
  }
  return result.stdout
    .split('\n')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function globToRegExp(pattern: string): RegExp {
  let source = '^';
  for (const char of pattern) {
    if (char === '*') {
      source += '(.*)';
    } else if (char === '?') {
      source += '(.)';
    } else {
      source += char.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
    }
  }
  source += '$';
  return new RegExp(source);
}

interface SemVer {
  major: number;
  minor: number;
  patch: number;
}

function parseSemVer(name: string): SemVer | null {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(name);
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

function compareSemVer(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) {
    return a.major - b.major;
  }
  if (a.minor !== b.minor) {
    return a.minor - b.minor;
  }
  return a.patch - b.patch;
}

export interface ReleaseNameCandidates {
  branchNames: string[];
  remoteNames: string[];
  tags: string[];
}

export function suggestReleaseName(
  candidates: ReleaseNameCandidates,
  pattern: string,
): string {
  const trimmedPattern = pattern.trim();
  const starIndex = trimmedPattern.indexOf('*');
  if (!trimmedPattern || starIndex < 0) {
    return '';
  }
  const prefix = trimmedPattern.slice(0, starIndex);
  const matcher = globToRegExp(trimmedPattern);

  const collect = (names: string[]): SemVer | null => {
    let best: SemVer | null = null;
    for (const name of names) {
      if (!matcher.test(name)) {
        continue;
      }
      const version = parseSemVer(name);
      if (version && (!best || compareSemVer(version, best) > 0)) {
        best = version;
      }
    }
    return best;
  };

  let best = collect([...candidates.branchNames, ...candidates.remoteNames]);
  if (!best) {
    best = collect(candidates.tags);
  }
  if (!best) {
    // Tags often use a different prefix (v2.4.38) than branches. Fall back to
    // any tag carrying a semantic version so the suggestion stays useful.
    let fallback: SemVer | null = null;
    for (const tag of candidates.tags) {
      const version = parseSemVer(tag);
      if (version && (!fallback || compareSemVer(version, fallback) > 0)) {
        fallback = version;
      }
    }
    best = fallback;
  }
  if (!best) {
    return `${prefix}0.0.1`;
  }
  return `${prefix}${best.major}.${best.minor}.${best.patch + 1}`;
}

export async function suggestReleaseNameForRepo(
  git: GitClient,
  model: RepoModel,
  pattern: string,
): Promise<string> {
  const tags = await listTags(git);
  return suggestReleaseName(
    {
      branchNames: model.branches.map((branch) => branch.name),
      remoteNames: model.originOnly.map((branch) => branch.name),
      tags,
    },
    pattern,
  );
}
