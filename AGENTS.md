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

## Write docs like a person

- Use plain, specific prose. Explain why a behavior exists, not only what it
  does.
- Avoid AI boilerplate ("comprehensive", "seamless", "robust solution", "in
  today's fast-paced world"), emoji, and walls of bullet points.
- Keep tables where they genuinely help scanning (commands, settings); use short
  paragraphs elsewhere.
