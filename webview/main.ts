import './style.css';
import type {
  BranchInfo,
  ExtToWebview,
  ItemStatus,
  OperationReport,
  OriginOnlyBranchInfo,
  RepoViewState,
  UiStrings,
  WebviewState,
  WebviewTab,
  WebviewToExt,
} from '../src/shared/types';
import {
  filterAndSortLocal,
  filterOriginOnly,
  sortOriginOnly,
  type BranchFilter,
  type BranchSort,
  type BranchSortKey,
} from '../src/shared/viewModel';

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewToExt): void;
};

const vscode = acquireVsCodeApi();

let state: WebviewState | null = null;
let tab: WebviewTab = 'branches';
let selected = new Set<string>();
let filter: BranchFilter = {
  query: '',
  withOrigin: false,
  behindOnly: false,
  mergedOnly: false,
};
let remoteQuery = '';
let sort: BranchSort = { key: 'name', direction: 'asc' };
let remoteSort: BranchSort = { key: 'name', direction: 'asc' };
let keepOnAbort = false;
let pendingSelection = false;
let lastRepoId: string | null = null;
let pendingDialog: 'release' | 'delete' | null = null;
let pendingMergeDialog:
  | Extract<ExtToWebview, { type: 'openMergeDialog' }>
  | null = null;
let visibleLocalNames: string[] = [];
let visibleRemoteNames: string[] = [];
let toastTimer: number | undefined;

interface ElProps {
  className?: string;
  text?: string;
  title?: string;
  id?: string;
  type?: string;
  value?: string;
  placeholder?: string;
  checked?: boolean;
  disabled?: boolean;
  attrs?: Record<string, string>;
  onClick?: (event: MouseEvent) => void;
  onChange?: (event: Event) => void;
  onInput?: (event: Event) => void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElProps = {},
  children: Array<Node | string> = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.className) {
    node.className = props.className;
  }
  if (props.text !== undefined) {
    node.textContent = props.text;
  }
  if (props.title !== undefined) {
    node.title = props.title;
  }
  if (props.id) {
    node.id = props.id;
  }
  if (props.type) {
    node.setAttribute('type', props.type);
  }
  if (props.value !== undefined) {
    if (
      node instanceof HTMLInputElement ||
      node instanceof HTMLTextAreaElement ||
      node instanceof HTMLSelectElement ||
      node instanceof HTMLOptionElement
    ) {
      node.value = props.value;
    } else {
      node.setAttribute('value', props.value);
    }
  }
  if (props.placeholder !== undefined) {
    node.setAttribute('placeholder', props.placeholder);
  }
  if (props.checked) {
    if (node instanceof HTMLInputElement) {
      node.checked = true;
    } else {
      node.setAttribute('checked', '');
    }
  }
  if (props.disabled) {
    if ('disabled' in node) {
      (node as HTMLButtonElement).disabled = true;
    } else {
      node.setAttribute('disabled', '');
    }
  }
  if (props.attrs) {
    for (const [key, value] of Object.entries(props.attrs)) {
      node.setAttribute(key, value);
    }
  }
  if (props.onClick) {
    node.addEventListener('click', props.onClick as EventListener);
  }
  if (props.onChange) {
    node.addEventListener('change', props.onChange);
  }
  if (props.onInput) {
    node.addEventListener('input', props.onInput);
  }
  for (const child of children) {
    node.append(child);
  }
  return node;
}

function clear(node: Element): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function fmt(template: string, args: Array<string | number>): string {
  return template.replace(/\{(\d+)\}/g, (match, index: string) => {
    const value = args[Number(index)];
    return value === undefined ? match : String(value);
  });
}

function post(message: WebviewToExt): void {
  vscode.postMessage(message);
}

function strings(): UiStrings {
  return state?.strings ?? ({} as UiStrings);
}

function formatDate(unixSeconds: number | null, locale: string): string {
  if (unixSeconds === null) {
    return strings().unknownValue ?? '—';
  }
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(unixSeconds * 1000));
  } catch {
    return new Date(unixSeconds * 1000).toLocaleString();
  }
}

function button(
  label: string,
  onClick: () => void,
  options: {
    variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
    disabled?: boolean;
    title?: string;
    small?: boolean;
  } = {},
): HTMLButtonElement {
  return el(
    'button',
    {
      className: `btn ${options.variant ?? 'secondary'}${options.small ? ' small' : ''}`,
      text: label,
      title: options.title,
      type: 'button',
      disabled: options.disabled,
      onClick,
    },
  );
}

function badge(text: string, kind: string): HTMLSpanElement {
  return el('span', { className: `badge ${kind}`, text });
}

function chip(text: string, kind?: string): HTMLSpanElement {
  return el('span', { className: `chip${kind ? ` ${kind}` : ''}`, text });
}

function emptyBlock(title: string, body?: string): HTMLElement {
  const wrap = el('div', { className: 'empty' });
  wrap.append(el('div', { className: 'empty-title', text: title }));
  if (body) {
    wrap.append(el('div', { className: 'empty-body', text: body }));
  }
  return wrap;
}

function sameSelection(set: Set<string>, names: string[]): boolean {
  if (set.size !== names.length) {
    return false;
  }
  return names.every((name) => set.has(name));
}

function localMarkedNames(): string[] {
  const repo = state?.repo;
  if (!repo) {
    return [];
  }
  const localNames = new Set(repo.branches.map((branch) => branch.name));
  return [...selected].filter((name) => localNames.has(name));
}

function remoteMarkedNames(): string[] {
  const repo = state?.repo;
  if (!repo) {
    return [];
  }
  const remoteNames = new Set(repo.originOnly.map((branch) => branch.name));
  return [...selected].filter((name) => remoteNames.has(name));
}

function clearMarks(names: string[]): void {
  pendingSelection = true;
  for (const name of names) {
    selected.delete(name);
  }
  post({ type: 'selection', names: [...selected] });
  render();
}

function setBranchSelected(name: string, checked: boolean): void {
  pendingSelection = true;
  if (checked) {
    selected.add(name);
  } else {
    selected.delete(name);
  }
  post({ type: 'selection', names: [...selected] });
  render();
}

