import * as path from 'node:path';
import * as vscode from 'vscode';
import { GitApi, GitRepository, loadGitApi } from './gitApi';
import {
  currentBranchName,
  getUnmergedPaths,
  readRepoModel,
  refExists,
  RepoModel,
  suggestReleaseNameForRepo,
} from './git/model';
import {
  analyzeDivergedBranches,
  abortRelease,
  checkoutOriginBranch,
  createLocalBranches,
  deleteBranches,
  DivergedBranch,
  fetchRemote,
  forceUpdateBranches,
  mergeMainlineInto,
  OperationHooks,
  pullCurrentBranch,
  releaseBuild,
  ReleaseParams,
  RepoFacts,
  resumeRelease,
  updateFromOrigin,
} from './git/operations';
import { GitClient, lastLines } from './git/runner';
import { isDirty, restoreStash } from './git/stash';
import { buildUiStrings, t } from './i18n';
import { BranchManagerPanel, PanelHost } from './panel/BranchManagerPanel';
import { countStatuses } from './shared/report';
import type {
  OperationReport,
  ReleaseBaseOption,
  ReleaseCheckpoint,
  RepoSummary,
  RepoViewState,
  WebviewState,
  WebviewTab,
  WebviewToExt,
} from './shared/types';
import { WorkspaceStore } from './store';

interface RepoConfig {
  remote: string;
  mainline: string;
  stopOnFirstError: boolean;
  releasePattern: string;
  autoFetch: boolean;
  autoFetchInterval: number;
}

interface OpContext {
  repo: GitRepository;
  root: string;
  git: GitClient;
  model: RepoModel;
  facts: RepoFacts;
  config: RepoConfig;
}

interface OperationOutcome {
  report: OperationReport;
  checkpoint?: ReleaseCheckpoint | null;
  diverged?: DivergedBranch[];
}

interface RunOptions {
  cancellable?: boolean;
  notify?: boolean;
  storeReport?: boolean;
  marksFetch?: boolean;
  allowCheckpoint?: boolean;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class ExtensionController implements vscode.Disposable, PanelHost {
  private panel: BranchManagerPanel | undefined;
  private gitApi: GitApi | null = null;
  private readonly store: WorkspaceStore;
  private readonly output: vscode.OutputChannel;
  private readonly reports = new Map<string, OperationReport>();
  private readonly disposables: vscode.Disposable[] = [];
  private busyLabel: string | null = null;
  private fetching = false;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private autoFetchTimer: ReturnType<typeof setInterval> | undefined;
  private refreshGeneration = 0;
  private lastHasMarked: boolean | null = null;
  private disposed = false;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.store = new WorkspaceStore(context);
    this.output = vscode.window.createOutputChannel(t('Git Branch Manager'));
  }

