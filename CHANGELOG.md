# Changelog

## 0.6.1 — 2026-12-17

- Added **Update** and **Check out** buttons to every row of the **Branches**
  table. **Update** runs the same update as the toolbar action for that branch:
  the current branch is pulled through the transparent stash, an inactive one is
  fast-forwarded. **Check out** switches to the branch with the same transparent
  stash.
- Removed the toolbar **Check out** button and the warning about marking more
  than one branch; checking out is a per-row action now.
- Clicking a branch name in the local or remote table toggles its checkbox.

## 0.6.0 — 2026-12-15

- Added a **Check out** button to the **Branches** toolbar: it switches to the
  one marked local branch. With more than one branch marked the button is
  disabled and the panel shows a warning that only one branch can be checked
  out.
- **Check out** now takes a transparent stash before switching and restores it
  on the branch switched to instead of failing on a dirty working tree. The
  row-level **Check out** on the **Remote** tab uses the same path.

## 0.5.0 — 2026-12-01

- The **Merge Mainline** confirmation now opens in the Branch Manager panel
  instead of a native VS Code dialog, so its buttons are always **Merge & push**,
  **Merge**, **Cancel**. VS Code reorders native modal buttons by platform, which
  made the requested order impossible on Linux and macOS.

## 0.4.0 — 2026-12-01

- The **Merge Mainline** confirmation declares its buttons as **Merge & push**,
  **Merge**, **Cancel**. Cancel is now passed explicitly, so VS Code does not
  append a second one.

## 0.3.0 — 2026-12-01

- **Merge Mainline** now offers a choice: **Merge** merges the mainline into the
  marked branches and leaves them local, while **Merge & push** keeps the old
  behavior. A local merge also works in a repository without a remote.

## 0.2.0 — 2026-11-30

- Added a **Remote** tab that lists branches existing only on the configured
  remote, with the same lightweight search and checkboxes as the local table.
  Marked branches can be created locally in one batch without switching the
  working tree; a row action checks one out. The selection is shared with the
  local table, so the new branches stay marked and can go straight into a
  release build.
- Removed the **Origin-only** toggle from the local table; the new tab replaces
  it and keeps the per-row remote deletion.

## 0.1.4 — 2026-11-30

- Added a POSIX `sh` installer that needs only `sh`, `curl` and VS Code. The
  README now uses it as the primary install path; the Node installer stays for
  Windows and for people who prefer it.

## 0.1.3 — 2026-11-30

- The installer example now uses a `vX.Y.Z` placeholder instead of a release
  number that goes stale.

## 0.1.2 — 2026-11-30

- The GitHub installer now uses `--no-deprecation` instead of
  `--disable-warning=DEP0169`, so it also works with VS Code 1.90 (Node 20.9).

## 0.1.1 — 2026-11-30

- Documentation now covers installation and updates through GitHub Releases
  only; local `.vsix` build/install instructions were removed.
- Added `scripts/install-from-github.mjs`: downloads the latest release,
  verifies `SHA256SUMS.txt`, and installs or updates the extension through the
  VS Code CLI.
- Added a synchronized Russian README.
- Added `AGENTS.md` with documentation and translation requirements.

## 0.1.0 — 2026-11-30

Initial release.

- Branch Manager webview: local branches with remote presence, ahead/behind,
  last commit and merged-into-mainline status; search, filters, sorting, and an
  origin-only section.
- Update inactive branches fast-forward-only without checkout.
- Pull the current branch through a transparent stash (including untracked
  files), honoring the repository's pull strategy.
- Update many branches from the remote in one run, with a diverged-branch report
  and an explicit force-update confirmation listing the commits to discard.
- Merge the mainline into many branches and push, never forcing; conflicted
  branches are aborted and skipped.
- Build a release branch from ordered sources with `merge --no-ff`, a
  `release-v<semver>` name suggestion, conflict checkpoints (Continue/Abort),
  and crash-safe resume.
- Safe multi-delete with current/mainline/worktree protection, commit counts for
  unmerged branches, and optional remote deletion.
- English UI with a complete Russian l10n bundle; theme-native webview.