function applyState(next: WebviewState): void {
  state = next;
  const repo = next.repo;
  if (next.repoId !== lastRepoId) {
    lastRepoId = next.repoId;
    pendingSelection = false;
  }
  // The selection spans both tabs: a remote-only branch keeps its mark when it
  // is created locally, because the mark is stored by name.
  const knownNames = new Set([
    ...(repo?.branches.map((branch) => branch.name) ?? []),
    ...(repo?.originOnly.map((branch) => branch.name) ?? []),
  ]);
  for (const name of [...selected]) {
    if (!knownNames.has(name)) {
      selected.delete(name);
    }
  }
  if (!repo) {
    selected.clear();
    pendingSelection = false;
  } else {
    const serverSelected = repo.selected;
    if (!pendingSelection) {
      selected = new Set(serverSelected);
    } else if (sameSelection(selected, serverSelected)) {
      // The state now reflects the selection the user just made; accept it and
      // stop ignoring snapshots.
      pendingSelection = false;
      selected = new Set(serverSelected);
    }
    // Otherwise this is a state that was built before the last checkbox click;
    // keep the live selection until a matching snapshot arrives.
  }
  if (repo?.checkpoint) {
    // A checkpoint changes the whole context; dialogs opened against the old
    // state must not stay actionable. Plain busy (including auto-fetch) does not
    // close them, so a background fetch cannot interrupt the user's dialog.
    closeModal();
  }
  render();
  if (pendingDialog && repo && !repo.busy && !repo.checkpoint) {
    const dialog = pendingDialog;
    pendingDialog = null;
    if (dialog === 'release') {
      openReleaseDialog();
    } else {
      openDeleteDialog();
    }
  }
  if (pendingMergeDialog && repo && !repo.busy && !repo.checkpoint) {
    const request = pendingMergeDialog;
    pendingMergeDialog = null;
    openMergeDialog(request);
  }
}

function render(): void {
  const root = document.getElementById('root');
  if (!root) {
    return;
  }
  const active = document.activeElement;
  const activeSearch =
    active instanceof HTMLInputElement && active.classList.contains('search')
      ? active
      : null;
  const selectionStart = activeSearch?.selectionStart ?? null;
  const selectionEnd = activeSearch?.selectionEnd ?? null;
  const previousScroll =
    document.querySelector<HTMLElement>('#table-scroll')?.scrollTop ?? 0;
  clear(root);

  if (!state) {
    root.append(el('div', { className: 'loading', text: 'Loading…' }));
    return;
  }

  if (state.globalError) {
    const wrap = el('div', { className: 'global-error' });
    wrap.append(
      el('div', { className: 'empty-title', text: strings().errorTitle }),
      el('div', { className: 'empty-body', text: state.globalError }),
    );
    root.append(wrap);
    return;
  }

  root.append(renderHeader());
  root.append(renderTabs());
  root.append(renderBanners());

  const content = el('div', { className: 'content' });
  if (tab === 'branches') {
    content.append(renderBranchesTab());
  } else if (tab === 'remote') {
    content.append(renderRemoteTab());
  } else {
    content.append(renderReport());
  }
  root.append(content);

  const scroller = document.querySelector<HTMLElement>('#table-scroll');
  if (scroller) {
    scroller.scrollTop = previousScroll;
  }
  if (activeSearch) {
    const search = document.querySelector<HTMLInputElement>('.search');
    if (search) {
      search.focus();
      if (selectionStart !== null && selectionEnd !== null) {
        search.setSelectionRange(selectionStart, selectionEnd);
      }
    }
  }
}

function renderHeader(): HTMLElement {
  const s = strings();
  const repo = state?.repo;
  const header = el('div', { className: 'header' });
  const row = el('div', { className: 'header-row' });

  if (state && state.repos.length > 1) {
    row.append(el('span', { className: 'label', text: s.repositoryLabel }));
    const select = el('select', { className: 'repo-select' });
    for (const summary of state.repos) {
      const option = el('option', { text: summary.name });
      option.value = summary.id;
      option.title = summary.root;
      option.selected = summary.id === state.repoId;
      select.append(option);
    }
    select.addEventListener('change', () => {
      post({ type: 'selectRepo', repoId: select.value });
    });
    row.append(select);
  } else if (repo) {
    row.append(el('span', { className: 'repo-name', text: repo.name, title: repo.root }));
  }

  row.append(el('span', { className: 'spacer' }));

  if (repo) {
    const current = repo.detached
      ? s.detachedHead
      : repo.currentBranch ?? s.unknownValue;
    row.append(chip(`${s.currentLabel}: ${current}`, 'current'));
    const mainline = repo.mainline
      ? repo.hasRemote
        ? `${repo.remote}/${repo.mainline}`
        : repo.mainline
      : s.unknownValue;
    row.append(chip(`${s.mainlineLabel}: ${mainline}`, 'mainline'));
  }

  const busy = Boolean(repo?.busy);
  row.append(
    button(s.fetchButton, () => post({ type: 'fetch' }), {
      disabled: !repo || !repo.hasRemote || busy,
      title: repo?.remote,
    }),
    button(s.refreshButton, () => post({ type: 'refresh' }), {
      disabled: busy,
    }),
  );

  header.append(row);
  if (repo) {
    const lastFetch = repo.lastFetchAt
      ? fmt(s.lastFetchTemplate, [formatDate(Math.floor(repo.lastFetchAt / 1000), state?.locale ?? 'en')])
      : s.lastFetchNever;
    header.append(el('div', { className: 'meta', text: lastFetch }));
  }
  return header;
}

function renderTabs(): HTMLElement {
  const s = strings();
  const tabs = el('div', { className: 'tabs' });
  const makeTab = (value: WebviewTab, label: string): HTMLButtonElement => {
    const node = el('button', {
      className: `tab${tab === value ? ' active' : ''}`,
      text: label,
      type: 'button',
    });
    node.addEventListener('click', () => {
      tab = value;
      render();
    });
    return node;
  };
  tabs.append(
    makeTab('branches', s.branchesTab),
    makeTab('remote', s.remoteTab),
    makeTab('report', s.reportTab),
  );
  return tabs;
}