  async initialize(): Promise<void> {
    this.gitApi = await loadGitApi();
    if (this.gitApi) {
      for (const repo of this.gitApi.repositories) {
        this.watchRepository(repo);
      }
      this.disposables.push(
        this.gitApi.onDidOpenRepository((repo) => {
          this.watchRepository(repo);
          this.scheduleRefresh();
        }),
      );
      this.disposables.push(
        this.gitApi.onDidCloseRepository(() => {
          this.scheduleRefresh();
        }),
      );
    }

    this.registerCommands();
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('gitBranchManager')) {
          this.restartAutoFetch();
          this.scheduleRefresh();
        }
      }),
    );

    this.updateHasMarked(this.store.hasAnySelection() ? 1 : 0);
    void this.restoreMarkers();
  }

  private registerCommands(): void {
    const register = (id: string, handler: (...args: unknown[]) => unknown): void => {
      this.disposables.push(vscode.commands.registerCommand(id, handler));
    };
    register('gitBranchManager.open', () => this.openPanel('branches'));
    register('gitBranchManager.refresh', () =>
      this.panel?.visible ? this.refresh() : this.openPanel('branches'),
    );
    register('gitBranchManager.fetch', () => this.fetchSelected(false));
    register('gitBranchManager.pullCurrent', () => this.runPullCurrent());
    register('gitBranchManager.updateMarked', () => this.runFromPalette('update'));
    register('gitBranchManager.mergeMainline', () => this.runFromPalette('merge'));
    register('gitBranchManager.buildRelease', () => this.runFromPalette('release'));
    register('gitBranchManager.deleteMarked', () => this.runFromPalette('delete'));
    register('gitBranchManager.showOutput', () => this.output.show());
  }

  private watchRepository(repo: GitRepository): void {
    this.disposables.push(repo.state.onDidChange(() => this.scheduleRefresh()));
  }

  private repositories(): GitRepository[] {
    return this.gitApi?.repositories ?? [];
  }

  private repoId(repo: GitRepository): string {
    return repo.rootUri.fsPath;
  }

  private isInside(file: string, root: string): boolean {
    if (!file || !root) {
      return false;
    }
    return file === root || file.startsWith(root + path.sep);
  }

  private selectedRepo(): GitRepository | null {
    const repos = this.repositories();
    const stored = this.store.getSelectedRepo();
    if (stored) {
      const matched = repos.find((repo) => this.repoId(repo) === stored);
      if (matched) {
        return matched;
      }
    }
    const active = vscode.window.activeTextEditor;
    if (active && active.document.uri.scheme === 'file') {
      const file = active.document.uri.fsPath;
      const matched = repos.find((repo) => this.isInside(file, this.repoId(repo)));
      if (matched) {
        return matched;
      }
    }
    return repos[0] ?? null;
  }

  private ensureSelectedRepo(): void {
    const repos = this.repositories();
    if (repos.length === 0) {
      return;
    }
    const stored = this.store.getSelectedRepo();
    if (stored && repos.some((repo) => this.repoId(repo) === stored)) {
      return;
    }
    const selected = this.selectedRepo();
    if (selected) {
      this.store.setSelectedRepo(this.repoId(selected));
    }
  }

  private config(repo: GitRepository): RepoConfig {
    const config = vscode.workspace.getConfiguration('gitBranchManager', repo.rootUri);
    return {
      remote: (config.get<string>('remote', 'origin') || 'origin').trim() || 'origin',
      mainline: (config.get<string>('mainline', '') || '').trim(),
      stopOnFirstError: config.get<boolean>('stopOnFirstError', false),
      releasePattern:
        config.get<string>('releaseBranchPattern', 'release-v*') || 'release-v*',
      autoFetch: config.get<boolean>('autoFetch', false),
      autoFetchInterval: Math.max(
        1,
        config.get<number>('autoFetchIntervalMinutes', 5) || 5,
      ),
    };
  }

  private gitClient(root: string): GitClient {
    return new GitClient(root, (line) => this.output.appendLine(line));
  }

  async getState(): Promise<WebviewState> {
    const strings = buildUiStrings();
    const repos = this.repositories();
    const summaries: RepoSummary[] = repos.map((repo) => {
      const root = this.repoId(repo);
      return { id: root, name: path.basename(root), root };
    });

    let globalError: string | null = null;
    if (!this.gitApi) {
      globalError = t(
        'The built-in Git extension is disabled. Enable it to use Branch Manager.',
      );
    } else if (repos.length === 0) {
      globalError = t('No git repositories in this workspace.');
    }

    const repo = this.selectedRepo();
    if (!repo) {
      return {
        repos: summaries,
        repoId: null,
        repo: null,
        strings,
        locale: vscode.env.language,
        globalError,
      };
    }

    const id = this.repoId(repo);
    if (this.store.getSelectedRepo() !== id) {
      this.store.setSelectedRepo(id);
    }
    try {
      const view = await this.buildRepoView(repo);
      return {
        repos: summaries,
        repoId: id,
        repo: view,
        strings,
        locale: vscode.env.language,
        globalError: null,
      };
    } catch (error) {
      this.output.appendLine(`Failed to read ${id}: ${errorMessage(error)}`);
      return {
        repos: summaries,
        repoId: id,
        repo: this.emptyRepoView(repo, errorMessage(error)),
        strings,
        locale: vscode.env.language,
        globalError: null,
      };
    }
  }

  private async buildRepoView(repo: GitRepository): Promise<RepoViewState> {
    const root = this.repoId(repo);
    const config = this.config(repo);
    const git = this.gitClient(root);
    const model = await readRepoModel(git, {
      remote: config.remote,
      mainline: config.mainline,
    });
    const suggestion = await suggestReleaseNameForRepo(git, model, config.releasePattern);
    const checkpoint = this.store.getCheckpoint(root);
    const unmerged = checkpoint ? await getUnmergedPaths(git) : [];
    // The selection is shared by both tabs: a branch marked on the Remote tab
    // stays marked after it is created locally.
    const knownNames = new Set([
      ...model.branches.map((branch) => branch.name),
      ...model.originOnly.map((branch) => branch.name),
    ]);
    const selected = this.store
      .getSelection(root)
      .filter((name) => knownNames.has(name));

    const selectedUnmergedCommits: Record<string, number> = {};
    if (model.mainlineRef) {
      const targets = model.branches.filter(
        (branch) =>
          selected.includes(branch.name) && branch.mergedIntoMainline !== true,
      );
      await Promise.all(
        targets.map(async (branch) => {
          const countText = await git.tryText([
            'rev-list',
            '--count',
            `${model.mainlineRef}..refs/heads/${branch.name}`,
          ]);
          selectedUnmergedCommits[branch.name] = Number(countText) || 0;
        }),
      );
    }

    const baseOptions: ReleaseBaseOption[] = [];
    const addBase = (label: string, value: string): void => {
      if (!baseOptions.some((option) => option.value === value)) {
        baseOptions.push({ label, value });
      }
    };
    if (model.mainlineRef && model.mainline) {
      if (model.mainlineRef.startsWith('refs/remotes/')) {
        addBase(
          `${config.remote}/${model.mainline} — ${t('remote mainline')}`,
          model.mainlineRef,
        );
      } else {
        addBase(`${model.mainline} — ${t('local')}`, model.mainlineRef);
      }
    }
    if (model.mainline) {
      const localRef = `refs/heads/${model.mainline}`;
      if (await refExists(git, localRef)) {
        addBase(`${model.mainline} — ${t('local')}`, localRef);
      }
    }
    if (model.currentBranch) {
      const currentRef = `refs/heads/${model.currentBranch}`;
      if (await refExists(git, currentRef)) {
        addBase(`${model.currentBranch} — ${t('current branch')}`, currentRef);
      }
    }

    return {
      id: root,
      name: path.basename(root),
      root,
      currentBranch: model.currentBranch,
      detached: model.detached,
      mainline: model.mainline,
      mainlineRef: model.mainlineRef,
      remote: model.remote,
      hasRemote: model.hasRemote,
      branches: model.branches,
      originOnly: model.originOnly,
      lastFetchAt: this.store.getLastFetch(root),
      selected,
      selectedUnmergedCommits,
      report: this.reports.get(root) ?? null,
      checkpoint,
      checkpointUnmerged: unmerged,
      pendingStash: this.store.getPendingStash(root),
      releaseNameSuggestion: suggestion,
      releaseBaseOptions: baseOptions,
      busy: this.busyLabel,
      error: null,
    };
  }

  private emptyRepoView(repo: GitRepository, error: string): RepoViewState {
    const root = this.repoId(repo);
    const config = this.config(repo);
    return {
      id: root,
      name: path.basename(root),
      root,
      currentBranch: null,
      detached: false,
      mainline: null,
      mainlineRef: null,
      remote: config.remote,
      hasRemote: false,
      branches: [],
      originOnly: [],
      lastFetchAt: this.store.getLastFetch(root),
      selected: this.store.getSelection(root),
      selectedUnmergedCommits: {},
      report: this.reports.get(root) ?? null,
      checkpoint: this.store.getCheckpoint(root),
      checkpointUnmerged: [],
      pendingStash: this.store.getPendingStash(root),
      releaseNameSuggestion: '',
      releaseBaseOptions: [],
      busy: this.busyLabel,
      error,
    };
  }

  async refresh(): Promise<void> {
    const panel = this.panel;
    if (!panel || !panel.visible || this.disposed) {
      return;
    }
    const generation = ++this.refreshGeneration;
    const state = await this.getState();
    if (
      generation !== this.refreshGeneration ||
      this.panel !== panel ||
      this.disposed
    ) {
      return;
    }
    panel.postState(state);
    this.updateHasMarked(this.localMarkedCount(state));
  }

  private localMarkedCount(state: WebviewState): number {
    const repo = state.repo;
    if (!repo) {
      return 0;
    }
    const localNames = new Set(repo.branches.map((branch) => branch.name));
    return repo.selected.filter((name) => localNames.has(name)).length;
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      void this.refresh();
    }, 300);
  }

  private updateHasMarked(count: number): void {
    const has = count > 0;
    if (this.lastHasMarked === has) {
      return;
    }
    this.lastHasMarked = has;
    void vscode.commands.executeCommand(
      'setContext',
      'gitBranchManager.hasMarked',
      has,
    );
  }

  async openPanel(tab?: WebviewTab): Promise<void> {
    const panel = BranchManagerPanel.createOrShow(this.context, this);
    this.panel = panel;
    this.ensureSelectedRepo();
    await this.refresh();
    if (tab) {
      panel.reveal(tab);
    }
    this.restartAutoFetch();
  }

  onPanelVisibilityChange(visible: boolean): void {
    this.restartAutoFetch();
    if (visible) {
      void this.refresh();
    }
  }

  onPanelDisposed(): void {
    this.panel = undefined;
    this.restartAutoFetch();
  }

  async handleMessage(message: unknown): Promise<void> {
    if (!this.isWebviewMessage(message)) {
      return;
    }
    switch (message.type) {
      case 'ready':
        this.panel?.flushPending();
        await this.refresh();
        break;
      case 'selectRepo': {
        const repo = this.repositories().find(
          (candidate) => this.repoId(candidate) === message.repoId,
        );
        if (repo) {
          this.store.setSelectedRepo(this.repoId(repo));
          await this.refresh();
          this.restartAutoFetch();
        }
        break;
      }
      case 'refresh':
        await this.refresh();
        break;
      case 'fetch':
        await this.fetchSelected(false);
        break;
      case 'pullCurrent':
        await this.runPullCurrent();
        break;
      case 'updateMarked':
        await this.runUpdate(this.stringArray(message.names));
        break;
      case 'forceUpdate':
        await this.runForce(this.stringArray(message.names), false);
        break;
      case 'mergeMainline':
        await this.runMerge(this.stringArray(message.names));
        break;
      case 'buildRelease':
        await this.runRelease({
          name: typeof message.name === 'string' ? message.name : '',
          base: typeof message.base === 'string' ? message.base : '',
          sources: this.stringArray(message.sources),
          push: Boolean(message.push),
        });
        break;
      case 'deleteBranches':
        await this.runDelete({
          names: this.stringArray(message.names),
          force: Boolean(message.force),
          deleteRemote: Boolean(message.deleteRemote),
        });
        break;
      case 'checkoutRemote':
        await this.runCheckoutRemote(
          typeof message.name === 'string' ? message.name : '',
        );
        break;
      case 'createLocalMarked':
        await this.runCreateLocalMarked(this.stringArray(message.names));
        break;
      case 'deleteRemoteOnly':
        await this.runDeleteRemoteOnly(
          typeof message.name === 'string' ? message.name : '',
        );
        break;
      case 'selection': {
        const repo = this.selectedRepo();
        if (repo) {
          const names = this.stringArray(message.names);
          this.store.setSelection(this.repoId(repo), names);
          // The refresh recomputes the local marked count for the palette
          // context; remote-only marks do not enable local actions.
          this.scheduleRefresh();
        }
        break;
      }
      case 'openOutput':
        this.output.show();
        break;
      case 'continueCheckpoint':
        await this.runContinue();
        break;
      case 'abortCheckpoint':
        await this.runAbort(Boolean(message.keepBranch));
        break;
      case 'restoreStash': {
        const repo = this.selectedRepo();
        if (repo) {
          await this.restoreStashFor(this.repoId(repo));
        }
        break;
      }
      case 'dismissStash': {
        const repo = this.selectedRepo();
        if (repo) {
          this.store.setPendingStash(this.repoId(repo), null);
          void vscode.window.showInformationMessage(
            t('Dismissed; the stash entry is kept'),
          );
          await this.refresh();
        }
        break;
      }
    }
  }

  private isWebviewMessage(value: unknown): value is WebviewToExt {
    return (
      typeof value === 'object' &&
      value !== null &&
      typeof (value as { type?: unknown }).type === 'string'
    );
  }

  private stringArray(value: unknown): string[] {
    if (!Array.isArray(value)) {
      return [];
    }
    const result: string[] = [];
    for (const item of value) {
      if (
        typeof item === 'string' &&
        item.length > 0 &&
        item.length < 1024 &&
        !item.startsWith('-') &&
        result.length < 500
      ) {
        result.push(item);
      }
    }
    return [...new Set(result)];
  }

  private async currentContext(): Promise<OpContext | null> {
    const repo = this.selectedRepo();
    if (!repo) {
      this.showError(t('No git repositories in this workspace.'));
      return null;
    }
    const root = this.repoId(repo);
    const config = this.config(repo);
    const git = this.gitClient(root);
    try {
      const model = await readRepoModel(git, {
        remote: config.remote,
        mainline: config.mainline,
      });
      const facts: RepoFacts = {
        remote: config.remote,
        hasRemote: model.hasRemote,
        currentBranch: model.currentBranch,
        detached: model.detached,
        mainline: model.mainline,
        mainlineRef: model.mainlineRef,
        stopOnFirstError: config.stopOnFirstError,
      };
      return { repo, root, git, model, facts, config };
    } catch (error) {
      this.showError(t('Operation failed: {0}', [errorMessage(error)]));
      return null;
    }
  }

  private isBusy(): boolean {
    if (!this.busyLabel) {
      return false;
    }
    this.panel?.postToast('error', t('Another operation is already running'));
    return true;
  }

  private claimBusy(label: string): boolean {
    if (this.busyLabel) {
      this.panel?.postToast('error', t('Another operation is already running'));
      return false;
    }
    this.busyLabel = label;
    return true;
  }

  private guardCheckpoint(root: string): boolean {
    const checkpoint = this.store.getCheckpoint(root);
    if (!checkpoint) {
      return false;
    }
    const showPanel = t('Show Branch Manager');
    void vscode.window
      .showWarningMessage(
        t('Release build is paused; resolve conflicts and use Continue or Abort first.'),
        showPanel,
      )
      .then((choice) => {
        if (choice === showPanel) {
          void this.openPanel('branches');
        }
      });
    return true;
  }

  private async runOperation(
    label: string,
    runner: (context: OpContext, hooks: OperationHooks) => Promise<OperationOutcome>,
    options: RunOptions = {},
  ): Promise<OperationOutcome | null> {
    if (!this.claimBusy(label)) {
      return null;
    }
    try {
      const context = await this.currentContext();
      if (!context) {
        return null;
      }
      if (!options.allowCheckpoint) {
        if (this.guardCheckpoint(context.root)) {
          return null;
        }
      }
      void this.refresh();
      const outcome = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: label,
          cancellable: options.cancellable !== false,
        },
        async (progress, token) => {
          const hooks: OperationHooks = {
            t: (message, args) => t(message, args),
            log: (line) => this.output.appendLine(line),
            progress: (message) => progress.report({ message }),
            isCancelled: () => token.isCancellationRequested,
            onStash: (info) => {
              this.store.setPendingStash(
                context.root,
                info
                  ? {
                      sha: info.sha,
                      message: info.message,
                      branch: info.branch,
                      createdAt: Date.now(),
                    }
                  : null,
              );
            },
          };
          return runner(context, hooks);
        },
      );

      if (outcome.checkpoint !== undefined) {
        this.store.setCheckpoint(context.root, outcome.checkpoint);
      }

      outcome.report.title = label;
      if (options.storeReport !== false) {
        outcome.report.summary = this.summarize(outcome.report);
        this.reports.set(context.root, outcome.report);
      }
      if (options.marksFetch) {
        this.markFetchIfSuccessful(context, outcome.report);
      }

      if (outcome.checkpoint) {
        void this.openPanel('branches');
        void this.openConflictFiles(
          context.root,
          outcome.checkpoint.unmergedPaths,
        );
      }

      if (options.notify !== false) {
        this.notifyReport(outcome.report);
      }
      if (outcome.diverged && outcome.diverged.length > 0) {
        void this.offerForceUpdate(context, outcome.diverged);
      }
      return outcome;
    } catch (error) {
      const message = errorMessage(error);
      this.output.appendLine(message);
      this.showError(t('Operation failed: {0}', [message]));
      return null;
    } finally {
      this.busyLabel = null;
      try {
        await this.refresh();
      } finally {
        this.restartAutoFetch();
      }
    }
  }

  private markFetchIfSuccessful(context: OpContext, report: OperationReport): void {
    if (!context.facts.hasRemote) {
      return;
    }
    const fetchFailed = report.items.some(
      (item) => item.step === t('Fetch') && item.status !== 'ok',
    );
    if (!fetchFailed) {
      this.store.setLastFetch(context.root, Date.now());
    }
  }

  private summarize(report: OperationReport): string {
    const counts = countStatuses(report.items);
    const parts: string[] = [];
    const succeeded = counts.ok + counts.upToDate;
    if (succeeded > 0) {
      parts.push(t('{0} succeeded', [succeeded]));
    }
    if (counts.skipped > 0) {
      parts.push(t('{0} skipped', [counts.skipped]));
    }
    if (counts.diverged > 0) {
      parts.push(t('{0} diverged', [counts.diverged]));
    }
    if (counts.conflict > 0) {
      parts.push(t('{0} with conflicts', [counts.conflict]));
    }
    if (counts.failed > 0) {
      parts.push(t('{0} failed', [counts.failed]));
    }
    if (report.cancelled) {
      parts.push(t('cancelled'));
    }
    if (report.paused) {
      parts.push(
        report.pausedReason === 'error'
          ? t('paused on error')
          : t('paused on conflict'),
      );
    }
    if (parts.length === 0) {
      parts.push(t('No changes'));
    }
    return parts.join(', ');
  }

  private notifyReport(report: OperationReport): void {
    const summary = report.summary ?? '';
    const text = summary ? `${report.title}: ${summary}` : report.title;
    const hasProblems =
      report.paused ||
      report.cancelled ||
      report.items.some(
        (item) =>
          item.status === 'failed' ||
          item.status === 'conflict' ||
          item.status === 'diverged',
      );
    const showReport = t('Show report');
    const promise = hasProblems
      ? vscode.window.showWarningMessage(text, showReport)
      : vscode.window.showInformationMessage(text, showReport);
    void promise.then((choice) => {
      if (choice === showReport) {
        void this.openPanel(report.paused ? 'branches' : 'report');
      }
    });
  }

  private divergedDetail(diverged: DivergedBranch[]): string {
    const lines: string[] = [];
    for (const entry of diverged) {
      lines.push(`${entry.branch}: ${t('{0} local commit(s)', [entry.localOnly])}`);
      for (const subject of entry.subjects.slice(0, 10)) {
        lines.push(`  • ${subject}`);
      }
    }
    lines.push('', t('Local commits will be discarded.'));
    return lines.join('\n');
  }

  private async offerForceUpdate(
    context: OpContext,
    diverged: DivergedBranch[],
  ): Promise<void> {
    const detail = this.divergedDetail(diverged);
    const button = t('Force update');
    const choice = await vscode.window.showWarningMessage(
      t('{0} branch(es) diverged from {1}', [
        diverged.length,
        context.facts.remote,
      ]),
      { modal: true, detail },
      button,
    );
    if (choice === button) {
      await this.runForce(
        diverged.map((entry) => entry.branch),
        true,
      );
    }
  }

  private async runPullCurrent(): Promise<void> {
    await this.runOperation(
      t('Pull current branch'),
      async (context, hooks) => ({
        report: await pullCurrentBranch(context.git, context.facts, hooks),
      }),
      { marksFetch: true },
    );
  }

  private async runUpdate(names: string[]): Promise<void> {
    if (names.length === 0) {
      this.panel?.postToast('error', t('Mark at least one local branch first.'));
      return;
    }
    await this.runOperation(
      t('Update from remote'),
      async (context, hooks) => {
        const outcome = await updateFromOrigin(
          context.git,
          names,
          context.facts,
          hooks,
        );
        return { report: outcome.report, diverged: outcome.diverged };
      },
      { marksFetch: true },
    );
  }

  private async runForce(names: string[], confirmed: boolean): Promise<void> {
    if (names.length === 0) {
      this.panel?.postToast('error', t('Mark at least one local branch first.'));
      return;
    }
    if (this.isBusy()) {
      return;
    }
    const context = await this.currentContext();
    if (!context) {
      return;
    }
    if (this.guardCheckpoint(context.root)) {
      return;
    }
    const analysis = await analyzeDivergedBranches(context.git, names, context.facts);
    if (analysis.length === 0) {
      void vscode.window.showInformationMessage(t('All selected branches are up to date'));
      return;
    }
    if (!confirmed) {
      const detail = this.divergedDetail(analysis);
      const button = t('Force update');
      const choice = await vscode.window.showWarningMessage(
        t('Force update {0} branch(es)?', [analysis.length]),
        { modal: true, detail },
        button,
      );
      if (choice !== button) {
        return;
      }
    }
    await this.runOperation(
      t('Force update'),
      async (ctx, hooks) => ({
        report: await forceUpdateBranches(
          ctx.git,
          analysis.map((entry) => entry.branch),
          ctx.facts,
          hooks,
        ),
      }),
      { marksFetch: true },
    );
  }

  private async runMerge(names: string[]): Promise<void> {
    if (names.length === 0) {
      this.panel?.postToast('error', t('Mark at least one local branch first.'));
      return;
    }
    const context = await this.currentContext();
    if (!context) {
      return;
    }
    if (this.guardCheckpoint(context.root)) {
      return;
    }
    if (context.facts.detached) {
      this.showError(t('Detached HEAD'));
      return;
    }
    if (!context.facts.mainline || !context.facts.mainlineRef) {
      this.showError(t('Mainline is unknown; configure gitBranchManager.mainline'));
      return;
    }
    const dirty = await isDirty(context.git);
    const missing = context.facts.hasRemote
      ? names.filter(
          (name) =>
            !context.model.branches.find((branch) => branch.name === name)?.hasOrigin,
        )
      : [];
    const description: string[] = [
      t('Mainline: {0}', [context.facts.mainline]),
      '',
      ...names.map((name) => `• ${name}`),
    ];
    if (dirty) {
      description.push('', t('Uncommitted changes will be temporarily stashed.'));
    }
    if (missing.length > 0) {
      description.push(
        '',
        t('Merge & push will create these branches on {0}: {1}', [
          context.facts.remote,
          missing.join(', '),
        ]),
      );
    }
    // Pass the cancel item explicitly so the declared order is
    // Merge & push, Merge, Cancel instead of VS Code appending its own Cancel.
    const mergePushButton: vscode.MessageItem = { title: t('Merge & push') };
    const mergeButton: vscode.MessageItem = { title: t('Merge') };
    const cancelButton: vscode.MessageItem = {
      title: t('Cancel'),
      isCloseAffordance: true,
    };
    const buttons = context.facts.hasRemote
      ? [mergePushButton, mergeButton, cancelButton]
      : [mergeButton, cancelButton];
    const choice = await vscode.window.showWarningMessage(
      t('Merge mainline into {0} branch(es)?', [names.length]),
      { modal: true, detail: description.join('\n') },
      ...buttons,
    );
    if (!choice || choice.isCloseAffordance) {
      return;
    }
    const push = choice === mergePushButton;
    await this.runOperation(
      push
        ? t('Merge mainline into branches')
        : t('Merge mainline into branches (local)'),
      async (ctx, hooks) => ({
        report: await mergeMainlineInto(ctx.git, names, ctx.facts, hooks, { push }),
      }),
      { marksFetch: true },
    );
  }

  private async runRelease(params: ReleaseParams): Promise<void> {
    if (params.sources.length === 0) {
      this.panel?.postToast('error', t('Mark branches to include in the release.'));
      return;
    }
    await this.runOperation(
      t('Release build'),
      async (context, hooks) => {
        const result = await releaseBuild(context.git, params, context.facts, hooks);
        return { report: result.report, checkpoint: result.checkpoint };
      },
      { marksFetch: true },
    );
  }

  private async runContinue(): Promise<void> {
    if (this.isBusy()) {
      return;
    }
    const context = await this.currentContext();
    if (!context) {
      return;
    }
    const checkpoint = this.store.getCheckpoint(context.root);
    if (!checkpoint) {
      void vscode.window.showInformationMessage(t('Nothing to continue'));
      return;
    }
    await this.runOperation(
      t('Continue release build'),
      async (ctx, hooks) => {
        const result = await resumeRelease(ctx.git, checkpoint, ctx.facts, hooks);
        return { report: result.report, checkpoint: result.checkpoint };
      },
      { marksFetch: false, allowCheckpoint: true },
    );
  }

  private async runAbort(keepBranch: boolean): Promise<void> {
    if (this.isBusy()) {
      return;
    }
    const context = await this.currentContext();
    if (!context) {
      return;
    }
    const checkpoint = this.store.getCheckpoint(context.root);
    if (!checkpoint) {
      void vscode.window.showInformationMessage(t('Nothing to abort'));
      return;
    }
    await this.runOperation(
      t('Abort release build'),
      async (ctx, hooks) => {
        const report = await abortRelease(ctx.git, checkpoint, keepBranch, hooks);
        const abortSteps = new Set([
          t('Abort'),
          t('Restore branch'),
          t('Release branch'),
        ]);
        const coreFailure = report.items.some(
          (item) => item.status === 'failed' && abortSteps.has(item.step),
        );
        const retain =
          coreFailure &&
          (await refExists(ctx.git, `refs/heads/${checkpoint.name}`));
        if (retain) {
          report.paused = true;
          report.pausedReason = 'error';
          report.items.push({
            branch: checkpoint.name,
            step: t('Release branch'),
            status: 'skipped',
            message: t('Kept release branch {0}', [checkpoint.name]),
          });
        }
        return {
          report,
          checkpoint: retain ? { ...checkpoint, pausedReason: 'error' } : null,
        };
      },
      { marksFetch: false, allowCheckpoint: true },
    );
  }

  private async runDelete(params: {
    names: string[];
    force: boolean;
    deleteRemote: boolean;
  }): Promise<void> {
    if (params.names.length === 0) {
      this.panel?.postToast('error', t('Nothing to delete.'));
      return;
    }
    await this.runOperation(t('Delete branches'), async (context, hooks) => ({
      report: await deleteBranches(
        context.git,
        params.names,
        { force: params.force, deleteRemote: params.deleteRemote },
        context.facts,
        hooks,
      ),
    }));
  }

  private async runCreateLocalMarked(names: string[]): Promise<void> {
    if (names.length === 0) {
      this.panel?.postToast('error', t('Mark at least one remote branch first.'));
      return;
    }
    const outcome = await this.runOperation(
      t('Create local branches'),
      async (context, hooks) => ({
        report: await createLocalBranches(context.git, names, context.facts, hooks),
      }),
      { marksFetch: true },
    );
    if (!outcome) {
      return;
    }
    const created = outcome.report.items.filter(
      (item) => item.step === t('Create locally') && item.status === 'ok',
    ).length;
    if (created > 0) {
      this.panel?.postToast(
        'info',
        t('{0} branch(es) created locally', [created]),
      );
    }
  }

  private async runCheckoutRemote(name: string): Promise<void> {
    if (!name) {
      return;
    }
    if (!this.claimBusy(t('Check out'))) {
      return;
    }
    try {
      const context = await this.currentContext();
      if (!context) {
        return;
      }
      if (this.guardCheckpoint(context.root)) {
        return;
      }
      const result = await checkoutOriginBranch(
        context.git,
        name,
        context.facts,
        { t: (message, args) => t(message, args) },
      );
      if (!result.ok) {
        this.showError(
          t('Could not check out {0}: {1}', [name, result.error ?? '']),
        );
        return;
      }
      void vscode.window.showInformationMessage(
        result.created
          ? t('Created {0} and switched to it', [name])
          : t('Switched to {0}', [name]),
      );
    } finally {
      this.busyLabel = null;
      await this.refresh();
      this.restartAutoFetch();
    }
  }

  private async runDeleteRemoteOnly(name: string): Promise<void> {
    if (!name) {
      return;
    }
    if (!this.claimBusy(t('Delete on remote'))) {
      return;
    }
    try {
      const context = await this.currentContext();
      if (!context) {
        return;
      }
      if (name === context.model.mainline) {
        this.showError(t('Branch {0} is the mainline', [name]));
        return;
      }
      if (!context.model.originOnly.some((branch) => branch.name === name)) {
        this.showError(t('Branch {0} does not exist', [name]));
        return;
      }
      const button = t('Delete');
      const choice = await vscode.window.showWarningMessage(
        t('Delete {0} on {1}?', [name, context.facts.remote]),
        { modal: true },
        button,
      );
      if (choice !== button) {
        return;
      }
      const result = await context.git.runSafe(
        ['push', context.facts.remote, '--delete', name],
        { timeout: 300000 },
      );
      if (result.exitCode === 0) {
        void vscode.window.showInformationMessage(
          t('Deleted {0} on {1}', [name, context.facts.remote]),
        );
      } else {
        this.showError(
          lastLines(result.stderr || result.stdout) ||
            t('Operation failed: {0}', ['']),
        );
      }
    } finally {
      this.busyLabel = null;
      await this.refresh();
      this.restartAutoFetch();
    }
  }

  private async runFromPalette(
    action: 'update' | 'merge' | 'release' | 'delete',
  ): Promise<void> {
    await this.openPanel('branches');
    const repo = this.selectedRepo();
    if (!repo) {
      return;
    }
    const config = this.config(repo);
    const model = await readRepoModel(this.gitClient(this.repoId(repo)), {
      remote: config.remote,
      mainline: config.mainline,
    });
    const localNames = new Set(model.branches.map((branch) => branch.name));
    // The shared selection may also contain remote-only marks; palette actions
    // work on local branches only.
    const names = this.store
      .getSelection(this.repoId(repo))
      .filter((name) => localNames.has(name));
    if (names.length === 0) {
      void vscode.window.showInformationMessage(
        t('Mark at least one local branch first.'),
      );
      return;
    }
    switch (action) {
      case 'update':
        await this.runUpdate(names);
        break;
      case 'merge':
        await this.runMerge(names);
        break;
      case 'release':
        this.panel?.postDialog('release');
        break;
      case 'delete':
        this.panel?.postDialog('delete');
        break;
    }
  }

  private async fetchSelected(silent: boolean): Promise<void> {
    if (this.fetching) {
      return;
    }
    if (this.busyLabel) {
      if (!silent) {
        this.panel?.postToast('error', t('Another operation is already running'));
      }
      return;
    }
    const repo = this.selectedRepo();
    if (!repo) {
      return;
    }
    const root = this.repoId(repo);
    const config = this.config(repo);
    const git = this.gitClient(root);
    this.fetching = true;
    this.busyLabel = t('Fetch');
    void this.refresh();
    try {
      const runFetch = (progress?: vscode.Progress<{ message?: string }>) => {
        const hooks: OperationHooks = {
          t: (message, args) => t(message, args),
          log: (line) => this.output.appendLine(line),
          progress: progress ? (message) => progress.report({ message }) : undefined,
        };
        return fetchRemote(git, config.remote, hooks);
      };

      const outcome = silent
        ? await runFetch()
        : await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: t('Fetch'),
              cancellable: false,
            },
            (_progress) => runFetch(_progress),
          );

      if (outcome.ok) {
        this.store.setLastFetch(root, Date.now());
        if (!silent) {
          void vscode.window.showInformationMessage(
            t('Fetched {0}', [config.remote]),
          );
        }
      } else {
        this.output.appendLine(outcome.error ?? '');
        if (!silent) {
          const showOutput = t('Show output');
          void vscode.window
            .showWarningMessage(
              t('Fetch failed: {0}', [outcome.error ?? '']),
              showOutput,
            )
            .then((choice) => {
              if (choice === showOutput) {
                this.output.show();
              }
            });
        }
      }
    } finally {
      this.fetching = false;
      this.busyLabel = null;
      try {
        await this.refresh();
      } finally {
        this.restartAutoFetch();
      }
    }
  }

  private restartAutoFetch(): void {
    if (this.autoFetchTimer) {
      clearInterval(this.autoFetchTimer);
      this.autoFetchTimer = undefined;
    }
    if (this.disposed || !this.panel?.visible) {
      return;
    }
    const repo = this.selectedRepo();
    if (!repo) {
      return;
    }
    const config = this.config(repo);
    if (!config.autoFetch) {
      return;
    }
    this.autoFetchTimer = setInterval(() => {
      if (!this.busyLabel && !this.fetching && !this.disposed) {
        void this.fetchSelected(true);
      }
    }, config.autoFetchInterval * 60_000);
  }

  private async restoreMarkers(): Promise<void> {
    const repos = this.repositories();
    const checkpoints = this.store.getCheckpoints();
    const checkpointRoots = new Set(checkpoints.map(([root]) => root));

    for (const [root, checkpoint] of checkpoints) {
      if (!repos.some((repo) => this.repoId(repo) === root)) {
        continue;
      }
      const showPanel = t('Show Branch Manager');
      void vscode.window
        .showWarningMessage(
          t('Release build of {0} is paused on a merge conflict.', [checkpoint.name]),
          showPanel,
        )
        .then((choice) => {
          if (choice === showPanel) {
            void this.openPanel('branches');
          }
        });
    }

    for (const [root] of this.store.getPendingStashes()) {
      if (checkpointRoots.has(root)) {
        continue;
      }
      if (!repos.some((repo) => this.repoId(repo) === root)) {
        continue;
      }
      const restoreLabel = t('Restore stash');
      const laterLabel = t('Later');
      const choice = await vscode.window.showInformationMessage(
        t('Changes from an interrupted operation are stashed. Restore them now?'),
        restoreLabel,
        laterLabel,
      );
      if (choice === restoreLabel) {
        await this.restoreStashFor(root);
      }
    }
  }

  private async restoreStashFor(root: string): Promise<void> {
    const pending = this.store.getPendingStash(root);
    if (!pending) {
      this.panel?.postToast('info', t('No stashed changes'));
      return;
    }
    if (!this.claimBusy(t('Restore stash'))) {
      return;
    }
    try {
      const git = this.gitClient(root);
      const current = await currentBranchName(git);
      if (pending.branch && current !== pending.branch) {
        void vscode.window.showWarningMessage(
          t('Stash kept: switch back to {0} to restore it', [pending.branch]),
        );
        return;
      }
      const result = await restoreStash(git, pending.sha);
      if (result.ok) {
        this.store.setPendingStash(root, null);
        void vscode.window.showInformationMessage(t('Stash restored'));
      } else if (result.missing) {
        this.store.setPendingStash(root, null);
        void vscode.window.showWarningMessage(
          t('Stash entry not found; the marker was cleared'),
        );
      } else {
        const message = t('Stash could not be restored: {0}', [result.error ?? '']);
        if (result.conflicts.length > 0) {
          void vscode.window.showWarningMessage(message, {
            modal: false,
            detail: result.conflicts.join('\n'),
          });
          void this.openConflictFiles(root, result.conflicts);
        } else {
          this.showError(message);
        }
      }
    } finally {
      this.busyLabel = null;
      await this.refresh();
      this.restartAutoFetch();
    }
  }

  private async openConflictFiles(root: string, paths: string[]): Promise<void> {
    for (const [index, relative] of paths.slice(0, 3).entries()) {
      try {
        await vscode.window.showTextDocument(
          vscode.Uri.file(path.join(root, relative)),
          { preview: true, preserveFocus: index > 0 },
        );
      } catch {
        // The file may have been resolved or removed in the meantime.
      }
    }
    if (paths.length > 0) {
      void vscode.commands.executeCommand('workbench.view.scm');
    }
  }

  private showError(message: string): void {
    this.output.appendLine(message);
    const showOutput = t('Show output');
    void vscode.window.showErrorMessage(message, showOutput).then((choice) => {
      if (choice === showOutput) {
        this.output.show();
      }
    });
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    if (this.autoFetchTimer) {
      clearInterval(this.autoFetchTimer);
      this.autoFetchTimer = undefined;
    }
    this.panel?.dispose();
    this.panel = undefined;
    for (const disposable of this.disposables.splice(0)) {
      disposable.dispose();
    }
    this.output.dispose();
  }
}
