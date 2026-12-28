# Proton Pass

Use Proton Pass from a Pi Roam session: sign in with restricted Viewer and Editor agents, authenticate SSH, manage keys, generate or store logins and submit a saved login once to a trusted interactive socket. The [Pi TUI version](../../pi/proton-pass/README.md) shares the protocol and CLI bridge; this version runs in Pi Roam's server and shows its private prompts in the owner's browser.

## Setup

Install the repository root as a Pi Roam plugin source, not a single folder. The plugin uses the **official Proton Pass CLI** with agent tokens, `--share-id` and `--socket-path`, plus OpenSSH. The CLI is discovered in `~/.local/bin`, `/opt/homebrew/bin` (macOS), `/usr/local/bin` or `/usr/bin`. Linux and macOS are supported.

Roam ships Node, so the bridge script runs on the Pi's own runtime. On Linux use a private `/run/user/<uid>`; remembering a token uses Secret Service (`secret-tool`), and copying a public key uses `wl-copy`. On macOS the plugin uses Keychain and `pbcopy`; macOS may ask to allow keychain access.

Create `proton-pass.json` in **this Pi's data folder** (run `pi-roam paths` to see its `data` row). Make it owner-only (`chmod 600`), not a symlink. Do not put this file in a project, Git, chat or a tool argument. Both fields are required. Replace the vault with the exact name of a dedicated vault:

```json
{"vault":"AI Agent","pins":[]}
```

From an authorized owner environment **outside Pi**, create a restricted Viewer agent named `pi-proton-pass`:

```sh
pass-cli agent create pi-proton-pass --expiration 1m --vault 'AI Agent'
```

Give it no other vault, folder or item grants. Never paste the output, token or account password into chat or command arguments. Ask Pi to sign in to Proton Pass. A private panel appears above the session's message field **only for the signed-in owner**. Enter **only the agent token** there. Choose a one-time sign-in or explicitly remember the validated token in the desktop credential store. A remembered token can renew the temporary session until it expires or is revoked.

### Separate Editor authorization

Create a second scoped agent named `pi-proton-pass-create` with **Editor** access to only the same dedicated vault. The plugin checks the agent identity, single grant, configured vault and role before using it, and refuses Personal, full-account sessions and role mismatches.

Ask Pi to authorize the Editor, or let the first requested write open its prompt. **Session only** is the default; tick **Remember in the desktop keyring** to store the validated Editor token separately from the Viewer. A missing or expired session can be renewed from its remembered token. Replace expired tokens through the issuer, then ask Pi to forget the affected role before signing in again.

| Request | Action | Effect |
| --- | --- | --- |
| Sign in to the Viewer / Editor | `login` / `editor_login` | Authorize just that role |
| End the Viewer / Editor session | `viewer_logout` / `editor_logout` | Retain any saved token for future renewal |
| Forget the Viewer / Editor credential | `forget_viewer` / `forget_editor` | End that session and clear that role's OS entry |
| Sign out (legacy) | `logout` | Same as forgetting Viewer; it does not clear Editor |

Ending Viewer access disconnects SSH. Ending Editor access leaves Viewer and SSH alone. While an SSH connection is active the session's worker stays alive, so ending the session (or the Pi's server reloading or stopping) signs out both CLI sessions; remembered tokens stay. Without a connection, an idle worker may stop without touching any remembered token. Local logout does not revoke a Proton grant.

## Using the tool

The main conversation's agent calls `proton_pass` directly or from Code Mode. It accepts an `action`, public metadata for `generate_login` or `use_login`, or, for `ssh` and `forget_host`, an optional `destination` (`user@host[:port]` or `host[:port]`). It never accepts a password, token or remote command. There is no plaintext lookup or general-purpose injection API. Results carry only fixed status text and, while connected, a local OpenSSH profile path.

