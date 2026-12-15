export type ItemStatus =
  | 'ok'
  | 'up-to-date'
  | 'skipped'
  | 'failed'
  | 'conflict'
  | 'diverged'
  | 'cancelled';

export type ReportKind =
  | 'pull'
  | 'update'
  | 'force-update'
  | 'merge-mainline'
  | 'release'
  | 'delete'
  | 'create-local'
  | 'checkout'
  | 'fetch'
  | 'misc';

export interface ReportItem {
  branch: string;
  step: string;
  status: ItemStatus;
  message?: string;
  details?: string[];
}

export interface OperationReport {
  kind: ReportKind;
  title: string;
  startedAt: number;
  finishedAt?: number;
  items: ReportItem[];
  summary?: string;
  cancelled?: boolean;
  paused?: boolean;
  pausedReason?: 'conflict' | 'error';
}

export interface BranchInfo {
  name: string;
  isCurrent: boolean;
  isMainline: boolean;
  hasOrigin: boolean;
  ahead: number;
  behind: number;
  lastCommitDate: number | null;
  lastCommitAuthor: string;
  mergedIntoMainline: boolean | null;
  inOtherWorktree: boolean;
  worktreePath: string | null;
  upstream: string | null;
}

export interface OriginOnlyBranchInfo {
  name: string;
  isMainline: boolean;
  lastCommitDate: number | null;
  lastCommitAuthor: string;
}

export interface RepoSummary {
  id: string;
  name: string;
  root: string;
}

export interface PendingStashState {
  sha: string;
  message: string;
  branch: string | null;
  createdAt: number;
}

export interface ReleaseCheckpoint {
  kind: 'release';
  name: string;
  base: string;
  sources: string[];
  index: number;
  originalBranch: string | null;
  push: boolean;
  stashSha: string | null;
  stashMessage: string | null;
  startedAt: number;
  conflictBranch: string;
  unmergedPaths: string[];
  pausedReason?: 'conflict' | 'error';
}

export interface ReleaseBaseOption {
  label: string;
  value: string;
}

export interface RepoViewState {
  id: string;
  name: string;
  root: string;
  currentBranch: string | null;
  detached: boolean;
  mainline: string | null;
  mainlineRef: string | null;
  remote: string;
  hasRemote: boolean;
  branches: BranchInfo[];
  originOnly: OriginOnlyBranchInfo[];
  lastFetchAt: number | null;
  selected: string[];
  selectedUnmergedCommits: Record<string, number>;
  report: OperationReport | null;
  checkpoint: ReleaseCheckpoint | null;
  checkpointUnmerged: string[];
  pendingStash: PendingStashState | null;
  releaseNameSuggestion: string;
  releaseBaseOptions: ReleaseBaseOption[];
  busy: string | null;
  error: string | null;
}

export interface WebviewState {
  repos: RepoSummary[];
  repoId: string | null;
  repo: RepoViewState | null;
  strings: UiStrings;
  locale: string;
  globalError: string | null;
}

export type WebviewTab = 'branches' | 'remote' | 'report';

export type ExtToWebview =
  | { type: 'state'; state: WebviewState }
  | { type: 'focusTab'; tab: WebviewTab }
  | { type: 'openDialog'; dialog: 'release' | 'delete' }
  | {
      type: 'openMergeDialog';
      names: string[];
      title: string;
      detail: string[];
      hasRemote: boolean;
    }
  | { type: 'toast'; level: 'info' | 'error'; message: string };

export type WebviewToExt =
  | { type: 'ready' }
  | { type: 'selectRepo'; repoId: string }
  | { type: 'refresh' }
  | { type: 'fetch' }
  | { type: 'pullCurrent' }
  | { type: 'updateMarked'; names: string[] }
  | { type: 'forceUpdate'; names: string[] }
  | { type: 'mergeMainline'; names: string[] }
  | { type: 'mergeMainlineConfirm'; names: string[]; push: boolean }
  | {
      type: 'buildRelease';
      name: string;
      base: string;
      sources: string[];
      push: boolean;
    }
  | { type: 'deleteBranches'; names: string[]; force: boolean; deleteRemote: boolean }
  | { type: 'checkout'; name: string }
  | { type: 'createLocalMarked'; names: string[] }
  | { type: 'deleteRemoteOnly'; name: string }
  | { type: 'selection'; names: string[] }
  | { type: 'openOutput' }
  | { type: 'continueCheckpoint' }
  | { type: 'abortCheckpoint'; keepBranch: boolean }
  | { type: 'restoreStash' }
  | { type: 'dismissStash' };

