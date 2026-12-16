# Git Branch Manager

VS Code extension for batch git branch work: updating inactive branches, merging the mainline into several branches, building release branches, and managing branches in one panel.

## Language

**Mainline**:
The branch that features are merged into and releases are cut from; resolved as `<remote>/HEAD`, then `<remote>/main`, then `<remote>/master` for the configured remote, and overridable per repository.
_Avoid_: master, main, trunk, base branch

**Current branch**:
The branch checked out in the repository's working tree.
_Avoid_: active branch

**Inactive branch**:
A local branch that is not the **Current branch**; it is updated without checkout.
_Avoid_: non-active branch, sleeping branch

**Origin counterpart**:
The remote-tracking ref `<remote>/<name>` corresponding to a local branch; its existence answers "does origin have this branch".
_Avoid_: remote branch, origin presence, tracking branch

**Origin-only branch**:
An **Origin counterpart** without a corresponding local branch; it can be turned into a local tracking branch or deleted on the remote.
_Avoid_: remote-only branch, orphan branch

**Remote view**:
The **Branch Manager** tab that lists **Origin-only branches** and hosts **Create locally** and **Check out**.
_Avoid_: origin-only section, remote branches tab

**Create locally**:
Creating a local tracking branch for an **Origin-only branch** without switching the working tree; it runs as a **Batch operation** over **Marked branches**.
_Avoid_: checkout, pull, fetch branch

**Check out**:
Switching the working tree to a local branch from its row in the **Branch Manager**, or to an **Origin-only branch** from its row in the **Remote view** with its local tracking branch created first when there is none; only one branch is checked out at a time, because the working tree has one **Current branch**. Local changes travel through a **Transparent stash** and are restored on the branch switched to.
_Avoid_: switch branch, get branch

**Upstream**:
The configured tracking relationship of a local branch; it may be absent even when an **Origin counterpart** exists.
_Avoid_: tracking branch

**Fetch**:
Updating remote-tracking refs only; it never changes local branches.
_Avoid_: sync, refresh

**Update**:
Fast-forwarding an **Inactive branch** to its **Origin counterpart** without checkout; the **Current branch** is updated with **Pull** through a **Transparent stash**.
_Avoid_: pull, sync

**Pull**:
Integrating the **Origin counterpart** into the **Current branch** using the user's configured git strategy.
_Avoid_: update, sync

**Transparent stash**:
A single automatic `stash -u` taken before an operation and restored when it finishes, announced to the user: on the branch that produced it, except **Check out**, which restores it on the branch switched to.
_Avoid_: auto-stash, hidden stash

**Dirty tree**:
A working tree or index with uncommitted changes, including untracked files.

**Batch operation**:
One user action applied sequentially to a set of **Marked branches**.

**Marked branches**:
Branches selected with checkboxes in the **Branch Manager**. The local table and the **Remote view** share one selection by branch name, so a branch marked as **Origin-only** stays marked after **Create locally**.
_Avoid_: selected branches, checked branches, tagged branches

**Branch Manager**:
The webview panel that lists branches and hosts every **Batch operation**.

**Release build**:
Creating a **Release branch** by sequential `merge --no-ff` of **Marked branches**, in user-defined order, onto the **Mainline** base.

**Release branch**:
The branch produced by a **Release build**, named by the user following `release-v<major>.<minor>.<patch>` (e.g. `release-v2.4.38`); not pushed automatically.
_Avoid_: release, RC branch

**Merged into mainline**:
A branch whose tip is an ancestor of the **Mainline** tip; the safety criterion for deleting it.

**Force update**:
Overwriting a local branch tip with its **Origin counterpart**, discarding local-only commits; requires explicit confirmation.
_Avoid_: force pull, hard reset

**Conflict checkpoint**:
A paused **Batch operation** whose merge conflict is left in the working tree with Continue and Abort actions.

**Batch report**:
The per-branch outcome of a **Batch operation**, shown in the **Branch Manager** and written to the output channel.
