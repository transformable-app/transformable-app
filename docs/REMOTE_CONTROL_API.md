# Electron remote control API, version 1

Transformable Mobile connects directly to the Electron host over LAN, Wi-Fi, or Tailscale.
Electron owns SSH connections, saved credentials, script definitions, permissions, and execution.
Mobile can run approved scripts, use interactive terminals, and use desktop AI chat when Electron permits each feature.
Mobile cannot create, edit, or delete scripts.

## Enable the host

1. Open **Settings → Manage remote devices** in Electron.
2. Select a listening interface and port.
3. Click **Enable remote control**.
4. Click **Create pairing invitation**.
5. In Transformable Mobile, tap **Scan QR code** and scan the desktop invitation.
   Select a reachable HTTPS address and request desktop approval.
   Use **Copy JSON instead** for mobile builds without camera support.
6. Approve the pairing request in Electron.
7. Open the paired device and select its permitted servers and script versions.
8. Select whether runs and AI actions require desktop approval.
9. Allow or deny terminal access separately.
10. Allow or deny desktop AI chat separately.
11. Save the device permissions.

Remote control is disabled on a new installation. The default port is `47832`.
The **All IPv4 interfaces** option includes LAN and Tailscale interfaces.
A specific interface restricts the listener to that IPv4 address.
This release uses direct HTTPS connections with certificate pinning. It does not configure Tailscale Serve or Funnel.
The desktop computer must remain awake with Electron running.
The host firewall must permit the selected port from the intended network.

## HTTPS trust and credentials

Electron creates a persistent self-signed HTTPS certificate with system OpenSSL on macOS.
The pairing bundle contains its fingerprint. No private key leaves Electron.
The fingerprint is the SHA-256 hash of the complete leaf certificate in DER format, encoded as lowercase hexadecimal.
It is not an SPKI fingerprint.

The native mobile HTTPS client must compare the certificate fingerprint before sending an invitation, claim secret, or device token.
The exact pin permits the self-signed certificate and its IP address URL.
The mobile client must also check certificate validity dates.
The client must reject redirects and certificate changes.
It must never disable certificate verification globally or silently accept a replacement fingerprint.
An ordinary JavaScript `fetch` can reject this certificate. Use a native networking adapter that supports this explicit trust policy.

Store the device token, host identity, selected HTTPS URL, and fingerprint in the platform secure storage.
Use the same pinned connection for JSON requests and event streams.
Do not put tokens in URLs, analytics, logs, or general application storage.
The Electron host stores only the token hash.

## Pairing

The QR code and copied bundle contain the same JSON. Desktop generates the QR code locally without an external service.
The mobile scanner validates the bundle before it displays address selection. Scanning alone does not submit a pairing request.
The desktop hides expired QR codes. JSON copy remains available for older mobile builds.
Camera scanning requires an updated native mobile build.

The bundle has this shape:

```json
{
  "protocol": "transformable-remote-v1",
  "hostId": "host-uuid",
  "fingerprint": "64-lowercase-hex-characters",
  "urls": ["https://192.168.1.20:47832", "https://100.100.10.20:47832"],
  "invitation": "single-use-secret",
  "expiresAt": 1795395900000
}
```

The user selects a reachable URL from the bundle. IPv4 LAN and Tailscale addresses use the same API.
An invitation expires after five minutes and becomes invalid when one device submits a pairing request.
Creating another invitation replaces the previous invitation.
The following pairing routes do not use a device bearer token.

`POST /v1/pair`

```json
{"invitation":"single-use-secret","name":"Nick’s iPhone"}
```

The response contains `requestId`, `claimSecret`, `status: "pending"`, and `expiresAt`.
Keep the claim secret in memory and poll every two seconds:

`POST /v1/pair/claim`

```json
{"requestId":"request-uuid","claimSecret":"claim-secret"}
```

Before desktop approval, the response is `{"status":"pending"}`.
Desktop rejection returns `{"status":"denied"}`.
Approval returns:

