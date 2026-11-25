# Prompt for the transformable-mobile agent

Work in `/Users/nicks/Projects/transformable-mobile` only. Preserve existing functionality and uncommitted work.
Implement a directly editable SSH terminal above a separate conversation with Electron's desktop AI.
Do not edit `/Users/nicks/Projects/transformable-app`.

Read the complete host contract:
`/Users/nicks/Projects/transformable-app/docs/REMOTE_CONTROL_API.md`.
The owning implementation is `desktop/remote-control.cjs`, `desktop/remote-chat.cjs`, and `desktop/main.cjs` in that repository.
Use the implemented API below. Do not invent endpoints or send generic Electron IPC actions.

## Screen and terminal behavior

Put a real terminal emulator at the top and desktop AI chat directly below it.
Typing must occur at the terminal cursor. Do not add a separate command composer or send-command button.
Chat has its own message composer. Terminal input never enters chat automatically.

Use the existing xterm-compatible stack, or a bundled xterm.js WebView with a narrow native bridge.
Bundle emulator assets locally. Keep tokens, pins, and network requests outside the WebView.
Do not load terminal output as HTML or execute escape sequences as application actions.

Forward emulator input unchanged, including Enter `\r`, Tab `\t`, arrows such as `\u001b[A`, Backspace `\u007f`, and control keys.
Provide mobile keyboard controls for Tab, Escape, arrows, Ctrl-C, Ctrl-D, and other control combinations.
Preserve ANSI output, cursor movement, alternate-screen applications, interactive passwords, and shell prompts.
Fit the emulator after layout, rotation, and keyboard changes. Send its actual rows and columns.

Show **Fill sudo password** and **Reboot server** beside the terminal when the host advertises these actions.
A reboot can open a different terminal. Show its interactive sudo prompt without sending a password through mobile.

## Connection and compatibility

Keep existing host pairing, secure storage, certificate pinning, approved script runs, and legacy-client behavior.
Pair with the `transformable-remote-v1` bundle over LAN or Tailscale. The default port is `47832`.
Pin SHA-256 of the full DER leaf certificate before sending secrets. Check certificate dates and reject redirects or pin changes.
Store host ID, fingerprint, URL, device ID, and bearer token in platform secure storage.
Use pinned native HTTPS for JSON and SSE. Never put tokens in URLs, logs, analytics, WebView state, or general storage.

Every authenticated request uses `Authorization: Bearer <token>`.
Every JSON request uses `Content-Type: application/json`.
Success is HTTP 200. Errors have `{"error":{"message":"..."}}`.
Use opaque server keys exactly as Electron returns them.

`GET /v1/capabilities` retains `apiVersion:1` and adds:

```json
{
  "chat":true,
  "chatProtocol":{"version":1,"scope":"device-created","actions":["command","runScript"],"fileAccess":false,"scriptEditing":false,"limits":{"conversations":100,"submissions":200,"messageBytes":16384,"snapshotMessages":30,"snapshotBytes":262144,"messageSnapshotBytes":32768}},
  "terminalProtocol":{"version":2,"snapshots":true,"inputSequence":true},
  "terminalActions":{"version":1,"sudoFill":true,"reboot":true,"status":true},
  "limits":{"outputBytes":65536,"terminalInputBytes":16384,"requestsPerMinute":240,"terminalInputRequestsPerMinute":1800}
}
```

`chat` and existing `terminal` are independent device permissions. New and migrated devices have chat denied.
Hide unsupported features when additive protocol fields are absent. Keep existing supported features usable on older hosts.
`GET /v1/servers` returns permitted servers. Only Electron can change device permissions.
`GET /v1/scripts` and `/v1/runs` retain the existing approved-script API.
There is no provider-settings, credential-export, file-transfer, or script-mutation API.

## Terminal API

- `POST /v1/terminals` with `{serverKey}` returns `{terminalId,terminal,cursor}`
- `GET /v1/terminals` returns `{terminals:[summaries without data],cursor}`
- `GET /v1/terminals/:id` returns `{terminal,cursor}`
- `POST /v1/terminals/:id/input` with `{data,inputSequence}` returns `{accepted:true,nextInputSequence}`
- `POST /v1/terminals/:id/resize` with `{cols,rows}` returns `{accepted:true}`
- `DELETE /v1/terminals/:id` returns `{closed:true}`

A terminal snapshot contains:

```json
{"terminalId":"uuid","serverKey":"opaque-key","status":"open","data":"raw ANSI","outputSequence":1,"outputTruncated":false,"nextInputSequence":1,"sudoPrompt":null,"hasSudoPassword":false}
```

Exited snapshots use `status:"exited"` and can include `exitCode` and `signal`.
The host keeps four open terminals per device, its latest 16 exited terminals, and a 64 KiB UTF-8 suffix per terminal.
Both terminal permission and the selected server permission are required on every terminal request.