function renderBanners(): HTMLElement {
  const s = strings();
  const repo = state?.repo;
  const container = el('div', { className: 'banners' });
  if (!repo) {
    return container;
  }

  if (repo.error) {
    container.append(
      el('div', { className: 'banner error' }, [
        el('div', { className: 'banner-title', text: s.errorTitle }),
        el('div', { className: 'banner-body', text: repo.error }),
      ]),
    );
  }

  if (repo.checkpoint) {
    const errorPause = repo.checkpoint.pausedReason === 'error';
    const banner = el('div', { className: 'banner warning' });
    banner.append(
      el('div', { className: 'banner-title', text: s.checkpointTitle }),
      el('div', {
        className: 'banner-body',
        text: errorPause
          ? s.checkpointErrorBody
          : fmt(s.checkpointBodyTemplate, [
              repo.checkpointUnmerged.length,
              repo.checkpoint.name,
            ]),
      }),
    );
    if (repo.checkpointUnmerged.length > 0) {
      const list = el('ul', { className: 'details' });
      for (const path of repo.checkpointUnmerged.slice(0, 8)) {
        list.append(el('li', { text: path }));
      }
      banner.append(list);
    }
    const actions = el('div', { className: 'banner-actions' });
    actions.append(
      button(s.continueButton, () => post({ type: 'continueCheckpoint' }), {
        variant: 'primary',
        disabled: repo.checkpointUnmerged.length > 0 || Boolean(repo.busy),
      }),
      button(s.abortButton, () => post({ type: 'abortCheckpoint', keepBranch: keepOnAbort }), {
        variant: 'secondary',
        disabled: Boolean(repo.busy),
      }),
    );
    const keepLabel = el('label', { className: 'checkbox-row' });
    const keep = el('input', { type: 'checkbox' });
    keep.checked = keepOnAbort;
    keep.addEventListener('change', () => {
      keepOnAbort = keep.checked;
    });
    keepLabel.append(keep, el('span', { text: s.keepBranchCheckbox }));
    actions.append(keepLabel);
    banner.append(actions);
    container.append(banner);
  }

  if (repo.pendingStash && !repo.checkpoint) {
    const banner = el('div', { className: 'banner' });
    banner.append(
      el('div', { className: 'banner-title', text: s.stashTitle }),
      el('div', {
        className: 'banner-body',
        text: fmt(s.stashBodyTemplate, [
          formatDate(Math.floor(repo.pendingStash.createdAt / 1000), state?.locale ?? 'en'),
        ]),
      }),
    );
    const actions = el('div', { className: 'banner-actions' });
    actions.append(
      button(s.restoreStashButton, () => post({ type: 'restoreStash' }), {
        variant: 'primary',
        disabled: Boolean(repo.busy),
      }),
      button(s.dismissButton, () => post({ type: 'dismissStash' }), {
        variant: 'ghost',
        disabled: Boolean(repo.busy),
      }),
    );
    banner.append(actions);
    container.append(banner);
  }

  if (repo.busy) {
    const banner = el('div', { className: 'banner busy' });
    banner.append(
      el('span', { className: 'spinner' }),
      el('span', { text: fmt(s.busyTemplate, [repo.busy]) }),
    );
    container.append(banner);
  }

  return container;
}

function renderBranchesTab(): HTMLElement {
  const s = strings();
  const repo = state?.repo;
  const wrap = el('div', { className: 'branches-tab' });
  if (!repo) {
    wrap.append(emptyBlock(s.emptyBranches));
    return wrap;
  }

  const locked = Boolean(repo.busy) || Boolean(repo.checkpoint);
  const markedNames = localMarkedNames();
  const hasSelection = markedNames.length > 0;

  const toolbar = el('div', { className: 'toolbar' });
  toolbar.append(
    button(s.pullCurrent, () => post({ type: 'pullCurrent' }), {
      disabled: locked || !repo.currentBranch,
    }),
    button(
      s.updateFromOrigin,
      () => post({ type: 'updateMarked', names: markedNames }),
      {
        disabled: locked || !hasSelection || !repo.hasRemote,
      },
    ),
    button(
      s.mergeMainline,
      () => post({ type: 'mergeMainline', names: markedNames }),
      {
        disabled: locked || !hasSelection || !repo.mainlineRef,
      },
    ),
    button(s.buildRelease, () => openReleaseDialog(), {
      disabled: locked || !hasSelection || !repo.hasRemote,
    }),
    button(s.deleteBranches, () => openDeleteDialog(), {
      disabled: locked || !hasSelection,
    }),
  );

  const marked = el('span', {
    className: 'marked',
    id: 'marked-count',
    text: fmt(s.markedCountTemplate, [markedNames.length]),
  });
  toolbar.append(el('span', { className: 'spacer' }), marked);
  if (hasSelection) {
    toolbar.append(
      button(s.clearSelection, () => clearMarks(markedNames), {
        variant: 'ghost',
        small: true,
      }),
    );
  }
  wrap.append(toolbar);

  const filters = el('div', { className: 'filters' });
  const search = el('input', {
    className: 'search',
    type: 'search',
    placeholder: s.searchPlaceholder,
  });
  search.value = filter.query;
  search.addEventListener('input', () => {
    filter = { ...filter, query: search.value };
    renderTableArea();
  });
  filters.append(search);

  const toggle = (
    label: string,
    pressed: boolean,
    onChange: (next: boolean) => void,
  ): HTMLButtonElement => {
    const node = el('button', {
      className: 'toggle',
      text: label,
      type: 'button',
      attrs: { 'aria-pressed': String(pressed) },
    });
    node.addEventListener('click', () => onChange(!pressed));
    return node;
  };
  filters.append(
    toggle(s.filterWithOrigin, filter.withOrigin, (next) => {
      filter = { ...filter, withOrigin: next };
      render();
    }),
    toggle(s.filterBehind, filter.behindOnly, (next) => {
      filter = { ...filter, behindOnly: next };
      render();
    }),
    toggle(s.filterMerged, filter.mergedOnly, (next) => {
      filter = { ...filter, mergedOnly: next };
      render();
    }),
  );
  wrap.append(filters);

  const area = el('div', { className: 'table-area', id: 'table-area' });
  wrap.append(area);
  renderTableArea(area);
  return wrap;
}

