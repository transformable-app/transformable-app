# transformable.app

Desktop workspace for servers, SSH terminals, SFTP transfers, maintenance scripts, and AI chat. Connect a transformable.app account or add local servers.

Built with Electron, React, Vite, and system OpenSSH.

Use [transformable.app](https://transformable.app) to start your own self hosted cloud.

## Features

- **Server workspace** – Add local SSH hosts or load servers from a transformable.app account.
- **Dashboard** – Open the transformable.app web dashboard inside the desktop app.
- **AI chat** – Use LM Studio or another OpenAI-compatible server, with a model selection for each chat.
- **SSH terminals** – Open multiple sessions per server, with up to four sessions in each group.
- **Files** – Browse local and remote folders, remember each server's last locations, and transfer files over SFTP.
- **Processes** – Monitor server resources and running processes over SSH.
- **Logs** – Discover server logs, open a log path, and save local recordings.
- **Scripts** – Create and edit shell scripts, or use bundled scripts for Ubuntu, Node.js, Docker, Nginx, and Laravel maintenance.
- **Database dumps** – Save MySQL SQL files or a compressed MongoDB archive on the server, then download them through **Files**.
- **Fleet Scripts** – Run scripts across local servers and saved account servers, with live output and run history.
- **Credential transfer** – Export and import SSH usernames and sudo passwords through an encrypted `.tcredentials` file.
- **Mobile remote control** – Pair Transformable Mobile through a QR code. Grant access to servers, scripts, terminals, and desktop AI chat.
- **Themes** – Select an app theme and light or dark mode.

## Screenshots

![Transformable general chat workspace](docs/transformable-chat.png)

## Quick Start

Requirements: macOS, Node.js 22 or later, pnpm, and system OpenSSH. AI chat also requires a running OpenAI-compatible server.

1. Clone the repository.
2. Install the dependencies:

   ```sh
   pnpm install
   ```

3. Start the desktop app:

   ```sh
   pnpm start
   ```

4. Select **Add local server** to save an SSH host or alias.
5. Alternatively, select **Connect transformable.app** to load your account servers.
6. Open **Terminal** to connect to the server. For a new host, verify the host key before you accept it.
7. Open a server to use **Chat**, **Terminal**, **Processes**, **Files**, **Logs**, or **Updates**.

An account is optional for local servers. SSH and SFTP require a network route from the Mac to each server.

## Workspace

### Servers

Each server has its own chats and tools.

- **Local servers** – Saved SSH hosts or aliases on this device.
- **Account servers** – Inventory from the connected Transformable account.
- **SSH connection settings** – Host or alias, optional username and port, and optional sudo password.
- **Transformable Backup** – Saved account inventory and SSH profiles for use without an active account session.

The app saves account inventory at sign-in and refresh. A backup preserves connection information, not server files or server data.

While signed out, open **Transformable Backup** to use saved account servers. Each server still requires working SSH access.

### Chat

General chats work without an attached server. Server chats can propose commands, file operations, and script actions for the selected server.

- **Model picker** – Select a model in the composer. The app saves the selection with the chat.
- **Command proposals** – Review a proposed command before the app runs it through SSH.
- **File proposals** – Approve a read, download, create, or update operation on the server.
- **Script proposals** – Review proposed script reads, additions, edits, and runs.
- **History** – Resume conversations from local JSON history.

The native approval dialog shows the full text for small file changes. A downloaded file enters model context only through an approved read.

### Terminal

Interactive SSH sessions use system OpenSSH and the app's terminal view.

The terminal shows host key verification and SSH login prompts before the connection completes.
After you accept a new host key, OpenSSH saves it in its known hosts file.
Background operations require a trusted host key and authentication without prompts.

**New session** opens another connection to the same server. Each group shows up to four sessions.

**Fill sudo in all** submits each server’s saved password only to terminals waiting at a sudo prompt. The count shows eligible sessions. **Close all** asks for confirmation before closing every open desktop terminal. Both actions include hidden groups, other servers, and Fleet runs.

### Files

The **Files** view has separate local and remote panes. Each pane has its own folder navigation and file selection.

The app remembers the last local and remote folders for each server. Account server locations stay separate for each account.

**Choose folder** opens the system folder picker for the local pane. File sizes appear in MB.

Uploads and downloads use system SFTP. The app asks for approval before an overwrite.

### Processes

The **Processes** view shows server resource use and a filterable process list. This view requires a configured SSH connection.

### Logs

The **Logs** view can scan for log files or open an explicit path. Local recordings remain available from the server's recording list.

### Scripts and Fleet Scripts

The script library includes Ubuntu preflight and upgrade scripts, plus maintenance and diagnostic scripts.

- **Ubuntu** – Update checks, routine upgrades, distribution upgrades, package repair, cache cleanup, and reboot checks.
- **Node.js** – Upgrade scripts for Node.js 22, 24, and 26.
- **Services** – Docker health, Nginx upgrade and reload, Laravel worker health and restart, and service diagnostics.
- **Databases** – MySQL dumps with one SQL file per database, and compressed MongoDB archives.
- **Diagnostics** – Disk pressure, TLS expiry, scheduled jobs, runtime security, and out-of-memory reports.

**Scripts** supports saved shell scripts. Editing a built-in Ubuntu update script creates a custom copy.

**Fleet Scripts** lists local servers and saved account servers. A run uses the selected targets and shows live terminal output.

Some scripts require preflight checks. The run review shows the script source and applicable preflight options before execution.

**Reboot with post-checks** reads the current boot ID and checks that the configured systemd units are loaded before scheduling a reboot. If sudo needs a password, enter it in the SSH terminal. Fleet runs open SSH terminals in parallel. Each server can reboot as soon as it authenticates. The run waits for every server to report a new boot ID and active services or return a failure or timeout.

Test update scripts on disposable Ubuntu hosts before use on production servers.

### Database dumps

The database scripts save files under `$HOME/database-backups` on the selected server. Each run creates a separate folder and prints its path.

- **mysql-dump-all.sh** – Requires `mysql` and `mysqldump`. The default database user is `forge`. The script prompts once for the MySQL password in the SSH terminal. It dumps databases visible to that user, excluding `information_schema`, `performance_schema`, and `sys`.
- **mongodb-dump.sh** – Requires MongoDB Database Tools (`mongodump`). The script creates `mongodb.archive.gz` for databases accessible to the configured connection.

Before a run, edit the script's connection settings for your server. MySQL supports a private option file through `defaults_file`. MongoDB supports a private YAML file through `config_file`.

For a consistent live MongoDB replica-set backup, set `use_oplog=yes`. If a consistent snapshot is required without this option, pause writes.

MySQL uses a separate InnoDB snapshot for each database. During the dump, avoid schema changes and pause writes to nontransactional tables.

After a successful run, download the files through **Files**. A failed dump retains its incomplete output with a `.partial` suffix.

## Settings

### Local chat

1. Start the LM Studio server or another OpenAI-compatible server.
2. Load a chat model.
3. Open **Settings** in Transformable.
4. If your endpoint differs, set **LM Studio API base URL**. The default is `http://127.0.0.1:1234/v1`.
5. Select or enter a model ID in **Default chat model**.
6. Click **Save settings**.

A chat's model selection takes precedence over the default model.

The default model comes from **Default chat model**, then `OPENAI_MODEL`. Without either value, the app looks for `qwen3.8-27b`, then uses the first available model.

If the server does not list models, enter its model ID in **Settings**.

| Environment variable | Purpose |
| --- | --- |
| `OPENAI_BASE_URL` | API base URL if the Settings field is blank. The default is `http://127.0.0.1:1234/v1`. A URL without a path uses `/v1`. |
| `OPENAI_MODEL` | Default model ID if **Default chat model** is blank. |
| `OPENAI_API_KEY` | Bearer token for a model server that requires authentication. |

Set these variables in the shell that starts the app.

### Credential transfer

1. Open **Settings → Export credentials** on the source device.
2. Create a transfer password with at least 12 characters.
3. Save the encrypted `.tcredentials` file.
4. Open **Settings → Import credentials** on the destination device.
5. Enter the transfer password.
6. Choose the file.
7. Review the import.

Imports add local servers and update matching connections. Other saved connections remain unchanged.

Account credentials stay linked to their original account and API instance. Sign in to that account to load its servers.

The export excludes SSH keys and account sign-in sessions.

## Access control

- **SSH and SFTP** – Use system OpenSSH, local SSH profiles, and trusted host keys.
- **AI actions** – Require approval for proposed commands, file operations, and script actions.
- **Saved sudo passwords** – Electron secure storage encrypts saved passwords. Saving requires secure storage support.
- **Remote devices** – Start without server, script, terminal, or chat permissions. The desktop controls each grant.
- **Script versions** – A changed script requires a new mobile approval before the device can run it.

## Mobile remote control

Transformable Mobile connects directly to the desktop through HTTPS over LAN, Wi-Fi, or Tailscale. The connection uses certificate pinning.

1. Open **Settings → Manage remote devices**.
2. Select the listening interface and port.
3. Click **Enable remote control**.
4. Click **Create pairing invitation**.
5. Scan the QR code in Transformable Mobile.
6. Select a reachable HTTPS address on the phone.
7. Request pairing approval from the desktop.
8. Approve the request in Transformable.
9. Select the permitted servers and script versions for the device.
10. Set terminal access and desktop AI chat permissions separately.
11. Save the device permissions.

**Copy JSON instead** provides a fallback for mobile builds without camera support.

Remote control starts disabled. The default port is `47832`. The computer must remain awake with Transformable running.

**Require desktop approval for each script run** controls confirmation for mobile runs. Disabling this option permits unattended runs of approved scripts.

Mobile cannot create, edit, or delete scripts. Approved scripts can use the desktop's saved sudo credentials.

The [remote control API contract](docs/REMOTE_CONTROL_API.md) describes pairing, permissions, endpoints, and reconnection.

## Development

| Command | Purpose |
| --- | --- |
| `pnpm install` | Install dependencies and prepare the native terminal helper. |
| `pnpm start` | Build the frontend and open Electron. |
| `pnpm dev` | Start the Vite development server. |
| `pnpm build` | Build the frontend into `dist/`. |
| `pnpm build:mac` | Build the macOS app for Apple Silicon. |
| `pnpm build:mac:release` | Build Apple Silicon DMG and ZIP files. |
| `node --test desktop/*.test.cjs src/*.test.js` | Run the automated tests. |

`pnpm dev` starts Vite only. The desktop bridge requires Electron.

To run the Electron smoke test:

```sh
pnpm build
pnpm exec electron . --smoke-test
```

The smoke test checks renderer and preload initialization. It does not test live SSH access or model responses.

## macOS Build

On Apple Silicon, build the app with:

```sh
pnpm build:mac
```

The output is `release/mac-arm64/Transformable.app`. The current build uses local ad hoc signing.

### Release builds

The [macOS release workflow](.github/workflows/release-mac.yml) builds Apple Silicon DMG and ZIP files with Node.js 22 and pnpm 10.25.0.
Each successful build saves the files as the `Transformable-mac-arm64` artifact for 30 days.

For a manual build, open **Actions → macOS release → Run workflow** in GitHub.

For a draft GitHub release:

1. Set the version in `package.json`.
2. Commit and push the change.
3. Create a matching tag, for example, `git tag v0.1.0`.
4. Push the tag with `git push origin v0.1.0`.
5. Review and publish the draft under **Releases** after the workflow succeeds.

The workflow rejects tags that do not match the version in `package.json`.
Tag builds attach the files to a draft release. A repeated run replaces assets with the same names in the existing release.
The build uses the existing ad hoc signature. Apple Developer ID signing and notarization are not configured.

For the same files locally, run `pnpm build:mac:release` on an Apple Silicon Mac.
The files appear in `release/`.

## Troubleshooting

### SSH connection fails

If **Connect to** fails, examine the terminal that runs `pnpm start` for `[ssh-terminal]` entries.

Each attempt records profile validation errors, launch errors, and the SSH exit status. The app's terminal shows SSH output.

Before retrying, verify the SSH profile and the host key with system OpenSSH.

### Local folder access is denied

1. In **Files**, click **Choose folder** in the local pane.
2. Select the folder in the system picker.
3. If macOS still blocks access, open **System Settings → Privacy & Security → Files and Folders**.
4. Enable access for Transformable, or Electron during development.
5. Try the folder again.

### Chat cannot connect

If chat cannot connect, verify that the model server runs at the configured API base URL.

If the model list is empty, load a model or enter its ID in **Default chat model**.

## Direct SSH provisioning and apps

Open a server's **Provision & apps** tab to inspect prerequisites and review server setup.
Use a clean Ubuntu 24.04 or 26.04 host with root or a user allowed to run setup through sudo.
Open Terminal first to verify the host key for the same host and port.
Under **Create server**, save an **Apps login** with the Ubuntu username and either an SSH password, an absolute private key path (with optional passphrase), or SSH agent/config authentication.
For password login, the SSH password is also used for sudo unless a different sudo password is supplied.
Key and agent logins can use passwordless sudo or a saved sudo password.
Apps login settings apply to this server and account, including background status checks and reconnects. They are separate from Terminal and Files connection settings.
Passwords are encrypted locally; saving replaces the previous Apps login and requires re-entering its passwords. Private keys remain at the selected path on this device.
Disabling password SSH requires switching Apps to working key or agent authentication first.

Setup installs Nginx, certificate renewal, Docker, and Portainer or Komodo.
Portainer uses rootless Docker with a local `forge` service user.
Komodo uses system Docker.
Previously provisioned hosts and existing Docker/Nginx installations cannot use automatic bootstrap.

Before setup, point the manager domain to the host and allow incoming HTTP and HTTPS.
The manager listens on localhost behind Nginx.
Set an admin password of at least 12 characters.
Desktop asks for approval before it starts an operation.

For app installation, supply a trusted Compose definition and environment file.
Bind proxied service ports to `127.0.0.1`.
An optional domain enables Nginx and ACME certificate setup.
A Transformable login enables library browsing and template retrieval.
Library templates can require configuration or setup hooks that Desktop does not yet provide.
Review the selected architecture and environment before installation.

Desktop encrypts saved deployment definitions and environment values through the operating system's secure storage.
The server keeps operation scripts and deployment files with restricted permissions.
Operation history survives Desktop restarts.
Select an operation to reconnect and read its remote status.
Lost launch responses do not automatically launch another operation.
Retries require a known terminal result and explicit approval.
Cancel requests stop between stages; they do not kill an active package operation.

Redeploy uses the saved Compose definition.
Remove retains named volumes and bind-mounted data.
Remote setup stages can continue while Desktop is closed.
Desktop must reconnect to observe completion.

The Apps tab uses accordions. Create server opens first.
Optional host profiles include PHP/Composer, Node tooling, MySQL, Redis, Memcached, MongoDB, Supervisor, swap, firewall, and maintenance services.
Each profile requires an explicit selection and operation approval.

Application controls include start, stop, restart, image updates, saved-version redeployment, and configuration changes.
Backups stop the stack while they capture owned named volumes and saved configuration.
Restore verifies checksums and volume identity before it replaces data.
Bind mounts, external/shared volumes, and remote databases require a separate backup policy.
Completed backups open through the existing Files view for download.

Full app-specific hooks, automatic inventory synchronization, and cloud-provider VM creation remain outside this workflow.
The generated setup scripts have automated shell checks and fake-transport tests.
Disposable Ubuntu and live manager validation remain required before production use.

The [App-server bootstrap reference](docs/provisioning/provisioning-bootstrap-reference.d) records current coverage and deferred provisioning components.
