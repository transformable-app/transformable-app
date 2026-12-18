# Transformable Desktop development rules

Read `README.md` and the relevant documentation in `docs/` before implementation.

## Planning and delegation

Plan the work first. To keep costs down, delegate routine implementation tasks such as creating and editing files to Luna 6 subagents. Give each subagent a clear scope and acceptance criteria. The lead model reviews the changes and verifies the result before handoff.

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