```json
{"status":"approved","deviceId":"device-uuid","token":"device-token","hostId":"host-uuid"}
```

The approved token can be claimed once. The claim expires five minutes after the pairing request.
If token delivery is lost, pair again and revoke the unused device entry in Electron.
New devices have no server or script permissions. Terminal and chat access start denied. Existing device records migrate with chat denied.
Disabling remote control clears invitations and unclaimed pairings.

## Authenticated requests

All other routes require `Authorization: Bearer <token>`.
JSON request bodies require `Content-Type: application/json`.
Successful JSON responses use HTTP `200`, including accepted asynchronous run requests.
Errors use `{"error":{"message":"Description"}}`.
Browser `Origin` requests are rejected. This API serves native clients.

| HTTP status | Meaning |
| --- | --- |
| 400 | Invalid fields or malformed JSON |
| 401 | Missing, invalid, or revoked device token |
| 403 | Denied permission, stale script approval, or invalid pairing secret |
| 404 | Unknown route, run, or owned terminal |
| 409 | Busy server, unavailable connection, conflicting retry, or active run that cannot be stopped |
| 413 | Request body exceeds 64 KiB |
| 415 | JSON request requires the correct content type |
| 429 | Request, pairing, or event-stream limit |
| 500 | Desktop processing or persistence error |

## Capabilities and catalog

`GET /v1/capabilities`

The response contains `apiVersion: 1`, `hostId`, `deviceId`, `name`, `terminal`, `requireApproval`, and `scriptEditing: false`.
It also contains `eventEpoch`, `events: "sse"`, `scriptExecution: "one-server-per-request"`, and output/input limits.
After connecting, compare `hostId` with the stored host identity.

`GET /v1/servers` returns `{"servers":[...]}`.

Each server contains `key`, `serverId`, `owner`, `title`, `group`, and `configured`.
Only permitted servers appear. A server with `configured: false` requires SSH setup in Electron.
Treat `key` as opaque. It identifies a local server or an account/server combination.
Do not rebuild keys from display names or numeric server IDs.

`GET /v1/scripts` returns `{"scripts":[...]}`.

Each script contains `key`, `id`, `owner`, `group`, `name`, and `version`.
Only approved current versions appear. Script source is not returned.
The catalog includes saved scripts, `ubuntu-preflight.sh`, and `ubuntu-upgrade.sh`.
Filter scripts by `script.owner === server.owner` after the user selects a server.
Shared scripts can have separate keys for different accounts.
The `version` binds the script ID, revision, name, and source.
When a script changes in Electron, its previous approval cannot start the new version.

There are no remote script mutation routes or generic Electron IPC routes.
There are no remote account-login, credential-export, device-permission, or file-transfer routes.
Chat cannot read files or script source, transfer files, or create or edit scripts. Mobile action review displays the proposed script source.

## Script runs

`POST /v1/runs`

```json
{
  "serverKey": "opaque-server-key",
  "scriptKey": "opaque-script-key",
  "version": "approved-version-hash",
  "idempotencyKey": "client-generated-uuid"
}
```

The response is `{"run":{...}}`. Each request targets one server.
For a multi-server selection, send one request per server with separate idempotency keys.
Do not send script source or a command. Electron resolves its own approved script.
Reuse the same idempotency key for retries of the exact same request.
A different payload with an existing key returns `409`.
Keys remain available while their runs remain in history. Electron retains active runs and approximately 100 finished runs.
Do not retry old operations after their history expires.

The run object contains:

- `id`, `deviceId`, and `deviceName`
- `serverKey`, `scriptKey`, and `version`
- `idempotencyKey` and `createdAt`
- `status`, optional `phase`, and optional `finishedAt`
- `output`, containing the latest 64 KiB of UTF-8 terminal output
- Optional `result`, containing `status` and `output`

