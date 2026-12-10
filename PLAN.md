# transformable.app plan

Build a local Electron app with a chat workspace organized by server. Each server in a Transformable account becomes a project with chats, a manual SSH terminal, an SFTP browser, and update history. The first operational workflow installs Ubuntu package updates across a selected group and monitors each SSH session live. Chat uses a local OpenAI-compatible API.

Start on macOS with system OpenSSH and existing local keys. The app runs locally. Inventory and sign-in still require access to Transformable, and SSH and SFTP require a route from the Mac to the server.

## Transformable integration

| Existing interface | Desktop use |
| --- | --- |
| `POST /api/login` | Exchange the existing account credentials for a bearer token. Check the deployed login requirements, token expiry, and revocation in the first integration spike. |
| `POST /api/servers/index` with `projection: mobile` | Page through the account-owned inventory. Read server ID, name, address, recorded Ubuntu version, and available update summaries. |
| `GET /api/servers/update-status?server_id=…` | Optional saved report for a configured server. Show the source and check time alongside the desktop result. |
| `POST /api/servers/commands` with `run-system-updates` | The existing web UI uses this backend queue. The desktop update action uses local SSH, with the result recorded in the desktop run history. |

The Electron main process calls the API over verified HTTPS. It keeps the bearer token in memory or the macOS Keychain for a remembered session. The server list uses an explicit field allowlist. The full server projection adds a container API credential, which the desktop inventory does not require.

The desktop stores one local SSH profile per API origin, account, and server ID. The API address is a setup hint. The operator selects a local OpenSSH alias or supplies a host, port, and login user. A profile can use the local SSH agent, an existing identity file, and a user-configured jump host. The app stores the alias or identity path. OpenSSH handles the private key.

The operator verifies the first host fingerprint against a trusted source. SSH and SFTP both require a known host key. A changed fingerprint or target blocks the connection until the operator reviews it. Before a new batch, the app refreshes the selected inventory records and resolves their local profiles. A missing record, account change, or changed address requires review before the app starts new work on that server.

Local results remain available in the desktop history. The existing backend summary continues to reflect its own check time. Backend writeback and shared maintenance locks are separate API work if fleet-wide coordination becomes a requirement.

## Chat-first desktop layout

Use Transformable's Lato type, orange primary actions, light and dark themes, collapsible sidebar, sortable tables, and confirmation dialogs. Port the presentation components and tokens to React. The desktop does not need the Next.js server runtime.

| Area | Main interaction |
| --- | --- |
| **Project sidebar** | Search servers and expand a server project to find its chats. Use **New chat** in a project to start a conversation for that server. A top-level **New chat** opens general chat. |
| **Chat workspace** | Open the last chat or start a new one in the selected project. Show the server name and SSH connection state in the header. Choose an available local model in the composer. Review command and file proposals in the conversation. |
| **Server tools** | Open **Terminal**, **Files**, or **Updates** from the project header. Use a split-screen **Files** view and keep terminal sessions open while navigating. **Updates** shows the backend report time and the latest desktop result. |
| **Fleet updates** | Open a shared view from the sidebar. Filter and select servers, approve a batch, and see each host's current phase, elapsed time, and output. Pin two or more logs side by side. |

Create projects from the inventory and key them by API origin, account, and server ID. A rename preserves project history. A server removed from inventory keeps its local history and loses live actions. Reopening the app restores the last selected project and chat. On first launch, the workspace opens in general chat.

Use text and icons for status. Keep logs selectable and searchable, with auto-scroll that the operator can pause. The run table shows each host's phase and counts completed hosts.

## First release workflow

1. Open **Fleet updates** from the sidebar and select the servers.
2. Run preflight for the selection. The app checks SSH access, Ubuntu version, update privileges, available disk space, package-manager health, and any pending reboot.
3. Review the eligible hosts, blocked hosts, update steps, and concurrency limit. Approve the batch with its fixed list of targets and its versioned recipe.
4. Run one canary host first. If its post-check passes, the queue starts the remaining hosts with a default limit of three active update sessions.
5. Monitor the live output and the result for each host. Open the logs for hosts that need attention.

The first recipe refreshes package indexes, checks the proposed changes, and installs routine Ubuntu package upgrades. It reports held packages, remaining updates, and reboot requirements. Start with Ubuntu LTS releases verified in disposable test servers. The SSH probe determines eligibility from the live OS.

The routine recipe uses the package manager's native locking and a bounded lock wait. It leaves package repair, removals, `full-upgrade`, and reboot to separately approved actions. If the package manager is busy, the package database needs repair, or the host already requires a reboot, the app marks that host **Blocked**. The current backend recipe includes forceful repair steps and is a reference for behavior only. [Ubuntu `apt-get` manual](https://manpages.ubuntu.com/manpages/jammy/man8/apt-get.8.html)