- **“Check disk usage on user@server.example.test:22.”** The agent combines the username, host and port from the conversation. If only a host is known, Pi shows matching saved accounts or asks for the missing username. Omit the destination to choose locally. This opens a foreground OpenSSH master with `-N -T`, not a shell. The temporary Proton agent stops as soon as authentication finishes.
- **“Am I connected?”** Check the connection or vault session without logging in. Repeated requests for the same destination reuse the connection. Pi will not silently switch accounts.
- **“Disconnect SSH.”** Close the SSH master without logging out of Proton Pass. The connection lives on this Pi's server while the session exists — the session's worker stays alive while connected — and ending the session tears it down.
- **“Forget the saved SSH host server.example.test.”** Select one matching account to remove. This does not disconnect it or remove a key.
- Ask Pi to sign in, test signing, copy a public key or create a key. Tokens and new key labels are entered in the owner's panel, not chat.

The plugin does not change `~/.ssh/config`, load keys into your desktop SSH agent or return vault item contents.

### Private browser prompts

On Linux and macOS, token entry, item forms, choices, inputs and login approvals open in a panel joined above the message field of the session showing the request. Only the Pi's **owner** is admitted to this panel; other people in a shared session cannot see or answer it, and there is no chat fallback. No Zenity, AppleScript or external form is used; the OS may still ask to unlock its own credential store.

- **Review:** check the vault, login and any destination or generation policy. Cancel is offered first; press **Authorize** to confirm. If the panel does not fit, scroll it. Hidden content cannot be approved.
- **Forms:** the title, optional labels, masked password/API key fields and note text are entered in the browser. **Enter** submits, **Esc** cancels. The Editor remember checkbox is off by default.
- **Choice or input:** pick an option or type the requested public value; **Esc** cancels. A select waits 90 seconds and a review or form 180 seconds, like the Pi TUI.
- **Cancel:** sends cancellation and stops the operation. Never retry an uncertain operation automatically. The panel and pending prompt disappear when answered, cancelled, timed out or the session ends.
- Form values travel from the browser to the server over the authenticated session connection and then to the bridge over its inherited private pipe. They are never stored in the transcript, dialog state, a tool result or a model request. Manually entered data still passes through the Pi server process and your browser. JavaScript strings cannot be reliably erased. Generated passwords stay inside the bridge during creation.

### Generate a password without handling it

Ask “Generate and store a login for the backup service as ops.” The agent calls `generate_login` with **public metadata only**:

```json
{"action":"generate_login","title":"Backup service","username":"ops","website":"https://example.test/","policy":{"length":32,"symbols":true}}
```

Title and username are required. The optional public website accepts HTTP(S) without userinfo, query or fragment. Optional policy keys are `length` (16–128, default 32) and `lowercase`, `uppercase`, `digits`, `symbols` (all default true). Every enabled class occurs at least once; policies with less than 96 bits of unconstrained search space are refused. The bridge uses Node crypto random integers and unbiased rejection sampling. Passwords are never tool parameters, CLI arguments, environment variables, approval text or tool results.

The bridge checks active titles across types, refuses ambiguous or duplicate titles and serializes local creation. It passes a new login to Proton over private stdin and verifies the stored item, username and password before success. There is **no overwrite or plaintext retrieval tool**. Concurrent writes from other machines cannot be prevented by a local lock; uncertain results are not retried. A stale `pi-proton-pass-generate.lock` directory in the per-user runtime directory blocks new generation after a hard crash until cleared.

### Use a saved API key once

Ask Pi to **check access using a saved API key**. The only tool input is `{"action":"use_api_key"}`. No SSH, MCP, Editor or arbitrary request interface is involved. The owner picks a profile privately, then reviews its vault, exact item title, service and full GET URL. Selection alone is not consent. Cancel if the binding or recipient is unexpected. Only after approval does the bridge recheck the scoped Viewer, resolve the item and make one HTTPS request. No redirects or automatic retries.

**Off by default.** Add only the desired entries in `apiKeys` to your existing private `proton-pass.json`, preserving `vault` and `pins`. The following is an example, not a file to install as-is. Use only non-sensitive labels here, **never a key value**.

```json
{
  "vault": "AI Agent",
  "pins": [],
  "apiKeys": [
    {"name":"home", "title":"Home console key", "service":"unifi-console", "origin":"https://console.example.test"},
    {"name":"sites", "title":"Site Manager key", "service":"unifi-cloud"},
    {"name":"account", "title":"GitHub read token", "service":"github"}
  ]
}
```