Run statuses are `queued`, `awaiting_approval`, `running`, `completed`, `blocked`, `failed`, `denied`, `canceled`, and `outcome_unknown`.
`completed` means a zero script exit, a verified reboot, or a successful Ubuntu upgrade.
An upgrade that requires a reboot also has status `completed` and result status `Reboot required`.
Result details explain other outcomes.
Read the final result after receiving a terminal run status.

`GET /v1/runs` returns `{"runs":[...]}` for the current device.
`GET /v1/runs/:id` returns `{"run":{...}}` for an owned, permitted run.
Removed server permissions or script approvals also block access to the corresponding run output.
Clients cannot inspect another device's runs.

`POST /v1/runs/:id/stop` cancels a queued request or pending desktop approval.
An active script returns `409` and continues. Disconnecting or revoking the client does not interrupt active package operations.
After an Electron restart, interrupted active runs become `outcome_unknown`. They never restart automatically.

Electron reuses the existing script runner and enforces required preflight.
Mobile runs also use the script's optional preflight when available.
Existing desktop batches and mobile scripts cannot overlap. A server also rejects overlapping saved-script runs across desktop and mobile.
Each device can request approved scripts while terminal access remains denied.
Mobile script shells close after the script finishes.

`ubuntu-upgrade.sh` uses the same package recipe as the desktop upgrade workflow.
Each request runs required Ubuntu preflight before any package changes.
The upgrade reports progress through `phase` and streams its terminal output through the existing run events.
Its result status is `Succeeded`, `Reboot required`, `Blocked`, `Failed`, or `Outcome unknown`.
`Blocked` maps to run status `blocked`. `Outcome unknown` maps to `outcome_unknown`.
The upgrade does not reboot the server automatically.
An approved remote chat can also request this script through `runScript`, with explicit action approval and required preflight.

Approved script execution can use the server's existing saved sudo password inside Electron.
If saved sudo authentication is unavailable, the desktop operator can answer the prompt in the script terminal.
Mobile never receives the saved password. Interactive terminals have a separate, permission-gated sudo-fill endpoint described below.

## Interactive terminals

A terminal emulator sends input directly from its cursor. No command composer is necessary.
Electron preserves raw ANSI output and does not parse input into commands.

`POST /v1/terminals` with `{"serverKey":"opaque-server-key"}` returns:

```json
{"terminalId":"uuid","terminal":{"terminalId":"uuid","serverKey":"opaque-server-key","status":"open","data":"","outputSequence":0,"outputTruncated":false,"nextInputSequence":1,"sudoPrompt":null,"hasSudoPassword":false},"cursor":"epoch:sequence"}
```

Both terminal permission and server permission are required.
A device can own four open terminals. Electron also retains its latest 16 exited terminals.
A terminal is independent of a saved-script run. Ownership exists before SSH starts.
The create snapshot includes any output or exit that occurs before the response.

`GET /v1/terminals` returns `{"terminals":[<terminal summaries without data>],"cursor":"epoch:sequence"}`.
`GET /v1/terminals/:id` returns `{"terminal":<snapshot>,"cursor":"epoch:sequence"}`.
Snapshots contain the latest 64 KiB of UTF-8 raw output, its `outputSequence`, and its current state.
`status` is `open` or `exited`. Exited snapshots can include `exitCode` and `signal`.
`outputTruncated` indicates that the buffer lost earlier bytes. A truncated buffer cannot restore exact emulator state.
Output snapshots contain no commands to replay.

`POST /v1/terminals/:id/input` with `{"data":"ls\r","inputSequence":1}` writes input.
The response is `{"accepted":true,"nextInputSequence":2}`.
Input is limited to 16 KiB per request. Empty input is valid.
Send UTF-8 text and terminal control sequences unchanged: Enter `\r`, Tab `\t`, Backspace `\u007f`, arrows such as `\u001b[A`, Ctrl-C `\u0003`.
Serialize input requests with one request in flight per terminal. Batch keystrokes within the byte limit, for example every 60 milliseconds.
Optional `inputSequence` starts at 1. A sequence other than `nextInputSequence` returns `409` without writing.
Legacy clients can omit the sequence. Every accepted input request advances the counter.
Do not resend input after an uncertain response. Read the snapshot counter and ask the user to inspect the terminal.
The counter detects accepted input; it cannot prove the remote command outcome.

