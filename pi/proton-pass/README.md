# Proton Pass for Pi

Use SSH keys, generate or use logins and save items with **one dedicated vault** from the local Pi TUI. The plugin does not change `~/.ssh/config`, load keys into your desktop SSH agent or return the contents of vault items. It does not need Python.

## Setup

Install the catalog or `pi install ./pi/proton-pass` from the repository root, not both. Remove any older standalone copy from extension discovery. Restart Pi after installation.

- Pi 1.10+, Node.js 22.18+ with native TypeScript support (Node 26 recommended), OpenSSH and the [official Proton Pass CLI](https://developer.proton.me/pass-cli/guides/install) with agent tokens, `--share-id` and `--socket-path`. The CLI is discovered in `~/.local/bin`, `/opt/homebrew/bin` (macOS), `/usr/local/bin` or `/usr/bin`. Bundled Pi builds also need Node installed in a standard system or Homebrew location.
- **macOS:** the plugin uses Keychain and `pbcopy`. macOS may ask to allow access to the keychain. Check that the selected SSH algorithms are available in the system OpenSSH.
- **Linux:** use a private `/run/user/<uid>`. Pi prompts do not require a graphical session. Remembering a credential uses Secret Service (`secret-tool`); copying a public key requires `wl-copy`.

Create `proton-pass.json` in your **private Pi agent directory** (normally `~/.pi/agent/`). Make it owner-only (`chmod 600`), not a symlink. Do not put this file in a project, Git, chat or a tool argument. Both fields are required. Replace the example vault with the exact name of a dedicated vault:

```json
{"vault":"AI Agent","pins":[]}
```

From an authorized owner environment **outside Pi**, create a restricted Viewer agent named `pi-proton-pass`. For example, with the vault above:

```sh
pass-cli agent create pi-proton-pass --expiration 1m --vault 'AI Agent'
```

Give it no other vault, folder or item grants. Never paste the output, token or account password into chat or command arguments. Ask Pi to sign in to Proton Pass and enter **only the agent token** into the masked Proton Pass overlay in the Pi terminal. Choose a one-time sign-in or explicitly remember the validated reader token in the desktop credential store. A remembered token can renew the temporary session until it expires or is revoked. Credentials are shared by the OS user's desktop credential store, not isolated from other processes with that user's access.

### Separate Editor authorization

Use a second [scoped agent](https://developer.proton.me/pass-cli/guides/ai-agents) named `pi-proton-pass-create` with **Editor** access to only that same dedicated vault. Provision both grants from an authorized owner environment outside Pi. Do not assign access to Personal, any additional vault or individual items. The plugin checks the agent identity, single grant, configured vault and role before using it. It rejects Personal, full-account sessions and role mismatches. It never changes grants or promotes a Viewer.

Ask Pi to authorize the Editor, or let the first requested write open its masked prompt. **Session only** is the default. Press **Ctrl+R** in the Editor token overlay to opt in to store the validated token in Secret Service on Linux or Keychain on macOS, separately from the Viewer. An active CLI session is reused and its scope rechecked. A missing or expired session can be renewed on demand with its own remembered token; invalid or revoked credentials do not trigger account fallback. Replace expired tokens through the issuer, then ask Pi to forget the affected role before signing in again.

| Request | Action | Effect |
| --- | --- | --- |
| Sign in to the Viewer / Editor | `login` / `editor_login` | Authorize just that role |
| End the Viewer / Editor session | `viewer_logout` / `editor_logout` | Retain any saved token for future renewal |
| Forget the Viewer / Editor credential | `forget_viewer` / `forget_editor` | End that session and clear that role’s OS entry |
| Sign out (legacy) | `logout` | Same as forgetting Viewer; it does not clear Editor |

Ending Viewer access disconnects SSH. Ending Editor access leaves Viewer and SSH alone. Pi shutdown attempts to sign out both CLI sessions, not remove remembered credentials. Local logout does not revoke a Proton grant. Other software running under your OS account may have access to unlocked keyring entries.

## Using the plugin

The plugin authenticates SSH connections, manages keys, opens private forms for new vault items and can submit a saved login to a trusted interactive socket. It does not expose a general command runner, terminal or output preview. **Remove any legacy `commands` arrays from your private pins** before upgrading. Keep the rest of each pin intact. The old format is rejected rather than silently changing the policy.

Ask Pi directly in the local TUI. There are no slash commands.

- **“Check disk usage on user@server.example.test:22.”** Pi combines the username, host and port from the conversation and offers the account locally. If only a host is known, Pi shows matching saved accounts or asks for just the missing username. Omit the destination to choose locally. Choose an identity if several match. This opens a foreground OpenSSH master with `-N -T`, not a shell. The temporary Proton agent stops as soon as authentication finishes.
- **“Am I connected?”** Check the connection or vault session without logging in. Repeated requests for the same destination reuse the connection. Pi will not silently switch accounts.
- **“Disconnect SSH.”** Close the SSH master without logging out of Proton Pass. Closing or reloading Pi also tears down the connection.
- **“Forget the saved SSH host server.example.test.”** Select one matching account to remove. This does not disconnect it or remove a key.
- **“Forget the Editor credential.”** End Editor access and remove only its saved token.
- Ask Pi to sign in, test signing, copy a public key or create a key. Tokens and new key labels are entered locally, not in chat.

The `proton_pass` tool accepts an `action`, public metadata for `generate_login` or `use_login`, or, for `ssh` and `forget_host`, an optional `destination` (`user@host[:port]` or `host[:port]`). It never accepts a password, token or remote command. There is no plaintext lookup or general-purpose injection API. It returns status and, while connected, a local OpenSSH profile path. It does not return destination names, key labels, tokens or CLI output.

### Generate a password without handling it

Ask “Generate and store a login for the backup service as ops.” Pi calls `generate_login` with **public metadata only**. Check the vault, title, account and policy in the Pi review overlay.

```json
{"action":"generate_login","title":"Backup service","username":"ops","website":"https://example.test/","policy":{"length":32,"symbols":true}}
```

Title and username are required. The optional public website accepts HTTP(S) without userinfo, query or fragment. Optional policy keys are `length` (16–128, default 32) and `lowercase`, `uppercase`, `digits`, `symbols` (booleans, all default true). Every enabled class occurs at least once. Policies with less than 96 bits of unconstrained search space are refused. The bridge uses Node crypto random integers and unbiased rejection sampling. Passwords are never tool parameters, CLI arguments, environment variables, approval text or tool results.

The bridge checks active titles across types, refuses ambiguous or duplicate titles and serializes local creation. It passes a new login to Proton over private stdin and verifies the stored item, username and password before success. There is **no overwrite or plaintext retrieval tool**. Concurrent writes from other machines cannot be prevented by a local lock; uncertain results are not retried. Check Proton Pass before any recovery attempt. A stale `pi-proton-pass-generate.lock` directory in the per-user runtime directory blocks new generation after a hard crash until the lock is cleared.

### Use a saved API key once

Ask for an API check (`use_api_key`, action alone). Choose an allowlisted profile in the local picker and approve its exact item and HTTPS destination each time. See [profiles and limits](../../roam/proton-pass/README.md#use-a-saved-api-key-once) for the shared `apiKeys` format. Put the optional array in the TUI's own private `proton-pass.json` described above. No API value belongs in that file.

### Identify the exact Proton Pass item type

Ask to identify the type of one configured API profile (`{"action":"identify_api_item"}`). Select the profile and approve the metadata-only check privately. The tool does not accept a title, key or destination. The scoped Viewer makes a single active-item list request after approval. No `item view`, `--show-secrets`, login filter, provider request or automatic follow-up. Neither selection nor type identification grants permission to use a key.

Only an unambiguous exact match yields a type from the CLI's [ItemSummary.item_type](https://github.com/ProtonPass/pass-cli/blob/main/pass-cli/src/commands/item/list.rs): `login`, `note`, `alias`, `credit_card`, `identity`, `ssh_key`, `wifi` or `custom`. A custom item is reported as `custom`, not its template name or field labels. Missing or unsupported type metadata returns a fixed unknown status; the plugin never guesses from a title or discloses arbitrary CLI text. This check does not validate any key.

### Diagnose an API profile without using the key

Use `diagnose_api_key` with no other arguments. Select a configured profile and approve checking its vault entry. Only the first blocking condition or a successful format check is reported. The CLI may contact Proton Pass but no request goes to the API provider. This does not authorize `use_api_key`. See [diagnostic details](../../roam/proton-pass/README.md#diagnose-an-api-profile-without-using-the-key).

### Use an existing login once

Ask Pi to sign in to a trusted interactive service on the **already selected SSH account**. Pi can propose these public fields from the user request and trusted context. No saved connection profile for the service is required. Do not put secret values in any field.

```json
{"action":"use_login","title":"Example service","username":"demo","loginHost":"node-7","socketPath":"/run/demo/terminal.sock"}
```

- Review the SSH account, remote socket, expected login host, vault, exact item title and username in the local TUI. Cancel is selected by default. Each approval is for one submission. Use a unique active login with the exact username in the dedicated Viewer vault. The private bridge checks the role, item and live SSH master. It does not accept a replacement SSH destination, executable or follow-up command.
- **Trust the receiver, not just the prompt.** The server must have `/usr/bin/socat` and an exclusive, trusted Unix stream socket. Only approve a known path controlled by a trusted administrator. A malicious host or socket can imitate prompts, read or record the password. Never use a shared or recorded terminal. A persistent service can remain signed in after the private channel closes; log out there when finished.
- The service must accept a quiet English `hostname login: ` prompt, echo the username, show `Password: ` and support Ctrl-U line clearing. On a quiet socket the bridge clears the line and requests a fresh prompt. It checks for unexpected echo with a disposable character and Ctrl-U before sending one printable ASCII password (up to 256 characters). Banners, extra challenges and unexpected output stop the exchange.
- Only a fixed status returns. **Submitted does not mean authenticated.** The private channel closes without reading a shell prompt or executing another command. The password is not put in arguments, the SSH profile, Pi output or the approval. If cancelled or uncertain, check the service privately and do not retry automatically.

### Private terminal prompts

On Linux and macOS, token entry, item forms and login approvals open in the current Pi TUI. No Zenity, AppleScript, external form, chat fallback or headless approval. The OS may still ask to unlock its own credential store.

- **Review:** check the vault, login and any destination or generation policy. Cancel is selected initially. Use **← / →** or **Tab** to select Authorize, then **Enter** to confirm. If the review cannot fit, enlarge the terminal or cancel. Hidden content cannot be approved.
- **Input:** type or paste into the named overlay, never the chat editor. **Enter** advances or submits, **Tab / Shift+Tab** changes fields, **Backspace** deletes and **Ctrl+U** clears the current field. The Editor remember toggle defaults to off.
- **Cancel:** **Esc / Ctrl+C** dismisses the overlay. Reviews time out after 90 seconds; forms after 180 seconds. A timeout, UI failure and explicit cancellation have separate statuses. Never retry an uncertain operation automatically.

Form values travel to the Node bridge over a dedicated inherited pipe, not tool arguments, chat history or the SSH event bus. The overlay uses temporary byte buffers, not the normal editor or kill ring, and clears buffers after use. This is not memory isolation: manually entered data passes through the Pi process and terminal. Trust your terminal, OS and loaded extensions. JavaScript strings cannot be reliably erased. Generated passwords stay inside the bridge during creation. Only a separate approved login sends a saved password to a remote receiver.

### Save a new item

Ask Pi to **save a login**, **store an API key** or **create a secure note**. Do not include any values in your request. The tool takes only the action. It cannot retrieve or update existing items.

- `save_login`: title, optional username or email, optional HTTP(S) website and a masked password.
- `save_secret`: title and a masked, single-line secret. Stored in the password field of a login without a username or website.
- `save_note`: title and masked note text. Use **Ctrl+J** for a line break or paste a multiline note.

These actions and SSH key creation use the dedicated Editor session described above. The item overlay opens only after the vault and Editor grant are verified. Titles, usernames and websites are visible during entry; passwords, API keys and note bodies are masked. Cancelling stops the operation. The bridge sends [the item template](https://developer.proton.me/pass-cli/reference/item-create) to the CLI over stdin, not via a command argument, environment variable or template file. Only a fixed status goes back to Pi. Check Proton Pass after an uncertain result; repeating the request could create a duplicate.

**Vault permissions still apply.** The configured Viewer and other vault members may read the new items outside this plugin. Only store items appropriate for that vault. The private form keeps values out of the model, not out of reach of other processes running as your user.

### Remembered destinations

Only successful connections are remembered, most recent first, in `ssh-hosts.json` in the Pi agent directory (owner-only, mode 0600). If the new file is absent, the plugin migrates a valid private `proton-pass-hosts.json` on first use. The file contains up to 128 account addresses, including nonstandard ports. Host names are case-insensitive; usernames and ports distinguish accounts. The list persists across restarts and sign-outs. It is not a trust store: connecting still requires local account selection and all normal SSH checks.

The agent uses its existing conversation context, not a second model or a scan of session logs. A destination supplied in tool arguments can appear in the session. The saved list stays local and is not injected into prompts. No keys, tokens, passwords or server output are saved in this file.

### Using the connection

The catalog includes [Pi SSH](../pi-ssh/), a separate extension. Its `ssh_bash`, `ssh_read`, `ssh_edit` and `ssh_write` tools reuse this connection in the same Pi TUI session. They do not need per-command approvals. The normal Pi tools stay local.

External OpenSSH clients can also use the returned profile. The private file maps only the alias `session` to the current control socket and blocks fallback logins. No global agent, SSH config changes or third-party extension is required. Clients must support this profile or OpenSSH connection sharing; clients that create their own unrelated transport do not automatically inherit it.

**Selecting a destination authorizes full SSH access as that account** for this session, not just a set of commands. Use a least-privilege account. Other tools and same-user processes that can access the socket can run commands without further prompts. Output handled by another tool can enter chat. Disconnect when finished.

## Optional host policies

DNS names and IPv4 addresses are accepted, not SSH aliases from configuration files. SSH ignores user profiles, prohibits forwarding and requires a **previously verified** host key. Without a matching rule the system OpenSSH trust files apply. Each rule pins the selected **client key** by fingerprint and checks the **server key** against a separate file inside `~/.ssh`. Rules are not a destination allowlist. Example with dummy data:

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

## Boundaries and tests

The TypeScript bridge runs in a separate Node process with a minimal environment. Only `pass-cli login` receives a token in its environment. Separate randomized Viewer and Editor sessions, a short-lived agent socket and a private OpenSSH control socket are kept under the user runtime directory. The private key remains under CLI control; Pi sees public key metadata for local selection. The CLI may load multiple SSH keys from the selected vault. Vault metadata checks cannot prove the absence of individual item grants. Use a dedicated OS account for stronger isolation. This plugin does not constrain other Pi tools.

Run `node --test tests/*.test.mjs` offline. Tests use synthetic inputs, simulated Pi overlays, a real private bridge pipe, and simulated keyring, CLI, SSH and interactive streams. They do not access a real vault, keychain, display or SSH server. See [Contributing](../../CONTRIBUTING.md) for type and catalog checks.
