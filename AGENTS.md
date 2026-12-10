# Transformable Desktop development rules

Read `README.md` and the relevant documentation in `docs/` before implementation.

## Gemini CLI

Use Gemini CLI for planning before substantive implementation and for review before handoff.
Follow [GEMINI.md](GEMINI.md) for commands, project context, and failure reporting.
Keep planning and review in read-only plan mode.

## Project conventions

- Preserve unrelated changes and existing functionality.
- Keep Electron main-process code in `desktop/` and React renderer code in `src/`.
- Keep credentials and privileged operations in the main process.
- Validate IPC input and preserve account and server ownership boundaries.
- Preserve operator approval for AI actions and mobile remote-control permissions.
- Preserve dependency policy and patches in `pnpm-workspace.yaml` and `patches/`.

## Validation

Run focused tests for the changed behavior with `node --test <test-file>`.
Run `pnpm build` after renderer changes.
Report validation limits, including untested live SSH, device, and packaged-app behavior.
Build a macOS package only when requested.