`POST /v1/terminals/:id/resize` with `{"cols":90,"rows":24}` resizes the PTY and returns `{"accepted":true}`.
Both dimensions must be integers from 2 to 500. Resize after fitting the emulator and after rotation or keyboard changes.
`DELETE /v1/terminals/:id` closes the terminal and returns `{"closed":true}`.
Only the owning device can read, write, resize, inspect, or close a permitted terminal.
Input and resize on an exited terminal return `409`. Deleted or restarted terminal IDs return `404`.

Open SSE before creating a terminal. Buffer early events by terminal ID until the create response arrives.
Seed the emulator from the create snapshot. Apply buffered output only when its `outputSequence` exceeds the snapshot sequence.
For each terminal, discard duplicate output sequences. Host-wide SSE sequence gaps are normal.
An input request never creates a terminal. A reconnect never reopens a terminal or repeats a command.

### Terminal buttons

`capabilities.terminalActions` advertises `{version:1,sudoFill:true,reboot:true,status:true}` on this Electron host.
Each action requires terminal permission, the permitted server, and ownership of the active terminal.
Chat permission grants none of these actions.

`GET /v1/terminals/:id/status` returns:

```json
{"sudoPrompt":"opaque-one-use-token","hasSudoPassword":true,"rebootRequired":false}
```

`sudoPrompt` is actually JSON `null` when no prompt is active.
`rebootRequired` comes from Electron's existing SSH status check. Poll status at most every 15 seconds while visible.
Status failures do not imply that a reboot is necessary.

`POST /v1/terminals/:id/sudo` with `{"prompt":"opaque-one-use-token"}` returns `{"accepted":true}`.
Electron fills its saved sudo password through the existing terminal handler. The password never enters an API response.
Enable **Fill sudo password** only when `hasSudoPassword` is true and `sudoPrompt` is non-null.
A stale, consumed, or missing prompt returns `409`. Typing or new terminal output can invalidate the prompt.
Do not retry a fill automatically. The token belongs only to that terminal's active prompt.

`POST /v1/terminals/:id/reboot` with `{"idempotencyKey":"uuid"}` returns `{"action":<action>}`.
Electron requests desktop review before it opens a new interactive `sudo reboot` session.
The initial action contains `id`, `deviceId`, `serverKey`, `terminalId`, `idempotencyKey`, `createdAt`, and `status:"awaiting_approval"`.
`GET /v1/terminal-actions/:id` returns `{"action":<action>}` for the owning, permitted device.
Action states are `awaiting_approval`, `opening`, `opened`, `denied`, `canceled`, `failed`, and `outcome_unknown`.
An `opened` action also contains `outputTerminalId`. Attach the emulator to that terminal and fetch its snapshot.
An opened SSH session does not prove that the server rebooted. The new session can require an interactive sudo password.
Retries with the same key and terminal return the existing action. A different terminal with that key returns `409`.
Read the action by ID after a disconnect. Never create another reboot request to resolve an uncertain result.
Electron retains up to 1,000 action records without key eviction. A full history rejects new actions with `409`.
A device can have one pending reboot action. Permission changes cancel pending review.
After restart, unfinished actions become `outcome_unknown`; terminals do not survive restart.

## Live events and reconnects

`GET /v1/events` opens an authenticated SSE stream.
Each SSE record uses `event: update`. Its JSON `data.type` identifies the application event.
Its SSE `id` is `<eventEpoch>:<sequence>`.
Sequence numbers are host-wide, so gaps between device events are normal.
The host sends heartbeat comments every 15 seconds.