function sortHeader(
  label: string,
  key: BranchSortKey,
): HTMLTableCellElement {
  const th = el('th');
  const b = el('button', { className: 'sort-button', type: 'button' });
  b.append(
    el('span', { text: label }),
    el('span', {
      className: 'sort-arrow',
      text: sort.key === key ? (sort.direction === 'asc' ? '↑' : '↓') : '',
    }),
  );
  b.addEventListener('click', () => {
    sort =
      sort.key === key
        ? { key, direction: sort.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: 'asc' };
    renderTableArea();
  });
  th.append(b);
  return th;
}

function renderTableArea(areaOverride?: HTMLElement): void {
  const area = areaOverride ?? document.getElementById('table-area');
  if (!area) {
    return;
  }
  const previousScroll =
    area.querySelector<HTMLElement>('#table-scroll')?.scrollTop ?? 0;
  clear(area);
  const s = strings();
  const repo = state?.repo;
  if (!repo) {
    return;
  }

  const visible = filterAndSortLocal(repo.branches, filter, sort);
  visibleLocalNames = visible.map((branch) => branch.name);

  if (repo.branches.length === 0) {
    area.append(emptyBlock(s.emptyBranches));
  } else {
    const scroll = el('div', { className: 'table-scroll', id: 'table-scroll' });
    const table = el('table', { className: 'branches' });
    const thead = el('thead');
    const headerRow = el('tr');

    const selectAllCell = el('th', { className: 'cell-check' });
    const selectAll = el('input', {
      type: 'checkbox',
      attrs: { 'aria-label': s.selectAll, id: 'select-all-visible' },
    });
    const allSelected =
      visible.length > 0 && visible.every((branch) => selected.has(branch.name));
    const someSelected = visible.some((branch) => selected.has(branch.name));
    selectAll.checked = allSelected;
    selectAll.indeterminate = someSelected && !allSelected;
    selectAll.addEventListener('change', () => {
      pendingSelection = true;
      for (const branch of visible) {
        if (selectAll.checked) {
          selected.add(branch.name);
        } else {
          selected.delete(branch.name);
        }
      }
      post({ type: 'selection', names: [...selected] });
      render();
    });
    selectAllCell.append(selectAll);

    headerRow.append(
      selectAllCell,
      sortHeader(s.colBranch, 'name'),
      sortHeader(s.colOrigin, 'origin'),
      sortHeader(s.colAhead, 'ahead'),
      sortHeader(s.colBehind, 'behind'),
      sortHeader(s.colLastCommit, 'date'),
      sortHeader(s.colMerged, 'merged'),
      el('th', { className: 'row-actions', text: s.colActions }),
    );
    thead.append(headerRow);
    table.append(thead);

    const tbody = el('tbody');
    if (visible.length === 0) {
      const row = el('tr');
      const cell = el('td', { className: 'empty-cell', text: s.emptyFilter });
      cell.colSpan = 8;
      row.append(cell);
      tbody.append(row);
    } else {
      for (const branch of visible) {
        tbody.append(renderBranchRow(branch));
      }
    }
    table.append(tbody);
    scroll.append(table);
    area.append(scroll);
  }

  const scroller = area.querySelector<HTMLElement>('#table-scroll');
  if (scroller) {
    scroller.scrollTop = previousScroll;
  }
  updateMarkedUi();
}

function renderBranchRow(branch: BranchInfo): HTMLTableRowElement {
  const s = strings();
  const repo = state?.repo;
  const row = el('tr', { className: branch.isCurrent ? 'is-current' : '' });

  const checkCell = el('td', { className: 'cell-check' });
  const checkbox = el('input', {
    type: 'checkbox',
    checked: selected.has(branch.name),
    attrs: { 'aria-label': branch.name },
  });
  checkbox.addEventListener('change', () => {
    setBranchSelected(branch.name, checkbox.checked);
  });
  checkCell.append(checkbox);

  const nameCell = el('td', { className: 'branch-cell' });
  nameCell.append(el('span', { className: 'branch-name', text: branch.name }));
  nameCell.addEventListener('click', () => {
    setBranchSelected(branch.name, !selected.has(branch.name));
  });
  const badges = el('span', { className: 'badges' });
  if (branch.isCurrent) {
    badges.append(badge(s.currentBadge, 'current'));
  }
  if (branch.isMainline) {
    badges.append(badge(s.mainlineBadge, 'mainline'));
  }
  if (branch.inOtherWorktree) {
    badges.append(badge(s.worktreeBadge, 'worktree'));
  }
  if (!branch.upstream) {
    badges.append(badge(s.noUpstreamBadge, 'muted'));
  }
  nameCell.append(badges);

  const originCell = el('td', { className: 'center' });
  originCell.append(
    el('span', {
      className: branch.hasOrigin ? 'affirmative' : 'muted',
      text: branch.hasOrigin ? s.mergedYes : s.mergedUnknown,
    }),
  );

  const aheadCell = el('td', {
    className: `num${branch.ahead === 0 ? ' muted' : ''}`,
    text: String(branch.ahead),
  });
  const behindCell = el('td', {
    className: `num${branch.behind === 0 ? ' muted' : ''}`,
    text: String(branch.behind),
  });

  const dateCell = el('td', { className: 'commit' });
  dateCell.append(
    el('div', {
      className: 'commit-date',
      text: formatDate(branch.lastCommitDate, state?.locale ?? 'en'),
    }),
    el('div', {
      className: 'commit-author',
      text: branch.lastCommitAuthor || s.unknownValue,
    }),
  );

  const mergedCell = el('td');
  const mergedText =
    branch.mergedIntoMainline === true
      ? s.mergedYes
      : branch.mergedIntoMainline === false
        ? s.mergedNo
        : s.mergedUnknown;
  mergedCell.append(
    el('span', {
      className:
        branch.mergedIntoMainline === true
          ? 'affirmative'
          : branch.mergedIntoMainline === false
            ? 'negative'
            : 'muted',
      text: mergedText,
    }),
  );

  const actions = el('td', { className: 'row-actions' });
  const locked = Boolean(repo?.busy) || Boolean(repo?.checkpoint);
  actions.append(
    button(
      s.updateFromOrigin,
      () => post({ type: 'updateMarked', names: [branch.name] }),
      {
        variant: 'ghost',
        small: true,
        disabled: locked || !repo?.hasRemote,
      },
    ),
    button(
      s.checkoutButton,
      () => post({ type: 'checkout', name: branch.name }),
      {
        variant: 'ghost',
        small: true,
        disabled: locked || branch.isCurrent || branch.inOtherWorktree,
      },
    ),
  );

  row.append(
    checkCell,
    nameCell,
    originCell,
    aheadCell,
    behindCell,
    dateCell,
    mergedCell,
    actions,
  );
  if (repo) {
    row.title = branch.worktreePath ? `${branch.name} — ${branch.worktreePath}` : branch.name;
  }
  return row;
}

