# Pi SSH — Proton Pass connection sharing

A small fork of [pi-ssh 0.4.0](https://github.com/hjanuschka/pi-ssh) by Helmut Januschka ([MIT](LICENSE)). It keeps the Pi remote tool adapters, but replaces startup flags and independent SSH connections with channels on the active [Proton Pass](../proton-pass/) OpenSSH master.

Install the catalog, **not** both this fork and the npm `pi-ssh` extension. Alternatively install `./pi/proton-pass` and `./pi/pi-ssh` from the repository root. Requires Pi 1.10+, Linux or macOS and the Proton Pass setup. Restart Pi after installation.

1. Ask Pi for remote work, e.g. “Check disk usage on user@server.example.test”. Pi combines the account details from context, then offers the destination locally through `proton_pass`. After a successful connection you can refer to the host alone or pick a remembered account in the local Pi TUI.
2. Ask Pi to work on that server. `ssh_bash` runs a noninteractive command from the login directory. Each call starts a fresh shell. `ssh_read`, `ssh_edit` and `ssh_write` take **absolute remote paths**. Local Pi tools and `!` remain local.
3. Ask Pi to disconnect before changing servers or when finished. Disconnecting cancels active clients. It cannot guarantee that already-started processes on the server stop. There is no automatic login, fallback to local execution, or retry.

Selecting an account grants full SSH access as that account without per-command approvals. Use a least-privilege account. Remote output goes to Pi and may enter chat, logs or local temporary files, just like local tool output. Never use these tools to retrieve secrets. This extension receives no private key, agent socket or token.

Remote file tools expect a Unix-like server with a quiet noninteractive shell, `sh`, `cat`, `mkdir`, `mktemp`, `wc` and `rm`. Image detection uses `file` when available. Reads and edits buffer up to 32 MiB. Writes stage stdin before updating the destination; they are not atomic.

Run `node --test tests/*.test.mjs` offline after installing development dependencies. Tests do not connect to a server or open a vault.