Serialize input requests with one request in flight per terminal. Batch typing at approximately 60 milliseconds.
Keep input below 16 KiB per request. Start `inputSequence` at the snapshot's `nextInputSequence`.
A wrong sequence returns `409` without writing. Never replay uncertain input or queued commands after reconnect.
Read the snapshot counter after a lost response. Explain that acceptance does not prove a command's outcome.
Dimensions must be integers from 2 to 500.

Open SSE before terminal creation. Buffer early events by terminal ID until the response arrives.
Seed a fresh emulator from `terminal.data`. Apply only buffered output sequences newer than its `outputSequence`.
Never append a recovery snapshot to an existing emulator buffer.
If terminal creation has an uncertain outcome, list terminals before the user chooses or creates another terminal.

## Sudo and reboot API

`GET /v1/terminals/:id/status` returns `{sudoPrompt,hasSudoPassword,rebootRequired}`.
The prompt is an opaque one-use token or JSON null. Poll at most every 15 seconds while the terminal is visible.

`POST /v1/terminals/:id/sudo` with `{prompt}` returns `{accepted:true}`.
Enable fill only with an active prompt and `hasSudoPassword:true`.
A stale prompt returns `409`. Do not retry automatically. Electron writes its saved password directly to SSH.

`POST /v1/terminals/:id/reboot` with `{idempotencyKey}` returns `{action}`.
The action contains `id,deviceId,serverKey,terminalId,idempotencyKey,createdAt,status`.
Electron requests desktop review before it opens an interactive `sudo reboot` session.
Read `GET /v1/terminal-actions/:id` or consume `terminal_action` events.
States: `awaiting_approval`, `opening`, `opened`, `denied`, `canceled`, `failed`, `outcome_unknown`.
For `opened`, fetch the `outputTerminalId` snapshot and attach the terminal UI to that ID.
An opened session does not prove a successful reboot. The session can require a sudo password.
Reuse the same key only for an exact retry. Never send a new reboot key to resolve an uncertain result.
The host retains 1,000 action records without key eviction and permits one pending reboot action per device.

## Desktop AI conversation API

- `POST /v1/conversations` with `{idempotencyKey,serverKey:null|opaqueKey,terminalId?:ownedActiveId}` returns `{conversation,cursor}`
- `GET /v1/conversations` returns `{conversations:[summaries without messages],cursor}`
- `GET /v1/conversations/:id` returns `{conversation,cursor}`
- `POST /v1/conversations/:id/messages` with `{idempotencyKey,content,terminalId?:ownedActiveId}` returns `{conversation,cursor,generationId,duplicate}`
- `POST /v1/conversations/:id/stop` with `{generationId}` returns `{conversation,cursor,generationId}`

A conversation snapshot contains:

```json
{
  "id":"uuid","title":"Mobile chat","serverKey":"opaque-key",
  "createdAt":1795500000000,"updatedAt":1795500000001,"revision":3,"terminalId":null,
  "generation":{"id":"generation-uuid","messageId":"assistant-message-uuid","status":"streaming"},
  "messages":[{"id":"message-uuid","role":"assistant","content":"Text","status":"streaming","generationId":"generation-uuid","contentTruncated":false}],
  "messagesTruncated":false
}
```

For general chats, `serverKey` is JSON null. `generation` is null before the first submission.
Generation states: `queued`, `streaming`, `awaiting_approval`, `completed`, `failed`, `canceled`, `interrupted`.
A generation can include a public `error`. Message status describes each persisted message.
`terminalId` is present only for an active, permitted association on the same server. Do not infer terminal access from chat permission.
A snapshot includes the last 30 messages, at most 32 KiB per message, and at most 256 KiB of content in total.
Show truncation and incomplete-history indicators.

Generate a create key before conversation creation and a message key before each new user message.
Keep the exact pending payload and key in protected storage until Electron resolves acceptance.
Reuse the same key for exact retries. A duplicate returns the original generation ID and never repeats model work or actions.
A changed payload with that key returns `409`.
Keys survive cancellation, permission changes, and Electron restarts. Do not submit another key after an uncertain response.

A device sees only conversations it creates. Existing desktop chats and other devices' chats are unavailable.
Mobile conversations persist in Electron's normal chat list. Desktop continuation in the same conversation remains visible to the originating device.
A server binding is immutable. Removed server permission hides its conversations and events.
A general conversation still requires chat permission.

Use Electron's configured model. Do not add mobile provider connections, API-key fields, model overrides, or history submission.
Chat can propose commands only with terminal permission and desktop review.
Script proposals need a current approved version and desktop review. Script approval does not grant a persistent shell.
File actions, script reads, script creation, and script edits remain unavailable through remote chat.
Show `awaiting_approval` and direct the user to Electron. Do not approve actions from mobile.
Cancellation must name the displayed generation. A mismatched ID returns `409` and must not cancel a newer reply.

## SSE and recovery

`GET /v1/events` uses the same pinned bearer connection.
Each record uses `event: update`, an ID `<eventEpoch>:<sequence>`, and JSON with `type`.
Resume with `Last-Event-ID` or `after`; never put the token in the URL.
The host retains 256 events and permits two streams per device. Heartbeat comments arrive every 15 seconds.
The host can disconnect slow consumers.