function renderRemoteTab(): HTMLElement {
  const s = strings();
  const repo = state?.repo;
  const wrap = el('div', { className: 'branches-tab' });
  if (!repo) {
    wrap.append(emptyBlock(s.emptyBranches));
    return wrap;
  }

  const locked = Boolean(repo.busy) || Boolean(repo.checkpoint);
  const markedNames = remoteMarkedNames();

  const toolbar = el('div', { className: 'toolbar' });
  toolbar.append(
    button(
      s.createLocalMarked,
      () => post({ type: 'createLocalMarked', names: markedNames }),
      {
        disabled: locked || markedNames.length === 0 || !repo.hasRemote,
      },
    ),
    el('span', { className: 'spacer' }),
    el('span', {
      className: 'marked',
      id: 'marked-count',
      text: fmt(s.markedCountTemplate, [markedNames.length]),
    }),
  );
  if (markedNames.length > 0) {
    toolbar.append(
      button(s.clearSelection, () => clearMarks(markedNames), {
        variant: 'ghost',
        small: true,
      }),
    );
  }
  wrap.append(toolbar);
  wrap.append(el('div', { className: 'meta remote-hint', text: s.remoteHint }));

  const filters = el('div', { className: 'filters' });
  const search = el('input', {
    className: 'search',
    type: 'search',
    placeholder: s.searchPlaceholder,
  });
  search.value = remoteQuery;
  search.addEventListener('input', () => {
    remoteQuery = search.value;
    renderRemoteArea();
  });
  filters.append(search);
  wrap.append(filters);

  const area = el('div', { className: 'table-area', id: 'table-area' });
  wrap.append(area);
  renderRemoteArea(area);
  return wrap;
}

function remoteSortHeader(label: string, key: BranchSortKey): HTMLTableCellElement {
  const th = el('th');
  const b = el('button', { className: 'sort-button', type: 'button' });
  b.append(
    el('span', { text: label }),
    el('span', {
      className: 'sort-arrow',
      text:
        remoteSort.key === key
          ? remoteSort.direction === 'asc'
            ? '↑'
            : '↓'
          : '',
    }),
  );
  b.addEventListener('click', () => {
    remoteSort =
      remoteSort.key === key
        ? { key, direction: remoteSort.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: 'asc' };
    renderRemoteArea();
  });
  th.append(b);
  return th;
}

function renderRemoteArea(areaOverride?: HTMLElement): void {
  const area = areaOverride ?? document.getElementById('table-area');
  if (!area) {
    return;
  }
  const previousScroll =
    area.querySelector<HTMLElement>('#table-scroll')?.scrollTop ?? 0;
  clear(area);
  const s = strings();
  const repo = state?.repo;
  if (!repo) {
    return;
  }

  visibleRemoteNames = [];
  if (!repo.hasRemote) {
    area.append(emptyBlock(s.noRemote, s.remoteEmptyNoRemote));
    updateMarkedUi();
    return;
  }

  const visible = sortOriginOnly(
    filterOriginOnly(repo.originOnly, remoteQuery),
    remoteSort,
  );
  visibleRemoteNames = visible.map((branch) => branch.name);

  if (repo.originOnly.length === 0) {
    area.append(emptyBlock(fmt(s.remoteEmptyTemplate, [repo.remote])));
  } else {
    const scroll = el('div', { className: 'table-scroll', id: 'table-scroll' });
    const table = el('table', { className: 'branches' });
    const thead = el('thead');
    const headerRow = el('tr');

    const selectAllCell = el('th', { className: 'cell-check' });
    const selectAll = el('input', {
      type: 'checkbox',
      attrs: { 'aria-label': s.selectAll, id: 'select-all-visible' },
    });
    const allSelected =
      visible.length > 0 && visible.every((branch) => selected.has(branch.name));
    const someSelected = visible.some((branch) => selected.has(branch.name));
    selectAll.checked = allSelected;
    selectAll.indeterminate = someSelected && !allSelected;
    selectAll.addEventListener('change', () => {
      pendingSelection = true;
      for (const branch of visible) {
        if (selectAll.checked) {
          selected.add(branch.name);
        } else {
          selected.delete(branch.name);
        }
      }
      post({ type: 'selection', names: [...selected] });
      render();
    });
    selectAllCell.append(selectAll);

    headerRow.append(
      selectAllCell,
      remoteSortHeader(s.colBranch, 'name'),
      remoteSortHeader(s.colLastCommit, 'date'),
      el('th', { className: 'row-actions', text: s.colActions }),
    );
    thead.append(headerRow);
    table.append(thead);

    const tbody = el('tbody');
    if (visible.length === 0) {
      const row = el('tr');
      const cell = el('td', { className: 'empty-cell', text: s.emptyFilter });
      cell.colSpan = 4;
      row.append(cell);
      tbody.append(row);
    } else {
      for (const branch of visible) {
        tbody.append(renderRemoteRow(branch));
      }
    }
    table.append(tbody);
    scroll.append(table);
    area.append(scroll);
  }

  const scroller = area.querySelector<HTMLElement>('#table-scroll');
  if (scroller) {
    scroller.scrollTop = previousScroll;
  }
  updateMarkedUi();
}