- Bind a separate least-privilege token per service. Use a unique active **login with empty username**, key in its password field (the `save_secret` format). Named logins, notes, custom fields and ambiguous matches are not supported. Use an ASCII title, starting with a letter or digit, up to 127 characters (letters, digits, spaces, `.`, `_`, `@`, `:`, `-`). The CLI must report an empty username. Use simple lowercase profile names; no more than 32 profiles. Titles and aliases are labels, not secrets.
- `unifi-console` uses the explicitly trusted **console** HTTPS origin (not the AP) and `/proxy/network/integration/v1/sites?limit=1`. Specify a lowercase canonical origin with no path, trailing slash or default port. The origin is a trusted recipient, **not automatically limited to LAN hosts**. Node must trust the TLS certificate and hostname; there is no insecure mode. `unifi-cloud` uses `https://api.ui.com/v1/sites?pageSize=1`. Both use `X-API-Key` and return only whether a site is visible. `github` uses `GET https://api.github.com/user` with a bearer token and reports only whether the authenticated user response was recognized.
- The service receives the key. Read-only describes these requests, not the underlying token's privileges. Protect the vault and configuration from other writers. The model cannot select an item or destination, and gets no key, URLs, response body or raw diagnostics from this tool. Application secrets exist temporarily in the isolated process; this does not defend against a compromised host or recipient.
- Remove a profile to stop future selections; cancel any pending approval too. Removal does not delete the vault item or revoke the provider token. For uncertain results check the provider privately. Do not retry automatically.

### Identify the exact Proton Pass item type

Ask to identify the type of one configured API profile (`{"action":"identify_api_item"}`). Select the profile and approve the metadata-only check privately. The tool does not accept a title, key or destination. The scoped Viewer makes a single active-item list request after approval. No `item view`, `--show-secrets`, login filter, provider request or automatic follow-up. Neither selection nor type identification grants permission to use a key.

Only an unambiguous exact match yields a type from the CLI's [ItemSummary.item_type](https://github.com/ProtonPass/pass-cli/blob/main/pass-cli/src/commands/item/list.rs): `login`, `note`, `alias`, `credit_card`, `identity`, `ssh_key`, `wifi` or `custom`. A custom item is reported as `custom`, not its template name or field labels. Missing or unsupported type metadata returns a fixed unknown status; the plugin never guesses from a title or discloses arbitrary CLI text. This check does not validate any key.

### Diagnose an API profile without using the key

Ask for a **vault-only API profile diagnosis** (`{"action":"diagnose_api_key"}`). Select one configured profile and approve the separate diagnostic prompt. No title, destination, credentials or other arguments are accepted. This requires the scoped Viewer, not SSH or the Editor.

The bridge uses the Proton Pass CLI to check the selected item. It reports the first blocking condition: incomplete lookup, missing or ambiguous title, spelling mismatch, login filter failure, unsupported type, unreadable or nonempty username, unreadable or empty password field, unsupported format, or a changed item. In particular, a CLI error reading the username is **not** interpreted as an empty username. Only an eligible login reaches the password check, inside the bridge. No field contents, item lists, lengths or CLI diagnostics go to the agent.

The CLI may contact Proton Pass. The API provider is **not** contacted. A successful diagnosis does not establish that the credential is valid or grant permission for a later API request. `use_api_key` requires its own explicit request and approval.

### Use an existing login once

Ask Pi to sign in to a trusted interactive service on the **already selected SSH account**:

```json
{"action":"use_login","title":"Example service","username":"demo","loginHost":"node-7","socketPath":"/run/demo/terminal.sock"}
```

Review the SSH account, remote socket, expected login host, vault, exact item title and username in the browser panel. Each approval is for one submission. The item must be a unique active login with the exact username in the dedicated Viewer vault, and the live SSH master must still be the selected one.

