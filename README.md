# Git Branch Manager

A VS Code extension for batch git branch work: update inactive branches without
switching to them, pull the current branch through a transparent stash, merge
the mainline into many branches and push them, build release branches from an
ordered set of branches, and manage branches in one panel.

The UI is English by default and follows the VS Code display language: when VS
Code runs in Russian, the panel, notifications and reports are Russian too.

[![CI](https://github.com/keltanas/git-branch-manager/actions/workflows/ci.yml/badge.svg)](https://github.com/keltanas/git-branch-manager/actions/workflows/ci.yml)
[![Release](https://github.com/keltanas/git-branch-manager/actions/workflows/release.yml/badge.svg)](https://github.com/keltanas/git-branch-manager/actions/workflows/release.yml)

## Install

The extension is distributed through GitHub Releases (there is no Marketplace or
Open VSX listing yet). Download the latest
`git-branch-manager-<version>.vsix` from
[Releases](https://github.com/keltanas/git-branch-manager/releases), then:

- **VS Code UI:** Extensions → ⋯ → **Install from VSIX…**
- **CLI:** `code --install-extension /path/to/git-branch-manager-<version>.vsix`

The extension ID is `keltanas.git-branch-manager`. If an earlier test build with
the `local` publisher is installed, remove it first to avoid duplicate commands:

```bash
code --uninstall-extension local.git-branch-manager
```

Updates are manual: install the newer `.vsix` from the next release; VS Code
replaces the same extension ID. Each release also ships `SHA256SUMS.txt`.

## Features

- **Update inactive branches.** Fast-forward any local branch to its remote
  counterpart without checking it out (`git update-ref`, FF-only).
- **Pull the current branch with uncommitted changes.** The working tree is
  stashed (including untracked files), `git pull` runs with your configured
  strategy, and the stash is restored even if the pull fails.
- **Build a release branch from several branches.** Creates `release-v…` (name
  editable, next patch suggested) from the mainline and merges the selected
  branches in a chosen order with `--no-ff`. Conflicts pause the build; resolve
  them and press Continue, or Abort and return to the original branch.
- **Update many branches from the remote in one action.** The current branch is
  pulled through the stash; inactive branches are fast-forwarded. Diverged
  branches are reported and can be force-updated only after an explicit
  confirmation that lists the local commits being discarded.
- **Merge the mainline into many branches and push.** Each branch is checked
  out, merged, and pushed; a conflicted branch is aborted and skipped while the
  run continues, unless `stopOnFirstError` is enabled.
- **Branch Manager panel.** Table of local branches with remote presence,
  ahead/behind, last commit, and “merged into mainline”, plus filters, sorting,
  an origin-only section, and safe multi-delete.

## Requirements

- VS Code 1.90 or newer.
- Git 2.23 or newer on `PATH`.
- A workspace containing at least one git repository.
- The built-in Git extension must be enabled (it is used for repository
  discovery, current-branch state, and opening diffs).

The extension is disabled in untrusted workspaces because git hooks execute
repository code.

## Usage

Open the panel with **Git Branch Manager: Open Branch Manager** from the Command
Palette, or the Branch Manager button in the Source Control title bar.

1. Mark local branches with the checkboxes.
2. Use the toolbar: **Update from remote**, **Merge mainline**, **Build
   release**, **Delete…**; **Pull current** works without a selection.
3. Open the **Report** tab (or press **Show report** in the notification) for a
   per-branch result, including the git error for each failed step.

The origin-only section (toggle **Origin-only**) lists remote branches without a
local counterpart; create a local tracking branch or delete the remote branch
from there.

## Commands

| Command | What it does |
| --- | --- |
| `Git Branch Manager: Open Branch Manager` | Opens the panel. |
| `Git Branch Manager: Refresh Branches` | Re-reads refs, worktrees and merge status. |
| `Git Branch Manager: Fetch Remote` | `git fetch <remote> --prune`. |
| `Git Branch Manager: Pull Current Branch (Stash Changes)` | Pull with a transparent stash. |
| `Git Branch Manager: Update Marked Branches from Remote` | Batch FF update (pull for the current branch). |
| `Git Branch Manager: Merge Mainline into Marked Branches` | Merge and push. |
| `Git Branch Manager: Build Release Branch` | Opens the release dialog. |
| `Git Branch Manager: Delete Marked Branches` | Opens the delete dialog. |
| `Git Branch Manager: Show Output` | Shows the full git command log. |

No default keybindings are registered.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `gitBranchManager.remote` | `origin` | Remote used for operations. |
| `gitBranchManager.mainline` | *(auto)* | Mainline branch name. Empty resolves `<remote>/HEAD`, then `<remote>/main`, then `<remote>/master`. |
| `gitBranchManager.autoFetch` | `false` | Fetch periodically while the panel is visible. |
| `gitBranchManager.autoFetchIntervalMinutes` | `5` | Auto-fetch interval. |
| `gitBranchManager.stopOnFirstError` | `false` | Stop a batch at the first failed branch. |
| `gitBranchManager.releaseBranchPattern` | `release-v*` | Glob used to find release branches and suggest the next name (patch is incremented). |

All settings are resource-scoped, so they can be overridden per workspace
folder.

## Safety rules

- One transparent stash per operation (`stash push --include-untracked`),
  restored in `finally` **on the branch where it was taken**. If that branch
  cannot be checked out, the stash and its marker are kept and the report says
  so.
- The stash marker is stored in workspace state; after a VS Code restart the
  extension offers to restore it when the original branch is checked out. A
  marker whose stash entry has disappeared is cleared with a warning.
- Inactive branches are updated **fast-forward only**. A diverged branch is
  never rewritten silently; force update requires a modal confirmation that
  lists the local commit subjects that will be lost.
- Pushes are never forced. A rejected push is reported and the batch continues
  (unless `stopOnFirstError`).
- The current branch and the mainline cannot be deleted; branches checked out in
  another worktree are skipped.
- A release conflict leaves the merge in place for manual resolution; **Abort**
  returns to the original branch and deletes the release branch unless **Keep
  the release branch** is checked. If a resumed build fails, the release branch
  and the checkpoint are kept; only an explicit Abort deletes it.
- Cancelling a release returns to the original branch, restores the stash and
  keeps the partially built release branch; the report records that it was kept.
- `pull.rebase=interactive` is downgraded to a non-interactive rebase so the
  extension host cannot hang on an editor.

## Limitations

- Updating an inactive branch is FF-only; a branch with local commits that
  diverged from the remote needs an explicit force update (which discards those
  commits), a manual pull, or a temporary checkout.
- Batch operations run sequentially in one working tree; worktrees are not used
  to parallelise branch updates.
- Cancellation is honoured between git steps; the currently running git command
  is never killed. A hanging hook or credential prompt therefore blocks the
  operation until it returns.
- Git hooks run with the operations, exactly as they would from a terminal. A
  failing hook is reported as a failed step.
- Interactive git authentication may still open your credential helper; the
  extension itself never prompts for passwords.

## Development

```bash
git clone git@github.com:keltanas/git-branch-manager.git
cd git-branch-manager
pnpm install
pnpm build        # dist/extension.js, dist/webview.js, dist/webview.css
pnpm watch        # rebuild on change
pnpm typecheck    # tsc for extension and webview
pnpm test         # vitest; real temporary repositories, no mocks
pnpm package      # builds the .vsix with vsce
```

Run the extension with **F5** (Run Extension) from VS Code, or:

```bash
code --extensionDevelopmentPath="$PWD" /path/to/a/git/repository
```

### Build and install locally

```bash
pnpm install
pnpm package
pnpm install:vsix
```

`pnpm install:vsix` runs the VS Code CLI with
`NODE_OPTIONS=--disable-warning=DEP0169`. VS Code 1.148's own CLI still calls
the legacy `url.parse()` in its gallery proxy helper
(`src/vs/platform/request/node/proxy.ts`), so `code --install-extension` prints a
Node deprecation warning that has nothing to do with this extension. Installing
from the Extensions UI also avoids the CLI path.

### Releasing

1. Update `version` in `package.json` and add an entry to `CHANGELOG.md`.
2. Commit and push `master`.
3. Create and push the matching tag:

```bash
git tag vX.Y.Z
git push origin vX.Y.Z
```

The `Release` workflow verifies that the tag matches `package.json`, runs
typecheck and tests, builds the `.vsix`, writes `SHA256SUMS.txt`, and creates a
GitHub Release with both files attached. The `CI` workflow runs the same checks
on pushes and pull requests and uploads the `.vsix` as an artifact.

### Troubleshooting

- **`DeprecationWarning: url.parse()` on install** — emitted by the VS Code CLI,
  not by the extension; see the note above.
- **Panel says the built-in Git extension is disabled** — enable `Git` in the
  Extensions view; Branch Manager uses it for repository discovery.
- **Operations disabled in this workspace** — the workspace is untrusted. Git
  hooks execute repository code, so the extension refuses to run there.
- **A git operation hangs** — the extension never kills a running git process;
  cancel is applied between steps. Check for a hook or credential prompt in the
  terminal/credential helper.

### Manual smoke checklist

1. Open a repository with a remote; open the Branch Manager panel from Source Control.
2. Verify branch rows show remote presence, ahead/behind, last commit, merged status.
3. Mark a behind-only branch, **Update from remote**; the report shows a fast-forward.
4. Mark a diverged branch, update; the report shows **Diverged** and offers force update.
5. Make a local edit, **Pull current**; the edit is restored after the pull.
6. Create a branch that conflicts with the mainline, mark it, **Merge mainline**;
   the conflicted branch is skipped and reported, the others are pushed.
7. **Build release** with two branches; verify the new release branch and its
   merge commits. Force a conflict and verify Continue/Abort.
8. Mark a merged and an unmerged branch, **Delete…**; safe delete removes the
   merged one, force delete removes the other. Check the remote-delete checkbox.
9. Switch VS Code to Russian and reopen the panel; labels are Russian.
10. Resize the panel and switch light/dark/high-contrast themes; the panel follows.

## Architecture

- `src/git/` — vscode-free git layer: command runner, repository model,
  operations. Tested against temporary bare origin + clones.
- `src/controller.ts` — VS Code integration: repository discovery, panel state,
  progress, notifications, workspace state.
- `src/panel/` — webview host and HTML.
- `webview/` — vanilla TypeScript UI; no runtime dependencies.
- `src/shared/` — protocol types and pure table functions shared by both sides.

All git mutations go through the system `git` binary (see
`docs/adr/0001-system-git-as-sole-executor.md`); the safety model is recorded in
`docs/adr/0002-batch-operation-safety.md`. Domain vocabulary lives in
`GLOSSARY.md`.

## License

MIT. See the `LICENSE` file.