Use a tested noninteractive privilege path for the update recipe. An SSH key proves login access. Update privileges are a separate preflight check. The app uses the account's existing authorized privilege path and reports missing access before queueing an update.

### Queue, stop, and recovery

- The scheduler allows one update per host fingerprint and serializes claims across app windows. This also catches two inventory records that point to the same host.
- The run view shows **Queued**, **Preflight**, **Refreshing indexes**, **Installing**, and **Verifying**. It records **Succeeded**, **Reboot required**, **Blocked**, **Failed**, **Canceled**, or **Outcome unknown** with a reason.
- A failed or uncertain canary pauses the queue. A later failure pauses new starts and leaves active hosts visible. **Stop starting updates** cancels queued hosts and lets active package operations finish.
- If a connection drops during a package operation, the app marks the outcome unknown unless it has a recorded final result. On restart, the app applies the same rule to an interrupted run. It never restarts that update automatically. A separate **Recheck** action inspects package-manager health, pending packages, and reboot status. The operator reviews the result before approving another attempt.
- The first release persists run history, output, and the last known phase in SQLite. Live monitoring depends on the desktop connection. Reattaching to a running update after a disconnect requires a later host-side runner with a durable run ID and log.
- The app coordinates work within this installation. Other desktops, external management tools, and unattended upgrades can still act on the same host. Native package locks protect individual package operations. They do not provide a shared reservation for the full workflow.

## SSH and SFTP

Use system OpenSSH for the first release so the app can use the operator's SSH agent, host aliases, and known hosts. The first spike tests these from the packaged macOS app, including agent access when the operator opens the app from Finder. Resolve targets from local profiles and pass process arguments without invoking a local shell. Keep agent forwarding, SSH tunnels, and connection sharing disabled for managed sessions. [OpenSSH client settings](https://man.openbsd.org/ssh_config)

The operator's terminal uses xterm.js with a PTY for interactive SSH. Batch updates use a separate noninteractive channel. The process supervisor captures stdout, stderr, exit status, and disconnects. It streams bounded log chunks and stores sequence numbers so the UI can resume from the last event it saw.

Use an SFTP protocol adapter over the same OpenSSH transport policy. Prove directory listing, path encoding, cancellation, and progress in the transport spike. Start with browse, download, and upload. An upload shows the resolved destination and asks before replacing an existing file. Stage uploads under a temporary name. If the server lacks the required rename behavior, report that limit before starting a transfer. Protect a file that appears at the destination during the transfer unless the operator approved replacement.

### Split-screen Files view

The attached screenshot is the layout reference. The **Local** pane on the left shows files on the Mac. The **Remote** pane on the right shows files on the project server. Local favorites are available from the local pane. The project sidebar remains the place to switch servers. The panes start at equal width and share a resizable divider. The view uses Transformable's light and dark themes.

Each pane has its own breadcrumb, file selection, and scroll position. Both panes show sortable **Name**, **Size**, and **Date modified** columns. The remote header shows the server name, SSH user, and connection state. If the remote connection drops, the local pane remains usable. The remote pane shows the disconnect and offers **Reconnect**.

Drag files between panes or select **Upload →** or **← Download**. The other pane's open folder is the destination. Each transfer records its source and destination at queue time, so later navigation cannot redirect it. A shared queue below the panes shows progress, completion, errors, and **Cancel**. The transfer dialog identifies the full destination path before an overwrite.

## Assistant chat

The operator can ask general questions, resume a conversation, or stop a streamed response. A project chat binds command and file proposals to its server. Switching projects opens another chat with its own context and approval history. **Ask Assistant** from a server tool or update run opens a chat in that server project. The operator previews any server details, terminal output, or file content before sharing them. A general chat can continue in a server project when the operator chooses a server and reviews the context to carry over.

Electron connects to the local OpenAI-compatible API configured through environment variables. The app lists available models in the composer and saves the selected model with each chat. The app manages chat history and streams replies from the local endpoint.

### Command approvals

Local models use the command approval flow. Electron owns SSH access and the execution decision.

1. The main process stores an immutable proposal. It binds the exact command to the account, server, verified host key, SSH user, working directory, and privilege level.
2. A main-process-owned dialog shows those details and the model's stated reason as plain text. The operator can **Approve once**, **Edit**, or **Deny**. An edit creates a new proposal for review.
3. The main process takes the approval decision from the dialog result. It checks the bound target again and consumes the single-use approval before opening a fresh noninteractive SSH command channel.
4. The app records the decision and the command result. A timeout, retry, changed target, or follow-up command requires another approval.

The approval applies to each model-proposed command, including read-only commands. The first release supports one executable with structured arguments per request. It has no model tools for shell scripts, command chains, PTY input, local shell access, or backend mutations. Executables that evaluate code, read instructions from a file, or start another shell are outside the model command catalog. Keep the catalog small enough to review each executable and its supported arguments.

