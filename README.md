# transformable.app

Run on macOS with Node.js 22 or later and pnpm.

```sh
pnpm install
pnpm start
```

On Apple Silicon, run `pnpm build:mac` to build the locally signed app at
`release/mac-arm64/Transformable.app`.

Use **Add local server** to save an SSH host or alias on this device. Use **Connect transformable.app** to load your account servers. The app saves the latest signed-in account’s list when you sign in or refresh it. While signed out, open **Transformable Backup** to use those servers with their SSH profiles. Trust the host key in OpenSSH before connecting. Test batch updates on disposable Ubuntu hosts first.

To copy saved SSH usernames and sudo passwords to another device, open **Settings → Export credentials**. Create a transfer password with at least 12 characters, then save the encrypted `.tcredentials` file. On the other device, open **Settings → Import credentials**, enter the transfer password, choose the file, and review the import. Imports add local servers and update matching connections. Other saved connections stay unchanged. Account credentials stay linked to their original account and API instance. Sign in to that account to load its servers. SSH keys and account sign-in sessions are not included.

If **Connect to** fails, look for `[ssh-terminal]` lines in the terminal where you ran `pnpm start`. Each attempt logs profile validation or launch errors and the SSH process exit status. SSH output appears in the app's terminal. Use **New session** to open another SSH connection to the same server. Each group shows up to four sessions.

## Local chat

Start the LM Studio server and load a chat model. The app uses `http://127.0.0.1:1234/v1` by default. [LM Studio API documentation](https://lmstudio.ai/docs/developer/openai-compat)

To use a different server, enter its **LM Studio API base URL** in **Settings**. Click **Save settings**.

If the field is blank, the app uses `OPENAI_BASE_URL` or the default URL.

Use the model picker in the composer to select a model for each chat. The app saves the selection with the chat.

In **Settings**, select or enter a model ID in **Default chat model**. The app uses this default for chats without a model selection.

If **Default chat model** is blank, the app checks `OPENAI_MODEL` for a model ID. If neither setting supplies a model ID, the app looks for `qwen3.8-27b` in the list from the API. If that model is absent, the app uses the first model in the list.

| Environment variable | Purpose |
| --- | --- |
| `OPENAI_BASE_URL` | API base URL when the field in Settings is blank. A URL with no path uses `/v1`. |
| `OPENAI_MODEL` | Default model ID when **Default chat model** is blank. |
| `OPENAI_API_KEY` | Bearer token for local servers that require authentication. |

Set these variables in the shell that runs `pnpm start`. If the server does not list models, enter its chat model ID in **Settings**.

```sh
pnpm build
pnpm exec electron . --smoke-test
```

This preview uses local JSON history, multiple terminal sessions per project, and system OpenSSH for SSH and SFTP. The native approval dialog previews full text for small file changes. The app sends a downloaded file to the model only through an approved read. Review [the plan](PLAN.md) for the remaining production requirements.

## Mobile remote control

Open **Settings → Manage remote devices** to enable the HTTPS API and create a pairing invitation.
After pairing, select each device's permitted servers and script versions. Allow or deny terminal access separately.
Keep **Require desktop approval for each script run** enabled for local confirmation, or disable it for approved unattended runs.
Mobile cannot create, edit, or delete scripts. Changed scripts require approval again.

The API uses direct HTTPS with certificate pinning over LAN, Wi-Fi, or Tailscale.
The default port is `47832`. Remote control starts disabled.
The computer must stay awake with Transformable running. Approved scripts can use existing saved sudo credentials inside Electron.

Read [the API contract](docs/REMOTE_CONTROL_API.md) for pairing, permissions, endpoints, and reconnect behavior.
Use [the mobile-agent prompt](docs/TRANSFORMABLE_MOBILE_AGENT_PROMPT.md) to implement the phone client.