export type Translator = (message: string, args?: ReadonlyArray<string | number>) => string;

export interface UiStrings {
  appTitle: string;
  branchesTab: string;
  remoteTab: string;
  reportTab: string;
  repositoryLabel: string;
  currentLabel: string;
  mainlineLabel: string;
  remoteLabel: string;
  noRemote: string;
  detachedHead: string;
  fetchButton: string;
  fetchingButton: string;
  refreshButton: string;
  lastFetchNever: string;
  lastFetchTemplate: string;
  loading: string;
  searchPlaceholder: string;
  filterWithOrigin: string;
  filterBehind: string;
  filterMerged: string;
  remoteHint: string;
  remoteEmptyTemplate: string;
  remoteEmptyNoRemote: string;
  createLocalMarked: string;
  checkoutButton: string;
  checkoutSelectionWarning: string;
  markedCountTemplate: string;
  selectAll: string;
  clearSelection: string;
  updateFromOrigin: string;
  pullCurrent: string;
  mergeMainline: string;
  mergeButton: string;
  mergeAndPushButton: string;
  buildRelease: string;
  deleteBranches: string;
  colBranch: string;
  colOrigin: string;
  colAhead: string;
  colBehind: string;
  colLastCommit: string;
  colMerged: string;
  colActions: string;
  currentBadge: string;
  worktreeBadge: string;
  noUpstreamBadge: string;
  mainlineBadge: string;
  mergedYes: string;
  mergedNo: string;
  mergedUnknown: string;
  unknownValue: string;
  localSectionTitle: string;
  deleteRemoteButton: string;
  emptyBranches: string;
  emptyFilter: string;
  reportEmptyTitle: string;
  reportEmptyBody: string;
  reportOpenOutput: string;
  reportStartedTemplate: string;
  reportCancelled: string;
  reportPaused: string;
  reportPausedError: string;
  reportColBranch: string;
  reportColStep: string;
  reportColStatus: string;
  reportColMessage: string;
  statusOk: string;
  statusUpToDate: string;
  statusSkipped: string;
  statusFailed: string;
  statusConflict: string;
  statusDiverged: string;
  statusCancelled: string;
  errorTitle: string;
  stashTitle: string;
  stashBodyTemplate: string;
  restoreStashButton: string;
  dismissButton: string;
  checkpointTitle: string;
  checkpointBodyTemplate: string;
  checkpointErrorBody: string;
  continueButton: string;
  abortButton: string;
  keepBranchCheckbox: string;
  busyTemplate: string;
  releaseDialogTitle: string;
  releaseNameLabel: string;
  releaseNameHint: string;
  releaseBaseLabel: string;
  releaseOrderLabel: string;
  moveUp: string;
  moveDown: string;
  pushAfterBuild: string;
  createButton: string;
  cancelButton: string;
  noBranchesMarked: string;
  releaseSourcesEmpty: string;
  releaseNameRequired: string;
  releaseRemoteMarksHintTemplate: string;
  deleteDialogTitle: string;
  deleteDialogBody: string;
  deleteAlsoRemoteTemplate: string;
  deleteSafeButton: string;
  deleteForceButton: string;
  commitsNotInMainlineTemplate: string;
  alreadyIncludedBadge: string;
  protectedBadge: string;
  unmergedBadge: string;
  safeBadge: string;
  deleteNothingSelected: string;
  closeButton: string;
  noRepositories: string;
  gitExtensionMissing: string;
  upToDateLabel: string;
  notApplicable: string;
}