- **Trust the receiver, not just the prompt.** The server needs `/usr/bin/socat` and an exclusive, trusted Unix stream socket. A malicious host or socket can imitate prompts, read or record the password. Never use a shared or recorded terminal. A persistent service can remain signed in after the private channel closes; log out there when finished.
- The service must accept a quiet English `hostname login: ` prompt, echo the username, show `Password: ` and support Ctrl-U. The bridge checks for unexpected echo with a disposable character and Ctrl-U before sending one printable ASCII password (up to 256 characters). Banners, extra challenges and unexpected output stop the exchange.
- Only a fixed status returns. **Submitted does not mean authenticated.** The private channel closes without reading a shell prompt or executing another command. If cancelled or uncertain, check the service privately and do not retry automatically.

### Save a new item

Ask Pi to **save a login**, **store an API key** or **create a secure note**. Do not include values in your request. The tool takes only the action; it cannot retrieve or update existing items.

- `save_login`: title, optional username or email, optional HTTP(S) website and a masked password.
- `save_secret`: title and a masked single-line secret, stored in the password field of a login without username or website.
- `save_note`: title and note text. Multiline note text is entered in the note field.

These actions and SSH key creation use the dedicated Editor session. The panel opens only after the vault and Editor grant are verified. Cancelling stops the operation. The bridge sends the item template to the CLI over stdin, never via command argument, environment variable or template file. Only a fixed status returns to Pi. Check Proton Pass after an uncertain result; repeating the request could create a duplicate.

**Vault permissions still apply.** The configured Viewer and other vault members may read new items outside this plugin. The private form keeps values out of the model, not out of reach of other processes running as your OS user.

### Remembered destinations and the SSH profile

Only successful connections are remembered, most recent first, in `ssh-hosts.json` in this Pi's data folder (owner-only, mode 0600). If absent, a valid private `proton-pass-hosts.json` is migrated on first use. The file holds up to 128 account addresses, including nonstandard ports. It is not a trust store: connecting still requires local account selection and normal SSH checks.

While connected, the tool result includes the private OpenSSH profile path: `ssh -F <profile> session`. External OpenSSH clients that support `Include`/connection sharing can reuse the active master through it; clients that create their own transport do not inherit it. **Selecting a destination authorizes full SSH access as that account for the session**, not just a set of commands. Use a least-privilege account and disconnect when finished.

### Optional host policies

DNS names and IPv4 addresses are accepted, not SSH aliases from configuration files. SSH ignores user profiles, prohibits forwarding and requires a **previously verified** host key. Without a matching rule the system OpenSSH trust files apply. Each rule pins the selected **client key** by fingerprint and checks the **server key** against a separate file inside `~/.ssh`.

```json
{
  "vault": "AI Agent",
  "pins": [{
    "hosts": ["server.example.test", "192.0.2.1"],
    "port": 22,
    "alias": "server.example.test",
    "knownHosts": "known_hosts_example",
    "fingerprint": "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  }]
}
```

`HostKeyAlgorithms` and `KexAlgorithms` may be specified per rule as comma-separated OpenSSH algorithm names. A mismatched port, missing pinned identity, invalid configuration or unsupported algorithm stops the operation instead of retrying with weaker settings.

## Boundaries and differences from Pi TUI

The TypeScript bridge runs in a separate Node process per call with a minimal environment. Only `pass-cli login` receives a token in its environment. Separate randomized Viewer and Editor sessions, a short-lived agent socket and a private OpenSSH control socket are kept under the user runtime directory. The private key remains under CLI control. Vault metadata checks cannot prove the absence of individual item grants; use a dedicated OS account for stronger isolation. This plugin does not constrain other agents' tools.

Roam keeps `proton-pass.json` and `ssh-hosts.json` in this Pi's data folder rather than `~/.pi/agent`, and its prompts belong to the session's owner page rather than a terminal. The Pi TUI-only `harness:proton-pass:ssh` event has no consumer here; the returned OpenSSH profile path is the reusable connection. Everything else — actions, statuses, prompts, scopes and the bridge protocol — follows the Pi TUI plugin.

Run `npm run check -- roam` and the Roam tests from the repository root. Offline tests use synthetic inputs and simulated streams; they never access a real vault, keychain, display or SSH server.