function renderRemoteRow(branch: OriginOnlyBranchInfo): HTMLTableRowElement {
  const s = strings();
  const repo = state?.repo;
  const row = el('tr');

  const checkCell = el('td', { className: 'cell-check' });
  const checkbox = el('input', {
    type: 'checkbox',
    checked: selected.has(branch.name),
    attrs: { 'aria-label': branch.name },
  });
  checkbox.addEventListener('change', () => {
    setBranchSelected(branch.name, checkbox.checked);
  });
  checkCell.append(checkbox);

  const nameCell = el('td', { className: 'branch-cell' });
  nameCell.append(el('span', { className: 'branch-name', text: branch.name }));
  if (branch.isMainline) {
    nameCell.append(badge(s.mainlineBadge, 'mainline'));
  }
  nameCell.addEventListener('click', () => {
    setBranchSelected(branch.name, !selected.has(branch.name));
  });

  const dateCell = el('td', { className: 'commit' });
  dateCell.append(
    el('div', {
      className: 'commit-date',
      text: formatDate(branch.lastCommitDate, state?.locale ?? 'en'),
    }),
    el('div', {
      className: 'commit-author',
      text: branch.lastCommitAuthor || s.unknownValue,
    }),
  );

  const actions = el('td', { className: 'row-actions' });
  const locked = Boolean(repo?.busy) || Boolean(repo?.checkpoint);
  actions.append(
    button(
      s.checkoutButton,
      () => post({ type: 'checkout', name: branch.name }),
      { variant: 'ghost', small: true, disabled: locked },
    ),
    button(
      s.deleteRemoteButton,
      () => post({ type: 'deleteRemoteOnly', name: branch.name }),
      {
        variant: 'ghost',
        small: true,
        disabled: locked || branch.isMainline,
      },
    ),
  );
  row.append(checkCell, nameCell, dateCell, actions);
  return row;
}

function updateMarkedUi(): void {
  const s = strings();
  const counter = document.getElementById('marked-count');
  if (counter) {
    const count =
      tab === 'remote' ? remoteMarkedNames().length : localMarkedNames().length;
    counter.textContent = fmt(s.markedCountTemplate, [count]);
  }
  const selectAll = document.getElementById(
    'select-all-visible',
  ) as HTMLInputElement | null;
  if (selectAll) {
    const visibleNames = tab === 'remote' ? visibleRemoteNames : visibleLocalNames;
    const allSelected =
      visibleNames.length > 0 &&
      visibleNames.every((name) => selected.has(name));
    const someSelected = visibleNames.some((name) => selected.has(name));
    selectAll.checked = allSelected;
    selectAll.indeterminate = someSelected && !allSelected;
  }
}

function statusLabel(status: ItemStatus): string {
  const s = strings();
  switch (status) {
    case 'ok':
      return s.statusOk;
    case 'up-to-date':
      return s.statusUpToDate;
    case 'skipped':
      return s.statusSkipped;
    case 'failed':
      return s.statusFailed;
    case 'conflict':
      return s.statusConflict;
    case 'diverged':
      return s.statusDiverged;
    case 'cancelled':
      return s.statusCancelled;
  }
}

function renderReport(): HTMLElement {
  const s = strings();
  const wrap = el('div', { className: 'report' });
  const report = state?.repo?.report ?? null;
  if (!report) {
    wrap.append(emptyBlock(s.reportEmptyTitle, s.reportEmptyBody));
    return wrap;
  }

  const head = el('div', { className: 'report-header' });
  head.append(el('span', { className: 'report-title', text: report.title }));
  if (report.summary) {
    head.append(el('span', { className: 'report-summary', text: report.summary }));
  }
  if (report.paused) {
    const errorPause = report.pausedReason === 'error';
    head.append(
      el('span', {
        className: `status ${errorPause ? 'status-failed' : 'status-conflict'}`,
        text: errorPause ? s.reportPausedError : s.reportPaused,
      }),
    );
  }
  if (report.cancelled) {
    head.append(
      el('span', { className: 'status status-cancelled', text: s.reportCancelled }),
    );
  }
  head.append(el('span', { className: 'spacer' }));
  head.append(
    button(s.reportOpenOutput, () => post({ type: 'openOutput' }), {
      variant: 'ghost',
      small: true,
    }),
  );
  wrap.append(head);
  wrap.append(
    el('div', {
      className: 'meta',
      text: fmt(s.reportStartedTemplate, [
        formatDate(Math.floor(report.startedAt / 1000), state?.locale ?? 'en'),
      ]),
    }),
  );

  const table = el('table', { className: 'report-table' });
  const thead = el('thead');
  const header = el('tr');
  header.append(
    el('th', { text: s.reportColBranch }),
    el('th', { text: s.reportColStep }),
    el('th', { text: s.reportColStatus }),
    el('th', { text: s.reportColMessage }),
  );
  thead.append(header);
  table.append(thead);

  const tbody = el('tbody');
  for (const item of report.items) {
    const row = el('tr');
    row.append(
      el('td', { className: 'branch-name', text: item.branch || s.unknownValue }),
      el('td', { text: item.step }),
      el('td', {}, [
        el('span', {
          className: `status status-${item.status}`,
          text: statusLabel(item.status),
        }),
      ]),
    );
    const messageCell = el('td');
    if (item.message) {
      messageCell.append(el('div', { text: item.message }));
    }
    if (item.details && item.details.length > 0) {
      const list = el('ul', { className: 'details' });
      for (const detail of item.details) {
        list.append(el('li', { text: detail }));
      }
      messageCell.append(list);
    }
    row.append(messageCell);
    tbody.append(row);
  }
  table.append(tbody);
  wrap.append(table);
  return wrap;
}

