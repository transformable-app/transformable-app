# Gemini CLI planning and review

Use Gemini CLI for planning before substantive implementation and for review before handoff.
Use this workflow from the repository root.

## Project rules

Read `AGENTS.md` and `README.md`, then the task-specific documentation in `docs/`.
Treat `AGENTS.md` as the authoritative project policy.
Preserve unrelated changes and existing functionality.

This repository contains an Electron desktop app with a React and Vite renderer.
The main process, preload bridge, SSH operations, and chat runtime are in `desktop/`.
The renderer is in `src/`.
Keep credentials and privileged operations in the main process.
Preserve account isolation and operator approval for chat and remote-control actions.

## Setup

Install the official CLI:

```sh
npm install --global @google/gemini-cli
gemini --version
```

Start the CLI from this directory:

```sh
gemini
```

On first use, trust this project directory at the workspace prompt.
Select **Sign in with Google** and complete the browser sign-in.
Keep credentials outside this repository.

The project configuration loads `AGENTS.md` and this `GEMINI.md` file.
It starts Gemini in read-only plan mode.
Use `/memory show` to check the loaded context.

## Planning

Before substantive implementation, ask Gemini for a plan:

```sh
gemini --approval-mode=plan --prompt 'Plan this task: <task>. Read the project guidance and relevant code. Return affected files, implementation steps, access-control risks, and focused validation. Do not implement changes.'
```

Replace `<task>` with the actual requirements and constraints.
Give Gemini the nearest reference files and the expected behavior.
Check the plan against the code before implementation.
Resolve material gaps before changes.
Do not launch another Gemini process from inside a Gemini session.
Within Gemini, use `/plan <task>` instead.

## Review

After implementation and focused validation, ask Gemini to review the changes:

```sh
gemini --approval-mode=plan --prompt 'Review the current changes. Read AGENTS.md, git status --short, git diff, and git diff --cached. Inspect relevant untracked files and surrounding code. Report actionable bugs, regressions, access-control issues, and missing tests. Include severity, file, line, and reasoning. Do not edit files. State explicitly if there are no findings.'
```

For committed changes, give Gemini the exact base and head revisions.
Check each finding against the code.
Fix confirmed problems within the task scope.
Run the relevant validation after fixes.
Request another focused review after material fixes.
Report unresolved findings and validation limits at handoff.
Treat Gemini output as advice, not proof that the code is correct.

## Execution and troubleshooting

Start Gemini from the repository root so `AGENTS.md`, `GEMINI.md`, and changed files remain inside its workspace.
Run application commands in their prescribed directories.
Keep headless planning and review in `--approval-mode=plan` with `--prompt`.

### Sandbox and authentication

On this machine, a sandbox run failed with exit 41:

```text
When using Gemini API, you must specify the GEMINI_API_KEY environment variable.
```

Approved normal host execution then succeeded with existing CLI authentication, without an API key or authentication changes.
This observation does not guarantee the same result in every environment.

If the sandbox returns this error, request the runner's standard approval for normal host execution.
With `exec_command`, retry the same command with `sandbox_permissions=require_escalated`.
Do not use another tool to bypass approval.
Do not infer logout or request an API key from this sandbox error alone.
Do not print authentication settings or secrets.
If authentication also fails on the host, use the existing interactive Google sign-in workflow as appropriate.
Do not rotate keys or change authentication settings without authorization.

### Plan-mode tool limits

Plan mode can deny shell, script, or subagent tools.
If Gemini cannot inspect status or diffs, gather the relevant context in the parent runner.
Supply sanitized status, diffs, and code through stdin or the prompt.
Keep the context within the task scope.
Do not broaden Gemini permissions to overcome these tool limits.
Never send `.env` files, authentication files, token or key files, raw database rows, or credential output.

### Completion evidence

Wait for process completion and a substantive planning or review response before reporting success.
For long runs, poll the existing process with the runner's documented API.
Give progress updates while the process runs.
Blank output or a hanging interactive session does not establish success.
If an interactive session hangs, stop it cleanly with Ctrl+C or the runner's documented cancellation method.
Report a partial review or the exact blocker and omitted step when the response is incomplete.

## Validation and failures

Use the validation commands required by `AGENTS.md` and the task-specific guide.
Check IPC validation, account isolation, credential handling, and action approvals where relevant.
Do not use `--yolo` or auto-edit mode for planning or review.
If Gemini cannot run, report the exact blocker and the omitted planning or review step.
Do not claim that Gemini completed a step without a successful response.

## References

- [Official installation guide](https://geminicli.com/docs/get-started/installation/)
- [Authentication guide](https://geminicli.com/docs/get-started/authentication/)
- [Plan mode](https://geminicli.com/docs/cli/plan-mode/)
- [Configuration reference](https://geminicli.com/docs/reference/configuration/)
