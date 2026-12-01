# Project instructions

## Documentation is part of the change

- If code, a command, a setting, behavior, a workflow, or a requirement changes,
  update `README.md` in the same change.
- Keep `README.ru.md` a synchronized Russian translation of `README.md`: the same
  sections, commands, settings, defaults, links and version references. Update
  both files together; a change in only one language is incomplete.
- Do not document local `.vsix` builds or local installation paths. End-user
  install and update instructions live in the GitHub Releases section and
  `scripts/install-from-github.mjs`; development instructions stay under
  Development.

## Versioning

- Follow Semantic Versioning (`MAJOR.MINOR.PATCH`).
- Bump **MINOR** for a new feature: anything the user could not do before, such
  as a new tab, action or dialog.
- Bump **PATCH** for small fixes and polish that add no new capability, such as
  reordering buttons, correcting a message or fixing a bug.
- Bump **MAJOR** only for incompatible changes.
- The git tag must match `package.json` (`vX.Y.Z` for `"X.Y.Z"`); the release
  workflow rejects a mismatch.

## Write docs like a person

- Use plain, specific prose. Explain why a behavior exists, not only what it
  does.
- Avoid AI boilerplate ("comprehensive", "seamless", "robust solution", "in
  today's fast-paced world"), emoji, and walls of bullet points.
- Keep tables where they genuinely help scanning (commands, settings); use short
  paragraphs elsewhere.