let modalElement: HTMLElement | null = null;
let modalKeydown: ((event: KeyboardEvent) => void) | null = null;

function showModal(
  title: string,
  content: HTMLElement,
  footer: HTMLElement,
): void {
  closeModal();
  const backdrop = el('div', { className: 'modal-backdrop' });
  const modal = el('div', {
    className: 'modal',
    attrs: {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': title,
    },
  });
  const header = el('div', { className: 'modal-header' });
  header.append(
    el('h2', { className: 'modal-title', text: title }),
    button('×', () => closeModal(), {
      variant: 'ghost',
      small: true,
      title: strings().closeButton,
    }),
  );
  const body = el('div', { className: 'modal-body' });
  body.append(content);
  const footerWrap = el('div', { className: 'modal-footer' });
  footerWrap.append(footer);
  modal.append(header, body, footerWrap);
  backdrop.append(modal);
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) {
      closeModal();
    }
  });
  document.body.append(backdrop);
  modalElement = backdrop;
  modalKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      closeModal();
    }
  };
  document.addEventListener('keydown', modalKeydown);
  const focusable = modal.querySelector<HTMLElement>('input, select, button');
  focusable?.focus();
}

function closeModal(): void {
  if (modalKeydown) {
    document.removeEventListener('keydown', modalKeydown);
    modalKeydown = null;
  }
  modalElement?.remove();
  modalElement = null;
}

function field(label: string, control: HTMLElement, hint?: HTMLElement): HTMLElement {
  const wrap = el('div', { className: 'field' });
  wrap.append(el('label', { text: label }), control);
  if (hint) {
    wrap.append(hint);
  }
  return wrap;
}

function openReleaseDialog(): void {
  const repo = state?.repo;
  if (!repo) {
    return;
  }
  if (repo.busy || repo.checkpoint) {
    return;
  }
  const s = strings();
  const sources = [...selected].filter((name) =>
    repo.branches.some((branch) => branch.name === name),
  );
  if (sources.length === 0) {
    showToast('info', s.noBranchesMarked);
    return;
  }

  const draft = {
    name: repo.releaseNameSuggestion,
    base: repo.releaseBaseOptions[0]?.value ?? '',
    sources: [...sources],
    push: false,
  };

  const content = el('div', { className: 'dialog-content' });
  let updateBuildState: () => void = () => undefined;

  const nameInput = el('input', {
    type: 'text',
    id: 'release-name',
    placeholder: s.releaseNameHint,
  });
  nameInput.value = draft.name;
  const nameHint = el('div', {
    className: 'hint',
    text: s.releaseNameRequired,
  });
  nameHint.classList.toggle('hidden', Boolean(draft.name.trim()));
  nameInput.addEventListener('input', () => {
    draft.name = nameInput.value;
    nameHint.classList.toggle('hidden', Boolean(draft.name.trim()));
    updateBuildState();
  });
  content.append(field(s.releaseNameLabel, nameInput, nameHint));

  const baseSelect = el('select');
  for (const option of repo.releaseBaseOptions) {
    const node = el('option', { text: option.label });
    node.value = option.value;
    node.selected = option.value === draft.base;
    baseSelect.append(node);
  }
  baseSelect.value = draft.base;
  baseSelect.addEventListener('change', () => {
    draft.base = baseSelect.value;
    updateBuildState();
  });
  content.append(field(s.releaseBaseLabel, baseSelect));

  const orderList = el('div', { className: 'order-list' });
  const renderOrder = (): void => {
    clear(orderList);
    draft.sources.forEach((name, index) => {
      const row = el('div', { className: 'order-row' });
      row.append(
        el('span', { className: 'order-index', text: String(index + 1) }),
        el('span', { className: 'order-name', text: name }),
      );
      const source = repo.branches.find((branch) => branch.name === name);
      if (
        source &&
        draft.base === repo.mainlineRef &&
        source.mergedIntoMainline === true
      ) {
        row.append(badge(s.alreadyIncludedBadge, 'safe'));
      }
      const up = button('↑', () => moveSource(index, -1), {
        variant: 'ghost',
        small: true,
        title: s.moveUp,
        disabled: index === 0,
      });
      const down = button('↓', () => moveSource(index, 1), {
        variant: 'ghost',
        small: true,
        title: s.moveDown,
        disabled: index === draft.sources.length - 1,
      });
      row.append(up, down);
      orderList.append(row);
    });
  };
  const moveSource = (index: number, delta: number): void => {
    const target = index + delta;
    if (target < 0 || target >= draft.sources.length) {
      return;
    }
    const [item] = draft.sources.splice(index, 1);
    if (item !== undefined) {
      draft.sources.splice(target, 0, item);
    }
    renderOrder();
  };
  renderOrder();
  content.append(field(s.releaseOrderLabel, orderList));

  const remoteMarks = [...selected].filter(
    (name) => !repo.branches.some((branch) => branch.name === name),
  );
  if (remoteMarks.length > 0) {
    content.append(
      el('div', {
        className: 'hint',
        text: fmt(s.releaseRemoteMarksHintTemplate, [remoteMarks.length]),
      }),
    );
  }

  const pushLabel = el('label', { className: 'checkbox-row' });
  const pushCheckbox = el('input', { type: 'checkbox' });
  pushCheckbox.checked = draft.push;
  pushCheckbox.addEventListener('change', () => {
    draft.push = pushCheckbox.checked;
  });
  pushLabel.append(pushCheckbox, el('span', { text: s.pushAfterBuild }));
  content.append(pushLabel);

  const footer = el('div', { className: 'dialog-footer' });
  const cancel = button(s.cancelButton, () => closeModal(), {
    variant: 'ghost',
  });
  const build = button(
    s.createButton,
    () => {
      if (!draft.name.trim() || !draft.base || draft.sources.length === 0) {
        return;
      }
      post({
        type: 'buildRelease',
        name: draft.name.trim(),
        base: draft.base,
        sources: draft.sources,
        push: draft.push,
      });
      closeModal();
    },
    { variant: 'primary' },
  );
  const updateBuildStateImpl = (): void => {
    build.disabled =
      !draft.name.trim() || !draft.base || draft.sources.length === 0;
  };
  updateBuildState = updateBuildStateImpl;
  updateBuildState();
  footer.append(cancel, build);
  showModal(s.releaseDialogTitle, content, footer);
}

