# Specs

Write a spec here; Claude implements it. Specs themselves are gitignored (only this README and the template are tracked).

1. Copy `_template.md` to `YYYY-MM-DD-short-name.md` and fill it in. Rough is fine.
2. When it's ready, set `Status: ready` and tell Claude "implement the X spec" (or "implement the ready specs").
3. Claude asks about anything unclear (at most 3 questions), builds it with tests, commits, and sets `Status: done` with the commit hash. Choices it made go under **Notes** at the bottom of the spec.

Status values: `draft` (still writing, Claude leaves it alone), `ready`, `done`.
