import { describe, expect, it } from 'vitest';
import type { BranchInfo, OriginOnlyBranchInfo } from '../src/shared/types';
import {
  filterAndSortLocal,
  filterLocalBranches,
  filterOriginOnly,
  sortLocalBranches,
  sortOriginOnly,
  type BranchFilter,
  type BranchSort,
} from '../src/shared/viewModel';

function branch(overrides: Partial<BranchInfo> & { name: string }): BranchInfo {
  const { name, ...rest } = overrides;
  return {
    isCurrent: false,
    isMainline: false,
    hasOrigin: true,
    ahead: 0,
    behind: 0,
    lastCommitDate: 1_700_000_000,
    lastCommitAuthor: 'Test',
    mergedIntoMainline: false,
    inOtherWorktree: false,
    worktreePath: null,
    upstream: 'origin/' + name,
    ...rest,
    name,
  };
}

const filter: BranchFilter = {
  query: '',
  withOrigin: false,
  behindOnly: false,
  mergedOnly: false,
};

describe('filterLocalBranches', () => {
  const branches = [
    branch({ name: 'feature/login', behind: 2 }),
    branch({ name: 'feature/search', behind: 0 }),
    branch({ name: 'hotfix', hasOrigin: false, mergedIntoMainline: true }),
  ];

  it('matches names case-insensitively', () => {
    expect(
      filterLocalBranches(branches, { ...filter, query: 'LOGIN' }).map((b) => b.name),
    ).toEqual(['feature/login']);
  });

  it('filters by origin presence, behind and merged state', () => {
    expect(
      filterLocalBranches(branches, { ...filter, withOrigin: true }).map((b) => b.name),
    ).toEqual(['feature/login', 'feature/search']);
    expect(
      filterLocalBranches(branches, { ...filter, behindOnly: true }).map((b) => b.name),
    ).toEqual(['feature/login']);
    expect(
      filterLocalBranches(branches, { ...filter, mergedOnly: true }).map((b) => b.name),
    ).toEqual(['hotfix']);
  });
});

describe('filterOriginOnly', () => {
  const branches: OriginOnlyBranchInfo[] = [
    { name: 'origin-only', isMainline: false, lastCommitDate: 1, lastCommitAuthor: 'A' },
    { name: 'other', isMainline: true, lastCommitDate: 2, lastCommitAuthor: 'B' },
  ];

  it('returns every branch for an empty query', () => {
    expect(filterOriginOnly(branches, '').map((b) => b.name)).toEqual([
      'origin-only',
      'other',
    ]);
  });

  it('matches names case-insensitively', () => {
    expect(
      filterOriginOnly(branches, 'ORIGIN').map((b) => b.name),
    ).toEqual(['origin-only']);
  });

  it('sorts by date or by name', () => {
    expect(
      sortOriginOnly(branches, { key: 'date', direction: 'desc' }).map((b) => b.name),
    ).toEqual(['other', 'origin-only']);
    expect(
      sortOriginOnly(branches, { key: 'date', direction: 'asc' }).map((b) => b.name),
    ).toEqual(['origin-only', 'other']);
    expect(
      sortOriginOnly(branches, { key: 'name', direction: 'desc' }).map((b) => b.name),
    ).toEqual(['other', 'origin-only']);
  });
});

describe('sortLocalBranches', () => {
  const branches = [
    branch({ name: 'b', behind: 5, lastCommitDate: 10 }),
    branch({ name: 'a', behind: 1, lastCommitDate: 30 }),
    branch({ name: 'c', behind: 0, lastCommitDate: 20, mergedIntoMainline: true }),
  ];

  it('sorts by name and reverses direction', () => {
    const asc: BranchSort = { key: 'name', direction: 'asc' };
    const desc: BranchSort = { key: 'name', direction: 'desc' };
    expect(sortLocalBranches(branches, asc).map((b) => b.name)).toEqual(['a', 'b', 'c']);
    expect(sortLocalBranches(branches, desc).map((b) => b.name)).toEqual(['c', 'b', 'a']);
  });

  it('sorts by behind, date and merged state', () => {
    expect(
      sortLocalBranches(branches, { key: 'behind', direction: 'asc' }).map((b) => b.name),
    ).toEqual(['c', 'a', 'b']);
    expect(
      sortLocalBranches(branches, { key: 'date', direction: 'desc' }).map((b) => b.name),
    ).toEqual(['a', 'c', 'b']);
    expect(
      sortLocalBranches(branches, { key: 'merged', direction: 'desc' }).map((b) => b.name),
    ).toEqual(['c', 'a', 'b']);
  });

  it('combines filtering and sorting', () => {
    const result = filterAndSortLocal(
      branches,
      { ...filter, query: 'a' },
      { key: 'name', direction: 'asc' },
    );
    expect(result.map((b) => b.name)).toEqual(['a']);
  });
});