function openDeleteDialog(): void {
  const repo = state?.repo;
  if (!repo) {
    return;
  }
  if (repo.busy || repo.checkpoint) {
    return;
  }
  const s = strings();
  const branches = repo.branches.filter((branch) =>
    selected.has(branch.name),
  );
  if (branches.length === 0) {
    showToast('info', s.deleteNothingSelected);
    return;
  }
  const names = branches.map((branch) => branch.name);

  const deletable = branches.filter(
    (branch) =>
      !branch.isCurrent && !branch.isMainline && !branch.inOtherWorktree,
  );
  const unmerged = deletable.filter(
    (branch) => branch.mergedIntoMainline !== true,
  );

  const content = el('div', { className: 'dialog-content' });
  content.append(el('div', { className: 'hint', text: s.deleteDialogBody }));

  const list = el('div', { className: 'delete-list' });
  for (const branch of branches) {
    const row = el('div', { className: 'delete-row' });
    row.append(el('span', { className: 'branch-name', text: branch.name }));
    if (branch.isCurrent || branch.isMainline || branch.inOtherWorktree) {
      row.append(badge(s.protectedBadge, 'warn'));
    } else if (branch.mergedIntoMainline === true) {
      row.append(badge(s.safeBadge, 'safe'));
    } else if (branch.mergedIntoMainline === false) {
      row.append(badge(s.unmergedBadge, 'danger'));
    } else {
      row.append(badge(s.unknownValue, 'muted'));
    }
    const lostCommits = repo.selectedUnmergedCommits[branch.name];
    if (
      lostCommits !== undefined &&
      !branch.isCurrent &&
      !branch.isMainline &&
      !branch.inOtherWorktree
    ) {
      row.append(
        el('span', {
          className: 'muted count',
          text: fmt(s.commitsNotInMainlineTemplate, [lostCommits]),
        }),
      );
    }
    list.append(row);
  }
  content.append(list);

  const remoteLabel = el('label', { className: 'checkbox-row' });
  const remoteCheckbox = el('input', { type: 'checkbox' });
  remoteCheckbox.checked = false;
  remoteCheckbox.disabled = !repo.hasRemote;
  remoteLabel.append(
    remoteCheckbox,
    el('span', {
      text: fmt(s.deleteAlsoRemoteTemplate, [repo.remote]),
    }),
  );
  content.append(remoteLabel);

  const footer = el('div', { className: 'dialog-footer' });
  const cancel = button(s.cancelButton, () => closeModal(), {
    variant: 'ghost',
  });
  if (unmerged.length > 0) {
    footer.append(
      cancel,
      button(
        s.deleteForceButton,
        () => {
          post({
            type: 'deleteBranches',
            names,
            force: true,
            deleteRemote: remoteCheckbox.checked,
          });
          closeModal();
        },
        { variant: 'danger' },
      ),
      button(
        s.deleteSafeButton,
        () => {
          post({
            type: 'deleteBranches',
            names,
            force: false,
            deleteRemote: remoteCheckbox.checked,
          });
          closeModal();
        },
        { variant: 'secondary', disabled: deletable.length === 0 },
      ),
    );
  } else {
    footer.append(
      cancel,
      button(
        s.deleteSafeButton,
        () => {
          post({
            type: 'deleteBranches',
            names,
            force: false,
            deleteRemote: remoteCheckbox.checked,
          });
          closeModal();
        },
        { variant: 'primary', disabled: deletable.length === 0 },
      ),
    );
  }
  showModal(s.deleteDialogTitle, content, footer);
}

function openMergeDialog(
  request: Extract<ExtToWebview, { type: 'openMergeDialog' }>,
): void {
  const s = strings();
  const content = el('div', { className: 'dialog-content' });
  content.append(
    el('div', { className: 'merge-detail', text: request.detail.join('\n') }),
  );

  const footer = el('div', { className: 'dialog-footer' });
  const buttons: HTMLButtonElement[] = [];
  if (request.hasRemote) {
    buttons.push(
      button(
        s.mergeAndPushButton,
        () => {
          closeModal();
          post({
            type: 'mergeMainlineConfirm',
            names: request.names,
            push: true,
          });
        },
        { variant: 'primary' },
      ),
    );
  }
  buttons.push(
    button(s.mergeButton, () => {
      closeModal();
      post({
        type: 'mergeMainlineConfirm',
        names: request.names,
        push: false,
      });
    }),
    button(s.cancelButton, () => closeModal(), { variant: 'ghost' }),
  );
  footer.append(...buttons);
  showModal(request.title, content, footer);
}

function showToast(level: 'info' | 'error', message: string): void {
  let toast = document.getElementById('toast');
  if (!toast) {
    toast = el('div', { id: 'toast' });
    document.body.append(toast);
  }
  toast.className = `toast ${level}`;
  toast.textContent = message;
  if (toastTimer) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    document.getElementById('toast')?.remove();
    toastTimer = undefined;
  }, 4500);
}

window.addEventListener('message', (event: MessageEvent) => {
  const message = event.data as ExtToWebview;
  switch (message.type) {
    case 'state':
      applyState(message.state);
      break;
    case 'focusTab':
      tab = message.tab;
      render();
      break;
    case 'openDialog':
      if (state?.repo && !state.repo.busy && !state.repo.checkpoint) {
        if (message.dialog === 'release') {
          openReleaseDialog();
        } else {
          openDeleteDialog();
        }
      } else {
        pendingDialog = message.dialog;
      }
      break;
    case 'openMergeDialog':
      if (state?.repo && !state.repo.busy && !state.repo.checkpoint) {
        openMergeDialog(message);
      } else {
        pendingMergeDialog = message;
      }
      break;
    case 'toast':
      showToast(message.level, message.message);
      break;
  }
});

render();
post({ type: 'ready' });
