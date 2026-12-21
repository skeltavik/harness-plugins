# Proton Pass for Pi

Use SSH keys from **one dedicated vault** in the local Pi TUI. The plugin does not change `~/.ssh/config`, load keys into your desktop SSH agent or return the contents of vault items. It does not need Python.

## Setup

Install the catalog or `pi install ./pi/proton-pass` from the repository root, not both. Remove any older standalone copy from extension discovery. Restart Pi or run `/reload`.

- Pi 1.10+, Node.js 22.18+ with native TypeScript support (Node 26 recommended), OpenSSH and the [official Proton Pass CLI](https://developer.proton.me/pass-cli/guides/install) with agent tokens, `--share-id` and `--socket-path`. The CLI is discovered in `~/.local/bin`, `/opt/homebrew/bin` (macOS), `/usr/local/bin` or `/usr/bin`. Bundled Pi builds also need Node installed in a standard system or Homebrew location.
- **macOS:** the plugin uses a native hidden-answer dialog, Keychain, `pbcopy` and Terminal.app. macOS may ask to allow access to the keychain. Check that the selected SSH algorithms are available in the system OpenSSH.
- **Linux:** use a graphical session, a private `/run/user/<uid>` and Zenity. Remembering a credential uses Secret Service (`secret-tool`); clipboard and interactive terminal actions require `wl-copy` and Foot respectively.

Create `proton-pass.json` in your **private Pi agent directory** (normally `~/.pi/agent/`). Make it owner-only (`chmod 600`), not a symlink. Do not put this file in a project, Git, chat or a tool argument. Both fields are required. Replace the example vault with the exact name of a dedicated vault:

```json
{"vault":"Example SSH","pins":[]}
```

From an authorized owner environment **outside Pi**, create a restricted Viewer agent named `pi-proton-pass`. For example, with the vault above:

```sh
pass-cli agent create pi-proton-pass --expiration 1m --vault 'Example SSH'
```

Give it no other vault, folder or item grants. Never paste the output, token or account password into chat or command arguments. Run `/pass login` and enter **only the agent token** into the separate masked system dialog. Choose a one-time sign-in or explicitly remember the validated reader token in the desktop credential store. A remembered token can renew the temporary session until it expires or is revoked. Credentials are shared by the OS user's desktop credential store, not isolated from other processes with that user's access.

## Using the plugin

`/pass` opens the menu. `/pass status` checks without signing in. `/pass ssh` lets you check signing locally, copy the public key, test an SSH login or launch a local interactive terminal. Only manual menu actions can open an interactive terminal. `/pass reset` clears session approvals. `/pass logout` attempts to end the current session and delete the saved reader token; it does not revoke the agent at Proton.

The `proton_pass` tool accepts `action` (`status`, `login`, `test`, `ssh`, `exec`, `copy_public`, `create`, `logout`), `target`, `port`, `command` and `title`. **Tool arguments are public.** Use the local `/pass ssh` menu for private destinations and `/pass create` for private labels. A model-requested SSH test runs only `true`. Session approval applies only to the same target, port and key fingerprint. Copying, creating and opening a terminal always require interaction. The model receives status only, except when you explicitly share a reviewed command preview as described below.

Key creation requires a second, short-lived agent named `pi-proton-pass-create` with Editor access only to the same vault. Create that grant outside Pi only if needed. The plugin prompts separately and removes the temporary writer session after use; it does not remember or revoke the writer token. No personal account login fallback is used.

## Optional host policies

DNS names and IPv4 addresses are accepted, not SSH aliases from configuration files. SSH ignores user profiles, prohibits forwarding and requires a **previously verified** host key. Without a matching rule the system OpenSSH trust files apply. Each rule pins the selected **client key** by fingerprint and checks the **server key** against a separate file inside `~/.ssh`. Rules are not a destination allowlist. Example with dummy data:

```json
{
  "vault": "Example SSH",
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

## Optional named SSH commands

Command execution is off by default. To enable it, add a `commands` array **inside an existing pin** in the private profile, for example:

```json
"commands": [
  {"name":"version","user":"admin","argv":["/usr/bin/uname","-r"],"preview":true},
  {"name":"check-service","user":"admin","argv":["/usr/bin/systemctl","is-active","--quiet","example.service"]}
]
```

Ask Pi to run the named command `version` on `admin@server.example.test`. The tool uses `action: "exec"`, that target and `command: "version"`. No model-supplied executable, arguments, script, stdin or terminal. The configured user, host, port and key must match. Every request shows the destination, fingerprint and full command in the local TUI. **Deny** is selected by default. **Run once** never grants later access, even if a login check was allowed for the session. A changed pin or command invalidates pending approval. Removing a rule prevents future launches, not one already running.

Use unique names per user (lowercase, start with a letter, then letters, digits or hyphens; 40 characters maximum). Use an absolute executable and up to 23 simple literal arguments (240 characters total). No whitespace inside words, shell substitutions, pipes or redirection. OpenSSH still uses the remote login shell. Only configure trusted, noninteractive programs and arguments; avoid interpreters, writable scripts, secrets and commands that can launch other commands. Prefer a dedicated least-privilege account. The policy is not a sandbox against local processes able to edit it.

Output is private by default. Set `preview: true` only for public information. On success, at most eight short, printable ASCII lines of stdout (160 characters each, 1,024 total) can be shown locally. Invalid or oversized output is withheld, not truncated. Treat all output as untrusted. **Keep private** is the default; **Share once** includes the displayed lines in the model request and chat history. Review for secrets first. SSH stderr, credentials from Proton Pass and key labels are never included by the plugin. A local timeout (120 seconds for SSH), cancellation or connection failure does not guarantee that the remote operation stopped. Check state before retrying.

## Boundaries and tests

The TypeScript bridge runs in a separate Node process with a minimal environment. Only `pass-cli login` receives a token in its environment. A random session and temporary SSH socket are kept under the user runtime directory. The private key remains under CLI control; Pi sees public key metadata for local selection. The CLI may load multiple SSH keys from the selected vault. Vault metadata checks cannot prove the absence of individual item grants. Use a dedicated OS account for stronger isolation. This plugin does not constrain other Pi tools.

Run `node --test tests/*.test.mjs` offline. Tests use synthetic inputs and mocked desktop calls, not an actual vault, keychain, display or SSH server. See [Contributing](../../CONTRIBUTING.md) for type and catalog checks.