Handle these additive event types:

- `terminal`: `{terminalId,data,outputSequence}`; feed raw ANSI once per terminal sequence
- `terminal_exit`: `{terminalId,outputSequence,exitCode?,signal?}`; mark exited after final output
- `terminal_prompt`: `{terminalId,sudoPrompt,hasSudoPassword}`; update the fill button
- `terminal_action`: `{action}`; attach its new output terminal when opened
- `chat`: `{conversationId,conversation}`; apply only a newer conversation revision
- `chat_delta`: `{conversationId,generationId,messageId,revision,text,contentTruncated}`; replace message content with cumulative text
- `reset`: fetch current snapshots; never automatically reopen terminals or replay input
- `permissions`: fetch capabilities and permitted catalogs
- Existing `run` and `run_output`: preserve current behavior

Sequence numbers are host-wide. Gaps across different resources or devices are normal.
Track each conversation revision and terminal output sequence separately.
On reconnect, pause input, fetch capabilities and resource snapshots, then resume from the earliest snapshot cursor.
Alternatively, buffer SSE while fetching snapshots and discard events already covered by each snapshot.
If replay returns `reset`, repeat recovery. A snapshot cursor covers that resource only.
A truncated terminal snapshot cannot restore exact emulator state. Show the limitation and require an explicit replacement decision.
A `404` terminal is closed or absent after restart. Create a replacement only after explicit user action.

Network disconnects leave chat generations and terminals running. Poll conversations only when SSE is unavailable or during recovery.
Permission saves, revocation, and host disable close device terminals and streams and cancel remote chat and pending review.
Already started commands and scripts can continue. Do not automatically repeat them.
After Electron restart, unfinished chat becomes `interrupted`, unfinished reboot actions become `outcome_unknown`, and terminals are absent.
No generation or command resumes automatically.

On `401`, stop authenticated traffic and explain re-pairing. On `403`, refresh permissions and hide denied data.
On `409`, distinguish busy work, stale prompt/input sequence, and conflicting keys. Do not generate replacement keys automatically.
Observe 240 ordinary requests per IP per minute and 1,800 terminal input requests per device per minute.
The host permits one generation per conversation, eight active generations, 100 conversations per device, and 200 submissions per conversation.
Limit errors reject new work; accepted idempotency keys remain available.

## Processes API

Use the additive `capabilities.processes:{version:1,pollIntervalMs:4000}` protocol when available.
Require the existing terminal permission and a permitted configured server. Chat permission alone does not grant access.
An open terminal session is not necessary.

`GET /v1/servers/${encodeURIComponent(server.key)}/processes` returns:

```json
{"status":"connecting","sample":null}
```

Live responses use `{status:"live",sample:<existing Electron process sample including receivedAt>}`.
The exact sample schema and units are in the owning API contract's **Processes** section.
Error responses use `{status:"error",sample:null|lastGoodSample,error:"public description"}`.
Show retained samples as stale after an error. Do not infer successful recovery from a cached sample.
The complete remote Processes JSON response is limited to 2,097,152 UTF-8 bytes, including escaping and its envelope.
Oversized samples stop SSH and return HTTP 200 with `status:"error"`, `sample:null`, and a public size-limit error.
The host never silently truncates process data. Use DELETE before explicit reconnect; no native transport change is necessary.

The first GET starts that device/server's read-only collector. Poll every 4,000 milliseconds while visible and active.
Each GET renews a 15-second lease. Stop polling on pause, background, navigation, or close.
The host stops SSH when the lease expires. There are no Processes SSE events.

`DELETE /v1/servers/${encodeURIComponent(server.key)}/processes` returns `{stopped:true}` and is idempotent.
For explicit reconnect after an error, DELETE first, then resume GET polling.
Failed monitors stay errored until DELETE or host/device cleanup. Never loop automatic reconnects on an error response.
A device has four monitor slots; the host has sixteen. Failed records occupy slots until cleanup.
Handle `401`, `403`, and `409` with the existing authentication, permission, and busy-state behavior.
Keep monitors and charts separate by host, paired device, and opaque server key.
Monitor records are temporary; Electron restart clears them, and the next authorized GET starts fresh.

## Validation and delivery

Add deterministic mobile tests for direct typing, control keys, interactive prompts, resize, initial-output races, and exit handling.
Test chat denial, terminal denial with chat allowed, server denial, cross-device isolation, stream revisions, reconnect recovery, and duplicate submissions.
Test generation-specific cancellation, permission changes, revocation, restart, prompt-token expiry, and reboot action recovery.
Mock native networking, model responses, and SSH behavior. Do not execute live commands in automated tests.
Run the existing mobile test and build workflows.
Verify physical iPhone behavior over LAN and Tailscale when available. Report unavailable checks explicitly.
Report changed files, test/build results, and remaining live-device checks.
