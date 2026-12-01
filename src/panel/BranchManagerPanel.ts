import * as vscode from 'vscode';
import { t } from '../i18n';
import type { ExtToWebview, WebviewState, WebviewTab } from '../shared/types';
import { renderHtml } from './html';

export interface PanelHost {
  getState(): Promise<WebviewState>;
  handleMessage(message: unknown): void | Promise<void>;
  onPanelVisibilityChange(visible: boolean): void;
  onPanelDisposed(): void;
}

export class BranchManagerPanel implements vscode.Disposable {
  private static instance: BranchManagerPanel | undefined;

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private disposed = false;
  private ready = false;
  private pendingTab: WebviewTab | undefined;
  private pendingDialog: 'release' | 'delete' | undefined;
  private pendingMergeDialog:
    | Extract<ExtToWebview, { type: 'openMergeDialog' }>
    | undefined;

  static createOrShow(
    context: vscode.ExtensionContext,
    host: PanelHost,
  ): BranchManagerPanel {
    if (BranchManagerPanel.instance) {
      BranchManagerPanel.instance.panel.reveal(undefined, true);
      return BranchManagerPanel.instance;
    }
    const panel = vscode.window.createWebviewPanel(
      'gitBranchManager.panel',
      t('Branch Manager'),
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
      },
    );
    const instance = new BranchManagerPanel(panel, context.extensionUri, host);
    BranchManagerPanel.instance = instance;
    return instance;
  }

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    private readonly host: PanelHost,
  ) {
    this.panel = panel;
    this.panel.webview.html = renderHtml(this.panel.webview, extensionUri);

    this.disposables.push(
      this.panel.webview.onDidReceiveMessage((message: unknown) => {
        void Promise.resolve(this.host.handleMessage(message)).catch(() => undefined);
      }),
    );
    this.disposables.push(
      this.panel.onDidChangeViewState(() => {
        this.host.onPanelVisibilityChange(this.panel.visible);
      }),
    );
    this.disposables.push(
      this.panel.onDidDispose(() => {
        this.disposed = true;
        BranchManagerPanel.instance = undefined;
        this.host.onPanelDisposed();
        this.disposeListeners();
      }),
    );
  }

  get visible(): boolean {
    return this.panel.visible;
  }

  reveal(tab?: WebviewTab): void {
    this.panel.reveal(undefined, true);
    if (!tab) {
      return;
    }
    if (this.ready) {
      this.post({ type: 'focusTab', tab });
    } else {
      this.pendingTab = tab;
    }
  }

  postState(state: WebviewState): void {
    this.post({ type: 'state', state });
  }

  postToast(level: 'info' | 'error', message: string): void {
    this.post({ type: 'toast', level, message });
  }

  postDialog(dialog: 'release' | 'delete'): void {
    if (this.ready) {
      this.post({ type: 'openDialog', dialog });
    } else {
      this.pendingDialog = dialog;
    }
  }

  postMergeDialog(
    request: Omit<Extract<ExtToWebview, { type: 'openMergeDialog' }>, 'type'>,
  ): void {
    const message = { type: 'openMergeDialog' as const, ...request };
    if (this.ready) {
      this.post(message);
    } else {
      this.pendingMergeDialog = message;
    }
  }

  /**
   * The webview drops messages posted before its script has run. The host calls
   * this on the 'ready' handshake so tab/dialog intents are not lost.
   */
  flushPending(): void {
    this.ready = true;
    const tab = this.pendingTab;
    this.pendingTab = undefined;
    if (tab) {
      this.post({ type: 'focusTab', tab });
    }
    const dialog = this.pendingDialog;
    this.pendingDialog = undefined;
    if (dialog) {
      this.post({ type: 'openDialog', dialog });
    }
    const mergeDialog = this.pendingMergeDialog;
    this.pendingMergeDialog = undefined;
    if (mergeDialog) {
      this.post(mergeDialog);
    }
  }

  private post(message: ExtToWebview): void {
    if (this.disposed) {
      return;
    }
    void this.panel.webview.postMessage(message);
  }

  private disposeListeners(): void {
    for (const disposable of this.disposables.splice(0)) {
      disposable.dispose();
    }
  }

  dispose(): void {
    if (!this.disposed) {
      this.panel.dispose();
    }
    this.disposeListeners();
  }
}
