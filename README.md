# Git Branch Manager

[English](README.md) | [Русский](README.ru.md)

Git Branch Manager is a VS Code extension for branch work that the built-in Git
view makes awkward: updating a branch you are not on, pulling while you still
have local changes, merging the mainline into several branches, and assembling a
release branch from a list of branches.

[![CI](https://github.com/keltanas/git-branch-manager/actions/workflows/ci.yml/badge.svg)](https://github.com/keltanas/git-branch-manager/actions/workflows/ci.yml)
[![Release](https://github.com/keltanas/git-branch-manager/actions/workflows/release.yml/badge.svg)](https://github.com/keltanas/git-branch-manager/actions/workflows/release.yml)

## Install and update

Releases are published on GitHub. Download the latest
`git-branch-manager-<version>.vsix` from
[Releases](https://github.com/keltanas/git-branch-manager/releases), then:

- in VS Code, open **Extensions → ⋯ → Install from VSIX…**;
- or from a terminal: `code --install-extension git-branch-manager-<version>.vsix`.

The extension ID is `keltanas.git-branch-manager`. Updates are manual: download
the next `.vsix` and install it again, and VS Code replaces the same ID. Every
release includes `SHA256SUMS.txt` if you want to check the file first.

If clicking through Releases gets old: on macOS and Linux the installer needs
only `sh` and `curl`, both of which are already there.

```bash
curl -fsSL https://raw.githubusercontent.com/keltanas/git-branch-manager/master/scripts/install-from-github.sh | sh
```

That runs the script from `master` without saving it. Download it first if you
want to read it, or put a tag in the URL instead of `master`. The saved version
takes a release tag:

```bash
curl -fsSLO https://raw.githubusercontent.com/keltanas/git-branch-manager/master/scripts/install-from-github.sh
sh install-from-github.sh
sh install-from-github.sh --tag vX.Y.Z
```

The script downloads the `.vsix`, checks it against `SHA256SUMS.txt` and runs
`code --install-extension --force`. Running it again updates the extension. On
macOS, if you never ran **Shell Command: Install 'code' command in PATH**, it
finds `/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code`
(and the Insiders path) itself.

If you prefer Node.js or you are on Windows, there is an equivalent Node
installer:

```bash
curl -fsSLO https://raw.githubusercontent.com/keltanas/git-branch-manager/master/scripts/install-from-github.mjs
node install-from-github.mjs
node install-from-github.mjs --tag vX.Y.Z
```

It needs Node.js 18+ and also accepts `--tag`. On Windows, if `code` is not on
`PATH`, install the `.vsix` through the Extensions view instead.

There is no Marketplace or Open VSX listing yet.

## Requirements

- VS Code 1.90 or newer.
- Git 2.23 or newer on `PATH`.
- A workspace containing at least one git repository.
- The built-in Git extension enabled. The extension uses it to find repositories
  and the current branch; the panel itself is a webview.

The extension stays disabled in untrusted workspaces. Git hooks execute
repository code, and running them from a panel is not worth the risk.

## What it does

- **Update a branch you are not on.** The branch is fast-forwarded to its remote
  counterpart without checkout. If it has diverged, the report says so and
  leaves it alone; force update is a separate confirmation that lists the commit
  subjects you would lose.
- **Pull the current branch without cleaning up first.** Local changes,
  including untracked files, go into a stash. `git pull` runs with the strategy
  from your repository config, and the stash is restored on the branch it came
  from. If the pull stops on conflicts, the stash stays in place and the report
  tells you why.
- **Switch to a branch without losing local changes.** Mark exactly one branch
  and press **Check out**. Uncommitted and untracked changes go into a
  transparent stash and come back on the branch you switched to. If more than
  one branch is marked, the button is disabled and the panel warns that only one
  branch can be checked out.
- **Update several branches in one go.** The current branch is pulled through
  the stash; the other marked branches are fast-forwarded.
- **Merge the mainline into several branches.** Each branch is checked out and
  merged. The confirmation opens in the panel with **Merge & push**, **Merge**
  and **Cancel** in that order. **Merge** keeps the result local, **Merge &
  push** also pushes. A branch without a remote counterpart stays local with
  **Merge** and is created there by **Merge & push**. Pushes are never forced,
  and a conflicted branch is aborted and skipped while the rest continue. Both
  choices fetch first when a remote is configured; **Merge** works without one.
- **Browse the remote and create branches locally.** The **Remote** tab lists
  branches that exist on the configured remote but not locally. Search filters
  the list as you type; mark several branches and press **Create local
  branches** to create local tracking branches in one run, without switching
  the working tree. A row-level **Check out** creates the branch and switches
  to it, carrying local changes through the same transparent stash.
- **Build a release branch.** Choose a name (the next `release-vX.Y.Z` is
  suggested), a base and an ordered list of branches. Merges use `--no-ff`.
  A conflict pauses the build: resolve it and continue, or abort and return to
  the branch you started from.
- **Keep an eye on all branches.** The panel shows remote presence, ahead and
  behind counts, the last commit and whether a branch is merged into the
  mainline. Deletion marks branches with unmerged commits and protects the
  current branch, the mainline and branches checked out in another worktree.

## Usage

Open the panel from the Command Palette (**Git Branch Manager: Open Branch
Manager**) or with the Branch Manager button in the Source Control title bar.

1. Mark branches with the checkboxes.
2. Use the toolbar: **Check out** (exactly one marked branch), **Update from
   remote**, **Merge mainline**, **Build release**, **Delete…**. **Pull
   current** works without a selection. If more than one branch is marked,
   **Check out** stays disabled and a warning explains why.
3. The **Report** tab shows the outcome for each branch, including the git error
   for failed steps. The same log is in the **Git Branch Manager** output
   channel.

The **Remote** tab lists branches that do not exist locally. Mark several and
press **Create local branches**; the working tree stays on its current branch.
The row-level **Check out** also switches to that branch, with the same
transparent stash. The selection is shared with the local table, so branches
created this way stay marked and are ready for **Build release**. A release
dialog warns when some marked branches still exist only on the remote.

## Commands

| Command | What it does |
| --- | --- |
| Git Branch Manager: Open Branch Manager | Opens the panel. |
| Git Branch Manager: Refresh Branches | Re-reads refs, worktrees and merge status. |
| Git Branch Manager: Fetch Remote | Runs `git fetch <remote> --prune`. |
| Git Branch Manager: Pull Current Branch (Stash Changes) | Pull with a transparent stash. |
| Git Branch Manager: Update Marked Branches from Remote | Batch update; the current branch is pulled. |
| Git Branch Manager: Merge Mainline into Marked Branches | Merge locally, or merge and push. |
| Git Branch Manager: Build Release Branch | Opens the release dialog. |
| Git Branch Manager: Delete Marked Branches | Opens the delete dialog. |
| Git Branch Manager: Show Output | Shows the full git command log. |

No default keybindings are registered.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `gitBranchManager.remote` | `origin` | Remote used for branch operations. |
| `gitBranchManager.mainline` | auto | Mainline branch. Empty resolves `<remote>/HEAD`, then `<remote>/main`, then `<remote>/master`. |
| `gitBranchManager.autoFetch` | `false` | Fetch periodically while the panel is open. |
| `gitBranchManager.autoFetchIntervalMinutes` | `5` | Auto-fetch interval. |
| `gitBranchManager.stopOnFirstError` | `false` | Stop a batch at the first failed branch. |
| `gitBranchManager.releaseBranchPattern` | `release-v*` | Glob for finding release branches and suggesting the next name. |

Settings are resource-scoped, so a multi-root workspace can use different values
per folder.

## How it treats your work

- One transparent stash per operation (`stash push --include-untracked`),
  restored on the branch where it was taken. **Check out** restores it on the
  branch switched to instead. If restoration cannot happen, the stash and its
  marker stay put and the report explains it.
- The marker is stored in workspace state. After a VS Code restart the extension
  offers to restore it when you are back on the original branch.
- Inactive branches are updated fast-forward only. A diverged branch is never
  rewritten silently.
- Creating local branches from the **Remote** tab never switches the working
  tree. The row-level **Check out** does switch and uses the same transparent
  stash.
- Pushes are never forced. A rejected push is reported and the run continues,
  unless `stopOnFirstError` is on.
- The current branch and the mainline cannot be deleted. Branches checked out in
  another worktree are skipped.
- A release conflict leaves the merge in place. **Abort** returns to the original
  branch and deletes the release branch unless you keep it. If a resumed build
  fails after you resolved a conflict, the branch and the checkpoint stay; only
  an explicit Abort deletes them.
- Cancelling a release returns to the original branch, restores the stash and
  keeps the partially built release branch. The report records that.
- `pull.rebase=interactive` is downgraded to a non-interactive rebase so the
  extension host cannot hang on an editor.

## Limitations

- Updating an inactive branch is fast-forward only. A branch with local commits
  that diverged from the remote needs an explicit force update, a manual pull or
  a temporary checkout.
- **Create local branches** cannot check out several branches at once: one
  working tree has one current branch. It creates the branches and leaves the
  current branch alone. **Check out** handles exactly one branch; with several
  marked the button stays disabled and the panel asks to mark one. If restoring
  the stash on the target branch conflicts, the conflicts stay in the working
  tree, the stash entry and its marker remain, and the report explains it.
- Batch operations are sequential and use one working tree; worktrees are not
  used to parallelise branch updates.
- Cancellation is honoured between git steps. The running git command is not
  killed, so a hanging hook or credential prompt blocks until it returns.
- Git hooks run exactly as they would from a terminal. A failing hook is reported
  as a failed step.
- Interactive authentication can still open your credential helper. The
  extension never asks for passwords itself.

## Development

```bash
git clone git@github.com:keltanas/git-branch-manager.git
cd git-branch-manager
pnpm install
pnpm build        # extension and webview bundles in dist/
pnpm watch        # rebuild on change
pnpm typecheck    # extension and webview
pnpm test         # vitest against temporary git repositories
```

Run the extension with **F5** (Run Extension). The CI workflow runs typecheck,
tests and packaging on every push and pull request. Pushing a `v*` tag starts
the release workflow: it checks that the tag matches `package.json`, runs the
same checks, builds the `.vsix`, writes `SHA256SUMS.txt` and creates the GitHub
release.

## Versioning

Versions follow [Semantic Versioning](https://semver.org/): `MAJOR.MINOR.PATCH`.

- **MINOR** for new functionality: something the user could not do before, such
  as a new tab, action or dialog.
- **PATCH** for small fixes and polish that add no new capability, such as
  reordering buttons, correcting a message or fixing a bug.
- **MAJOR** for incompatible changes. The extension has not needed one yet.

The git tag must match `package.json`: `vX.Y.Z` for `"X.Y.Z"`. The release
workflow refuses to publish a mismatch.

## Troubleshooting

- **`DeprecationWarning: url.parse()` while installing.** This comes from the VS
  Code CLI, not from the extension. The installer turns Node deprecation
  warnings off for that one CLI call; installing through the Extensions view
  avoids the CLI path altogether.
- **The panel says the built-in Git extension is disabled.** Enable `Git` in the
  Extensions view. Branch Manager uses it for repository discovery.
- **Operations are disabled in this workspace.** The workspace is untrusted.
  Git hooks run repository code, so the extension refuses to operate there.
- **A git operation hangs.** Check for a hook or an interactive credential
  prompt. The extension does not kill running git processes; cancel takes effect
  before the next step.

## Under the hood

All mutations go through the system `git` binary via a small typed runner, not
through a library. The public `vscode.git` API is only used to discover
repositories and the current branch. The git layer has no VS Code imports and is
tested against temporary bare repositories and clones.

The reasoning behind the bigger choices is recorded in
[`docs/adr/`](docs/adr), and the vocabulary the code and UI share is in
[`GLOSSARY.md`](GLOSSARY.md).

## License

MIT. See `LICENSE`.