| JSON `type` | Fields and behavior |
| --- | --- |
| `reset` | Re-fetch capabilities, catalog, runs, conversation snapshots, and terminal snapshots. Never automatically reopen terminals or replay input. |
| `permissions` | Re-fetch capabilities and the permitted catalog. |
| `run` | `run` metadata changed. Output and `result.output` are omitted. Fetch the run for its current output or final result. |
| `run_output` | Append `data` to the output for `runId`. |
| `terminal` | `terminalId`, raw ANSI `data`, and per-terminal `outputSequence`. |
| `terminal_exit` | `terminalId`, `outputSequence`, and `exitCode`/`signal` when available. Final output precedes exit. |
| `terminal_prompt` | `terminalId`, `sudoPrompt` (opaque token or null), `hasSudoPassword`. Stale prompt events are not replayed. |
| `terminal_action` | `action` reboot metadata. Read its `outputTerminalId` snapshot when opened. |
| `chat` | `conversationId`, bounded `conversation` snapshot, including generation status and public error. |
| `chat_delta` | `conversationId`, `generationId`, `messageId`, `revision`, `text`, `contentTruncated`. Replace that message content; do not append. |

Reconnect with `Last-Event-ID: <last-id>` or the `after=<last-id>` query parameter.
Do not put the device token in the query string.
The host retains the latest 256 events. Missing or expired cursors produce a `reset` event.
There are at most two event streams per device.
Slow consumers are disconnected and must reconnect.
When SSE is unavailable, poll owned runs every two seconds. Interactive terminal use requires a working event stream.
A network disconnect leaves chat generations and terminals running. It does not repeat input or start another generation.
Every replay rechecks current device, server, conversation, script, and terminal permissions.
Saving permissions closes device terminals and SSE, cancels remote chat generations, and cancels pending reviews.
Revocation and disabling remote control do the same. Running scripts can finish; commands already sent cannot be undone.

### Snapshot recovery

A snapshot response has `cursor:"<eventEpoch>:<sequence>"`, captured with that snapshot.
Keep per-conversation `revision` and per-terminal `outputSequence` alongside the global SSE cursor.
A snapshot cursor is a recovery boundary for that resource, not proof that other resources are current.

1. Pause terminal input after a disconnect.
2. Re-fetch capabilities and permitted catalogs.
3. Fetch each known conversation and terminal snapshot.
4. Reconnect SSE from the earliest snapshot cursor, or buffer SSE while you fetch snapshots.
5. Ignore conversation revisions and terminal output sequences already present in their snapshots.
6. If replay returns `reset`, repeat snapshot recovery.
7. If a terminal snapshot is truncated, show incomplete history and request an explicit user decision before any replacement.
8. If a terminal ID returns `404`, mark it closed. Create a replacement only after an explicit user action.
9. Resume input only after the current terminal snapshot and live SSE agree.

A complete terminal snapshot can seed a fresh emulator. Do not append the snapshot to an existing emulator.
A lost terminal-create response has an uncertain outcome. List owned terminals before the user chooses a terminal or creates another.

## Limits and verification

The host accepts up to 240 ordinary requests per source IP per minute and 64 concurrent HTTPS connections.
Authenticated terminal input has a separate allowance of 1,800 requests per device per minute.
Invalid input authentication uses the ordinary IP allowance. Capabilities expose both request limits.
It permits up to 16 active remote run requests and 32 paired devices.
Request bodies, retained run output, and retained result output are each limited to 64 KiB.
State, certificate, and private-key files remain in the Electron user-data `remote-control` directory.
Remote state is separate from existing desktop state.

The automated checks cover real localhost HTTPS pairing, grants, revocation, script-version changes, ownership, output, event replay, persistence, and runner integration.
Script and SSH execution use test doubles. A physical phone, LAN, and Tailscale connection still require end-to-end verification.


## Desktop AI conversations

`GET /v1/capabilities` adds `chat` (the device permission) and:

```json
{"chatProtocol":{"version":1,"scope":"device-created","actions":["command","runScript"],"fileAccess":false,"scriptEditing":false,"limits":{"conversations":100,"submissions":200,"messageBytes":16384,"snapshotMessages":30,"snapshotBytes":262144,"messageSnapshotBytes":32768}},"terminalProtocol":{"version":2,"snapshots":true,"inputSequence":true}}
```

These fields are additive. `apiVersion` stays 1. Clients without `chatProtocol` must hide chat.
New and migrated devices have `chat:false`. Only Electron's **Manage remote devices** can change this permission.
The protocol advertises supported actions, not permission to execute them.
Model settings, provider URLs, provider credentials, server credentials, and account settings stay inside Electron.
Mobile cannot select a provider, override a model, supply chat history, or change a system prompt.

### Access and persistence

A device can access only conversations that it creates through this API.
Devices cannot access desktop-created chats or another device's conversations, even on the same server.
Conversation IDs and opaque server keys do not grant access by themselves.
A server conversation has one immutable permitted `serverKey`. General conversations use `serverKey:null`.
Removed server permission hides that server's conversations and events. General chats still require chat permission.
Restoring the same permission restores access to retained history; it never resumes a stopped generation.

Mobile conversations use the existing Electron `state.chats` store and appear in the desktop chat list.
Electron reuses its chat engine, model settings, cancellation, proposal parsing, and action-review UI.
Desktop users can continue these conversations. Later desktop replies in the same conversation are visible to its originating device.
Desktop continuation uses the operator's desktop authority. It does not transfer that authority to mobile requests.
The desktop can hide a mobile conversation without deleting its durable request keys or mobile history.
Other desktop chats remain private. Changing devices or pairing again does not transfer access to prior conversations.

### Routes and request shapes

`POST /v1/conversations`

```json
{"idempotencyKey":"create-uuid","serverKey":"opaque-server-key","terminalId":"optional-owned-active-terminal-id"}
```

For a general chat, send JSON `null` or omit `serverKey`.
A terminal association requires independent terminal permission, ownership, and the exact same server key.
The response is `{"conversation":<snapshot>,"cursor":"epoch:sequence"}`.
A retry with the same create key, server, and initial terminal returns the same conversation.
Reusing that key with different fields returns `409`.

`GET /v1/conversations` returns `{"conversations":[<summaries without messages>],"cursor":"epoch:sequence"}`.
`GET /v1/conversations/:id` returns `{"conversation":<snapshot>,"cursor":"epoch:sequence"}`.
All routes recheck current device and server permission. Unknown or foreign IDs return `404`.
Chat denial or removed server permission returns `403`; revoked devices receive `401`.

`POST /v1/conversations/:id/messages`

```json
{"idempotencyKey":"message-uuid","content":"Explain this SSH error","terminalId":"optional-owned-active-terminal-id"}
```

The response contains `conversation`, `cursor`, `generationId`, and `duplicate`.
Electron persists the user message, assistant placeholder, and key before it contacts the model.
The key is scoped to this conversation. A retry of identical content and terminal returns the original generation ID.
A different payload with the same key returns `409`. A duplicate never starts model work or repeats an action.
Its receipt can name an older generation while the returned snapshot describes the current generation.
Keys survive disconnects, completion, cancellation, permission changes, and Electron restarts.
Keep the exact pending request and key until Electron resolves the submission. Do not invent another key after an uncertain response.

`POST /v1/conversations/:id/stop` with `{"generationId":"generation-uuid"}` returns `conversation`, `generationId`, and `cursor`.
Only that conversation's matching generation can stop. A mismatched generation returns `409` and does nothing.
Stopping an already completed matching generation returns its current snapshot.
Cancellation aborts model streaming and pending review. It cannot undo an action that already started.
An active saved-script shell can finish safely after cancellation. A new message can remain busy until the old executor settles.
Direct terminal input and terminal close remain separate operations.

### Narrow conversation snapshot