Treat model text, file contents, terminal output, and filenames as untrusted data. Only structured tool requests can enter the approval flow. A manual terminal accepts only operator input. The batch confirmation covers the exact targets and built-in recipe steps shown in the dialog.

### Remote file approvals

Local models can request the following SFTP actions on the selected server. The operator can approve any file path that the selected SSH account has permission to access. The app uses the account's existing filesystem permissions.

| Action | What the operator approves |
| --- | --- |
| **Read in chat** | The resolved remote path, file or byte range, and the local model that will receive the contents. The app can download the bytes into temporary storage for this operation. |
| **Download to Mac** | The resolved remote path and a local destination chosen by the operator. Sharing the downloaded content with the model requires explicit approval, which the dialog can offer with the download. |
| **Create remote file** | The resolved remote path and the exact proposed content. If the destination already exists, the app requires an update proposal. |
| **Update remote file** | The resolved remote path and a diff against the current version. For a binary replacement, show the old and new sizes and checksums. If the operator edits the proposal, the app shows the revised change and asks again. |

Each approval binds the action to the account, server, host key, SSH user, resolved paths, and approved content or sharing destination. Electron runs the operation through the SFTP adapter and shows transfer progress in the shared queue. The model receives the result and only the file content the operator approved for sharing. A retry or a change to the path, content, or recipient requires a fresh approval.

For an update, Electron uses a previously approved snapshot or asks permission to fetch the current version for the diff. It checks for a changed destination or symlink target before committing the replacement. If it detects a change, it presents a new proposal for approval. The app stages the replacement in the same remote directory and uses atomic rename where supported. It preserves required ownership and permissions or reports that it cannot apply the update. With SFTP, a concurrent writer can still change the file between the version check and rename.

## Electron structure

| Component | Responsibility |
| --- | --- |
| **Main process** | API authentication, local SSH profiles, process supervisor, batch scheduler, SFTP adapter, local model API client, approval state, and SQLite history. |
| **Preload bridge** | Typed methods for specific actions and progress subscriptions. The main process validates each caller and request. |
| **Renderer** | Packaged React UI, terminal and log views, and operator actions. Use sandboxing, context isolation, a restrictive content policy, and Node integration disabled. |

The main process owns the local model API connection and the execution decision. The app stores approval history and batch logs on the device with bounded retention and explicit export. It keeps API tokens, SSH secrets, and terminal input out of logs. [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security/)

## Build order and acceptance

| Milestone | Acceptance |
| --- | --- |
| **1. Inventory and transport spike** | A packaged app signs in to a test account, reads all inventory pages, and resolves two local profiles. It reaches one direct host and one jump host. Both SSH and SFTP reject an unexpected key. |
| **2. Batch update MVP** | On disposable Ubuntu hosts, a canary gates a bounded batch. Logs stream for several hosts at once. Busy package manager, missing privileges, reboot required, connection loss, and app restart each produce the expected state. Duplicate hosts do not start duplicate updates. |
| **3. Operator workspace** | Each inventory server appears as one project. Switching projects opens the correct chat and server tools. Terminal and SFTP sessions stay active during navigation. Both file panes navigate independently. Drag-and-drop and keyboard actions transfer files in either direction. Navigation after queueing keeps the original destination. Canceling a transfer or rejecting an overwrite preserves the destination file. |
| **4. Assistant chat and approvals** | Local models stream general chat without a server. The app resumes chats and stops active replies. Each chat saves its model selection. A model can propose a command for the server bound to the project chat. Switching projects cannot change a pending proposal’s target. Denial, expiry, edits, replay, renderer reload, and instructions embedded in output cannot cause unapproved execution. |
| **5. Assistant file access** | Local models can request a read, download, create, or update on a test server. Denial leaves the files untouched. Download alone shares zero file bytes with the model. A changed destination requires a new approval. Tests cover denied permissions, changed symlinks, interrupted transfers, and preservation of permissions on replacement. |

## Source references

- Frontend inventory and UI. [Server listing](../transformable-frontend/src/features/servers/components/server-listing.tsx), [sidebar](../transformable-frontend/src/components/layout/app-sidebar.tsx), [theme](../transformable-frontend/src/app/globals.css), [type](../transformable-frontend/src/app/layout.tsx), [update confirmation](../transformable-frontend/src/features/servers/updates/run-updates-confirmation.tsx)
- Frontend API calls. [Sign-in](../transformable-frontend/src/lib/auth.config.ts), [update API client](../transformable-frontend/src/features/servers/updates/api.ts)
- Backend inventory and updates. [Server controller](../transformable-backend/pyrocms/addons/shared/threetwentynine/servers-module/src/Http/Controller/Api/ServersController.php), [update controller](../transformable-backend/pyrocms/addons/shared/threetwentynine/servers-module/src/Http/Controller/Api/ServerUpdatesController.php), [Backend update script](../transformable-backend/pyrocms/addons/shared/threetwentynine/servers-module/resources/scripts/run-system-updates.sh)
