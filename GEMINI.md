# Gemini CLI planning and review

Use Gemini CLI for planning before substantive implementation and for review before handoff. Run it from the repository root.

## Project rules

Read `AGENTS.md` and `README.md`, then the task-specific documentation in `docs/`.
Treat `AGENTS.md` as the authoritative project policy.
Preserve unrelated changes and existing functionality.

This repository contains an Electron desktop app with a React and Vite renderer.
Keep Electron main-process, preload, SSH, and privileged operations in `desktop/`.
Keep renderer code in `src/`.
Keep credentials and privileged operations in the main process.
Validate IPC input and preserve account and server ownership boundaries.
Preserve operator approval for AI actions and mobile remote-control permissions.
Preserve dependency policy and patches in `pnpm-workspace.yaml` and `patches/`.

## Setup

Install the official CLI:

```sh
npm install --global @google/gemini-cli
gemini --version
```

Start Gemini from this repository:

```sh
gemini
```

On first use, trust this project directory at the workspace prompt. Select **Sign in with Google** and complete the browser sign-in. Keep credentials outside this repository.

The project configuration loads `AGENTS.md` and `GEMINI.md` and starts Gemini in read-only plan mode. Use the user-wide model default; do not add a project model override. Use `/memory show` to check the loaded context.

## Cost and run limits

Gemini reviews can consume paid resources. Keep requests focused, prepare the relevant context, and complete local validation before review. Combine related changes into one review. Reuse completed findings; repeat a review only after material fixes, an incomplete review, or an explicit request. Do not change model, thinking level, or spending limits without direction. If Gemini reports a spending-cap limit, stop and report the blocker.

## Planning

Before substantive implementation, ask Gemini for a plan:

```sh
gemini --approval-mode=plan --prompt 'Plan this task: <task>. Start with these reference files: <paths>. Read the project guidance and only code directly relevant to this task. Return affected files, implementation steps, access-control risks, and focused validation. Do not implement changes.'
```

Replace `<task>` with the requirements and constraints. Replace `<paths>` with the nearest relevant files, or state that no existing reference applies. Include expected behavior. Check the plan against the code and resolve material gaps before editing. Do not launch another Gemini process from inside a Gemini session. Within Gemini, use `/plan <task>` instead.

## Review

After implementation and focused validation, ask Gemini to review the task:

```sh
gemini --approval-mode=plan --prompt 'Review this task: <task>. Review only these changed files: <paths>. Validation results: <validation>. Read the project guidance and the supplied staged and unstaged diffs for those paths. Read listed untracked files directly. Inspect surrounding code or direct callers only to verify a concrete potential issue. Do not audit unrelated changes or scan the repository broadly. Report actionable bugs, regressions, access-control issues, and missing tests caused by these changes. Include severity, file, line, and reasoning. Do not edit files. State explicitly if there are no findings, and list inspection limits.'
```

Replace `<task>` with the expected behavior and `<paths>` with the explicit files changed for the task. Include relevant tests and untracked files. Replace `<validation>` with completed checks and checks not run. Supply sanitized status and diffs if plan mode cannot inspect Git. Exclude secrets and unrelated changes. For committed changes, give Gemini the exact base and head revisions and limit the diff to the changed paths.

Check each finding against the code. Fix confirmed problems within the task scope, then rerun relevant validation. Request another focused review after material fixes. Report unresolved findings and validation limits. Treat Gemini output as advice, not proof.

## Execution and troubleshooting

Run application commands in their prescribed directories. Keep headless planning and review in `--approval-mode=plan` with `--prompt`. Do not use `--yolo` or auto-edit mode for planning or review.

### Sandbox and authentication

A sandbox run can fail with exit 41 and `When using Gemini API, you must specify the GEMINI_API_KEY environment variable.` This error alone does not prove the user is logged out.

If this error occurs, request the runner's standard approval for normal host execution, then retry the same read-only command with existing CLI authentication. Do not bypass approval with another tool. Do not request an API key or change authentication settings because of this sandbox error. If host authentication also fails, report the exact error without secrets. Use the existing Google sign-in workflow when appropriate. Do not rotate keys or change authentication settings without authorization.

### Plan-mode limits

Plan mode can deny shell, script, subagent, or Git inspection. Gather only the relevant status, diff, and code in the parent runner, then provide sanitized context through stdin or the prompt. Keep context within the task scope. Do not broaden Gemini permissions to overcome tool limits. Never provide `.env` files, authentication files, token or key files, raw database rows, or credential output.

### Completion evidence

Wait for process completion and a substantive response before reporting success. For long runs, poll the existing process with the runner's documented session API and provide progress updates. Blank output or a hanging interactive session is not evidence of success. Stop a hung interactive session cleanly. Report partial review, the exact blocker, and any omitted step.

## Validation and failures

Use the validation commands required by `AGENTS.md` and task-specific documentation. Run focused tests with `node --test <test-file>` and run `pnpm build` after renderer changes. When relevant, check IPC validation, account and server isolation, credential handling, and action approvals. Report untested live SSH, device, and packaged-app behavior. Build a macOS package only when requested.

If Gemini cannot run, report the exact blocker and whether planning or review was omitted. Do not claim a step completed without a successful response.

## References

- [Official installation guide](https://geminicli.com/docs/get-started/installation/)
- [Authentication guide](https://geminicli.com/docs/get-started/authentication/)
- [Plan mode](https://geminicli.com/docs/cli/plan-mode/)
- [Configuration reference](https://geminicli.com/docs/reference/configuration/)