```json
{
  "id":"uuid","title":"Mobile chat","serverKey":"opaque-key",
  "createdAt":1795500000000,"updatedAt":1795500000001,"revision":3,"terminalId":null,
  "generation":{"id":"generation-uuid","messageId":"assistant-message-uuid","status":"streaming"},
  "messages":[
    {"id":"user-message-uuid","role":"user","content":"Hello","status":"completed","contentTruncated":false},
    {"id":"assistant-message-uuid","role":"assistant","content":"Hello","status":"streaming","generationId":"generation-uuid","contentTruncated":false}
  ],
  "messagesTruncated":false
}
```

`generation` is null before the first message. Its optional `error` contains a public error description.
Generation states are `queued`, `streaming`, `awaiting_approval`, `completed`, `failed`, `canceled`, and `interrupted`.
Messages have `queued`, `streaming`, `completed`, `failed`, `canceled`, or `interrupted` status.
The most recent generation remains in the snapshot after completion.
Snapshots exclude provider settings, model credentials, account identifiers, internal request ledgers, replay metadata, and internal action fields.
`terminalId` appears only while its terminal association remains permitted and active. Terminal output is never injected into model context automatically.
Snapshots retain the latest 30 messages, at most 32 KiB per message, and at most 256 KiB of content in total.
Content is a UTF-8 suffix when truncated. Flags describe omitted content; there is no full-history export route.
`chat_delta.text` is the latest assistant content suffix, capped at 32 KiB. Replace the message text and compare `revision`.
Errors and final status arrive through `chat` events. Fetch the snapshot after reconnect or when status is uncertain.

### Action rules and lifecycle

Mobile chat can propose commands and approved saved-script runs. Every proposal requires explicit approval.
When `requireApproval` is true, Electron requests desktop review. Otherwise, the requesting phone reviews the action.
Commands require separate terminal permission on the attached server, even for status shortcuts.
A custom command can open a new owned terminal. Its ID arrives through the conversation association and terminal snapshots.
Saved-script runs require a current approved script version for that device and server account.
Script approval does not grant an interactive shell. Preflight and existing runner concurrency checks still apply.
Permission checks occur before review, after review, after preflight, and before execution.
File actions, script reads, script creation, and script edits are denied even if the model proposes them.
General chats cannot execute server actions. Chat permission alone grants conversation access only.

Network disconnects do not cancel generations. Reconnect with the same token, cursor, and request key.
Permission saves, revocation, and host disable cancel remote generations and pending review.
Already launched commands and scripts can continue. Inspect the server before another operation after an uncertain result.
An Electron restart marks unfinished persisted generations `interrupted` and preserves partial text and all accepted message keys.
The host never resumes a generation, automatically repeats commands, or reopens terminals after restart.

A conversation accepts one active generation. The host permits eight active chat generations in total.
Each device can create 100 conversations. Each conversation accepts 200 new message submissions, including desktop continuations.
These limits reject new work with `409`; they do not evict accepted idempotency keys.
Only JSON fields defined for each route have an effect. No route accepts generic IPC actions.

### Mobile AI action approvals

Hosts advertise `chatProtocol.approvals:true` when they support mobile action review.
Pending generations include `approvalLocation:"mobile"` and an `approval` with `id`, `action`, `title`, `source`, and `target`.
The source contains the full command or script for review. Provider settings and saved SSH credentials stay in Electron.

`POST /v1/conversations/:id/approval` accepts `{ generationId, approvalId, accepted }`.
The host checks conversation ownership, current device permissions, and the pending approval before it accepts a decision.
Each approval permits one decision. Stale decisions return `409`. The client never submits command source in a decision.
Stop, revocation, and restart invalidate pending approvals. Reconnecting restores the pending review without executing the action.
Desktop-created generations still use desktop review. Older hosts retain their existing desktop review behavior.

## Processes

`GET /v1/capabilities` adds `"processes":{"version":1,"pollIntervalMs":4000}` when the host supports process monitoring.
This field advertises protocol support. Access still requires `terminal:true` and the permitted, configured server's opaque key.
Chat permission and approved-script access alone do not grant Processes access. An open interactive terminal is not required.

