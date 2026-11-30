# Changelog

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
