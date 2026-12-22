# Pi SSH — Proton Pass connection sharing

A small fork of [pi-ssh 0.4.0](https://github.com/hjanuschka/pi-ssh) by Helmut Januschka ([MIT](LICENSE)). It keeps the Pi remote tool adapters, but replaces startup flags and independent SSH connections with channels on the active [Proton Pass](../proton-pass/) OpenSSH master.

Install the catalog, **not** both this fork and the npm `pi-ssh` extension. Alternatively install `./pi/proton-pass` and `./pi/pi-ssh` from the repository root. Requires Pi 1.10+, Linux or macOS and the Proton Pass setup. Restart Pi after installation.

1. Ask Pi for remote work, e.g. “Check disk usage on user@server.example.test”. Pi combines the account details from context, then offers the destination locally through `proton_pass`. After a successful connection you can refer to the host alone or pick a remembered account in the local Pi TUI.
2. Ask Pi to work on that server. `ssh_bash` runs a noninteractive command from the login directory. Each call starts a fresh shell. `ssh_read`, `ssh_edit` and `ssh_write` take **absolute remote paths**. Local Pi tools and `!` remain local.
3. Ask Pi to disconnect before changing servers or when finished. Disconnecting cancels active clients. It cannot guarantee that already-started processes on the server stop. There is no automatic login, fallback to local execution, or retry.

Selecting an account grants full SSH access as that account without per-command approvals. Use a least-privilege account. Remote output goes to Pi and may enter chat, logs or local temporary files, just like local tool output. Never use these tools to retrieve secrets. This extension receives no private key, agent socket or token.

Remote file tools expect a Unix-like server with a quiet noninteractive shell, `sh`, `cat`, `mkdir`, `mktemp`, `wc` and `rm`. Image detection uses `file` when available. Reads and edits buffer up to 32 MiB. Writes stage stdin before updating the destination; they are not atomic.

## Private Proxmox console

Ask Pi: **“Generate a secure root password for media-worker, store it in Proton Pass and configure it through the Proxmox console of VM 103.”** Select the verified **Proxmox host**, never the guest, if there is no active connection. The [Proton Pass extension](../proton-pass/) handles the dedicated Viewer and Editor credentials. The native Pi review overlay (Cancel by default, **→** then **Enter** to authorize) shows the SSH account, VM name and ID, SMBIOS UUID, guest account, credential and exact operation. It grants one operation only; remote text cannot authorize anything.

### Prerequisites

- A trusted Proxmox host on the existing OpenSSH master with permission to run `/usr/sbin/qm`, inspect the VM configuration and use its QEMU serial socket. No interactive privilege escalation. The guest must be running with a unique SMBIOS UUID, `serial0: socket` and no migration/config lock.
- A trusted Linux guest with exclusive access to a quiet English serial console on `/dev/ttyS0`. Use a simple short hostname matching the VM name. This is not a way to bypass a locked VM or obtain root privileges. The plugin cannot protect a password from a host or guest that records terminal input. Do not use a shared, input-recorded, compromised or untrusted console.
- **Initial setup** requires an already authorized root shell at the exact `root@hostname:~# ` prompt, not a password reset wizard or login screen. **Later authentication** expects a fresh `hostname login: `, echoed username, non-echoing `Password: ` and a conventional `user@hostname:~$ ` (or root) prompt. Banners, last-login output, MFA, password expiry, extra prompts, nonstandard ANSI formatting and unexpected echoes are intentionally unsupported. Configure a quiet login rather than relaxing these checks.
- Guest utilities: Bash with conventional readline settings, standard Linux terminal and core utilities, root-readable DMI product UUID and, for password setting, `/usr/sbin/chpasswd`. The client may run on Linux or macOS.

### Agent operations

`proxmox_console` takes `operation`, numeric `vmid`, expected VM `name`, guest `username`, optional expected `uuid` and optional public credential `title` (default `username@name`). No password, host override or SSH profile argument exists.

| Operation | Purpose |
| --- | --- |
| `provision` | Generate and verify a new login in the dedicated vault, then set the guest password from the authorized root shell. |
| `apply` | Explicitly apply an existing saved login from the same authorized shell, e.g. after confirmed partial provisioning. |
| `run` | Authenticate from a fresh login prompt and execute one explicitly approved, noninteractive public `command` (up to 512 printable ASCII characters). Only completion status returns; console output stays private. |
| `rotate` | Authenticate root with the old login, generate a separate login under a distinct `nextTitle`, and change the guest password. Both items are retained. Specify the new title on subsequent operations. |

Generation operations accept the same optional `policy` as `generate_login`. Use unique titles. The broker rechecks the approved item and account, the exact live master and the running VM’s name, UUID and serial socket identity. It opens only a non-PTY channel to the host’s existing serial socket using `socat`. It never uses direct guest SSH, the ordinary Pi command executor or the model as a password transport. The one-shot guest process checks the terminal, account, hostname, echo state and (for root) guest DMI UUID. Password changes use private stdin, not a shell command containing a password.

**Stop after cancellation, unexpected output or timeout.** There is no automatic retry. A saved login survives failed provisioning. If the result is uncertain, check the vault and trusted console locally and close any remaining shell before requesting recovery. A dropped connection cannot undo a write or guarantee termination of a guest process. Prompt recognition is not guest attestation: a hostile guest or hypervisor could emulate the console. Use only a trusted endpoint. For ordinary SSH requests the normal tools and their existing output behavior are unchanged.

Run `node --test tests/*.test.mjs` offline after installing development dependencies. Tests do not connect to a server or open a vault.