`GET /v1/servers/:encodedServerKey/processes`

Encode the complete opaque server key with `encodeURIComponent(server.key)` as one path segment.
Do not construct a key from an account ID or server ID. Malformed percent encoding returns `400`.
The first GET starts a read-only SSH monitor using Electron's existing process collector.
Repeated GET requests reuse that device/server monitor and renew its 15-second lease.
Poll every 4,000 milliseconds while the screen is active. Processes polling uses the ordinary API request allowance.

The response is HTTP 200 with one of these shapes:

```json
{"status":"connecting","sample":null}
```

```json
{
  "status":"live",
  "sample":{
    "cpu":12.5,"cores":4,"memory":[1048576,4194304],"swap":[0,2097152],
    "load":[0.1,0.2,0.3],"uptime":3600,"receivedAt":1795500000000,
    "processes":[{"pid":123,"started":456,"user":"www-data","state":"S","cpu":2.5,"rss":2048,"memory":0.05,"command":"php-fpm"}]
  }
}
```

```json
{"status":"error","sample":null,"error":"The process monitor stopped. Reconnect to try again."}
```

`sample` uses the desktop collector's existing schema, including `receivedAt` in Electron epoch milliseconds.
`cpu` is overall CPU percent; it can be null before a second reading.
`memory` and `swap` are `[used,total]` in KiB. `load` contains the 1-, 5-, and 15-minute averages.
`uptime` is seconds. Process `rss` is KiB; process `memory` and `cpu` are percentages.
Per-process CPU can be null initially or exceed 100 on multiple cores.
`pid` and `started` together identify a process instance. Treat `started` as an opaque Linux start counter.
The monitor uses the saved SSH account's existing visibility. It does not request sudo or modify server processes.
The server requires Python 3 and Linux `/proc`, as the desktop collector does.

The complete Processes JSON response is limited to 2 MiB (2,097,152 UTF-8 bytes), including JSON escaping and the response envelope.
A response at the limit is accepted. An oversized sample stops SSH and returns HTTP 200 with:

```json
{"status":"error","sample":null,"error":"The process response exceeds the 2 MiB limit. Reconnect to try again."}
```

The host rejects the whole oversized sample. It never silently truncates process rows or command text.
This limit also covers error responses with retained samples. An error envelope that exceeds the limit clears its sample.
The desktop collector keeps its existing frame limit. Only remote Processes responses use this smaller limit.
An oversized response remains errored until DELETE, like other monitor errors.

An error response can retain the last good sample. Show that sample as stale.
SSH connection changes clear the sample and stop its collector. Raw SSH errors and local credential paths are not returned.
A failed monitor stays errored without reconnecting while the current host session continues, even when its lease expires.
It accepts no later samples. Use DELETE for explicit recovery.

`DELETE /v1/servers/:encodedServerKey/processes` returns `{"stopped":true}`.
DELETE stops only the requesting device's monitor for that server. Repeated DELETE requests are idempotent.
The next GET starts a fresh collector. It cannot restart another device's monitor or the desktop Processes view.
GET and DELETE both recheck device, terminal, server, and connection authorization.
The host also rechecks permission before accepting collector updates and validates the SSH profile before returning live data.
Missing or revoked tokens return `401`; denied terminal/server access returns `403`; unavailable connections return `409`.

When polls stop, the lease expires after 15 seconds and Electron closes the SSH monitor.
Pause, background, navigation, and screen close must stop mobile polling. DELETE can release resources immediately.
Saving device permissions, revoking a device, disabling the host, or shutting down Electron closes the corresponding monitors.
Monitor records and samples are temporary. They are not persisted or replayed through SSE.
After Electron restarts, the first authorized GET starts a new monitor.
Each device can retain four monitor records; the host can retain sixteen in total.
Failed records count toward these limits until DELETE or device cleanup. A full monitor pool returns `409`.
