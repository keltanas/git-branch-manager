import * as vscode from 'vscode';
import type { PendingStashState, ReleaseCheckpoint } from './shared/types';

const KEY = 'gitBranchManager.workspaceState.v1';

interface StoreData {
  selectedRepo: string | null;
  selections: Record<string, string[]>;
  lastFetch: Record<string, number>;
  checkpoints: Record<string, ReleaseCheckpoint>;
  stashes: Record<string, PendingStashState>;
}

function emptyData(): StoreData {
  return {
    selectedRepo: null,
    selections: {},
    lastFetch: {},
    checkpoints: {},
    stashes: {},
  };
}

export class WorkspaceStore {
  private data: StoreData;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.data = context.workspaceState.get<StoreData>(KEY) ?? emptyData();
    // Defensive: older or hand-edited values may miss keys.
    this.data = {
      ...emptyData(),
      ...this.data,
    };
  }

  private persist(): void {
    void this.context.workspaceState.update(KEY, this.data);
  }

  getSelectedRepo(): string | null {
    return this.data.selectedRepo;
  }

  setSelectedRepo(root: string | null): void {
    if (this.data.selectedRepo === root) {
      return;
    }
    this.data.selectedRepo = root;
    this.persist();
  }

  getSelection(root: string): string[] {
    return this.data.selections[root] ?? [];
  }

  hasAnySelection(): boolean {
    return Object.values(this.data.selections).some(
      (names) => Array.isArray(names) && names.length > 0,
    );
  }

  setSelection(root: string, names: string[]): void {
    this.data.selections[root] = [...new Set(names)];
    this.persist();
  }

  getLastFetch(root: string): number | null {
    return this.data.lastFetch[root] ?? null;
  }

  setLastFetch(root: string, timestamp: number): void {
    this.data.lastFetch[root] = timestamp;
    this.persist();
  }

  getCheckpoint(root: string): ReleaseCheckpoint | null {
    return this.data.checkpoints[root] ?? null;
  }

  setCheckpoint(root: string, checkpoint: ReleaseCheckpoint | null): void {
    if (checkpoint) {
      this.data.checkpoints[root] = checkpoint;
    } else {
      delete this.data.checkpoints[root];
    }
    this.persist();
  }

  getCheckpoints(): Array<[string, ReleaseCheckpoint]> {
    return Object.entries(this.data.checkpoints);
  }

  getPendingStash(root: string): PendingStashState | null {
    return this.data.stashes[root] ?? null;
  }

  setPendingStash(root: string, stash: PendingStashState | null): void {
    if (stash) {
      this.data.stashes[root] = stash;
    } else {
      delete this.data.stashes[root];
    }
    this.persist();
  }

  getPendingStashes(): Array<[string, PendingStashState]> {
    return Object.entries(this.data.stashes);
  }
}
