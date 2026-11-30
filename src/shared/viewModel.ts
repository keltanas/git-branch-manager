import type { BranchInfo, OriginOnlyBranchInfo } from './types';

export interface BranchFilter {
  query: string;
  withOrigin: boolean;
  behindOnly: boolean;
  mergedOnly: boolean;
}

export type BranchSortKey = 'name' | 'origin' | 'ahead' | 'behind' | 'date' | 'merged';

export interface BranchSort {
  key: BranchSortKey;
  direction: 'asc' | 'desc';
}

function matchesQuery(name: string, query: string): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return true;
  }
  return name.toLowerCase().includes(trimmed);
}

export function filterLocalBranches(branches: BranchInfo[], filter: BranchFilter): BranchInfo[] {
  return branches.filter((branch) => {
    if (!matchesQuery(branch.name, filter.query)) {
      return false;
    }
    if (filter.withOrigin && !branch.hasOrigin) {
      return false;
    }
    if (filter.behindOnly && branch.behind <= 0) {
      return false;
    }
    if (filter.mergedOnly && branch.mergedIntoMainline !== true) {
      return false;
    }
    return true;
  });
}

export function filterOriginOnly(
  branches: OriginOnlyBranchInfo[],
  filter: BranchFilter,
  showOriginOnly: boolean,
): OriginOnlyBranchInfo[] {
  if (!showOriginOnly) {
    return [];
  }
  return branches.filter((branch) => {
    if (!matchesQuery(branch.name, filter.query)) {
      return false;
    }
    return true;
  });
}

function compareNames(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

function compareNullableNumbers(a: number | null, b: number | null): number {
  if (a === b) {
    return 0;
  }
  if (a === null) {
    return 1;
  }
  if (b === null) {
    return -1;
  }
  return a - b;
}

function compareNullableBooleans(a: boolean | null, b: boolean | null): number {
  if (a === b) {
    return 0;
  }
  if (a === null) {
    return 1;
  }
  if (b === null) {
    return -1;
  }
  return a ? 1 : -1;
}

function compareLocal(a: BranchInfo, b: BranchInfo, sort: BranchSort): number {
  switch (sort.key) {
    case 'name':
      return compareNames(a.name, b.name);
    case 'origin':
      return compareNullableBooleans(a.hasOrigin, b.hasOrigin);
    case 'ahead':
      return a.ahead - b.ahead;
    case 'behind':
      return a.behind - b.behind;
    case 'date':
      return compareNullableNumbers(a.lastCommitDate, b.lastCommitDate);
    case 'merged':
      return compareNullableBooleans(a.mergedIntoMainline, b.mergedIntoMainline);
  }
}

export function sortLocalBranches(branches: BranchInfo[], sort: BranchSort): BranchInfo[] {
  const factor = sort.direction === 'asc' ? 1 : -1;
  return [...branches].sort((a, b) => {
    const primary = compareLocal(a, b, sort);
    if (primary !== 0) {
      return primary * factor;
    }
    return compareNames(a.name, b.name);
  });
}

export function sortOriginOnly(
  branches: OriginOnlyBranchInfo[],
  sort: BranchSort,
): OriginOnlyBranchInfo[] {
  const factor = sort.direction === 'asc' ? 1 : -1;
  return [...branches].sort((a, b) => {
    let primary = 0;
    if (sort.key === 'date') {
      primary = compareNullableNumbers(a.lastCommitDate, b.lastCommitDate);
    } else {
      primary = compareNames(a.name, b.name);
    }
    if (primary !== 0) {
      return primary * factor;
    }
    return compareNames(a.name, b.name);
  });
}

export function filterAndSortLocal(
  branches: BranchInfo[],
  filter: BranchFilter,
  sort: BranchSort,
): BranchInfo[] {
  return sortLocalBranches(filterLocalBranches(branches, filter), sort);
}
