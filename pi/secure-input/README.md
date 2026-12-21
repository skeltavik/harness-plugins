# Secure Input

Ask Pi to **extract an encrypted ZIP** or **restart a service with sudo**. Review the working directory and arguments in Pi, then enter the password in the masked **Secure Input** overlay, never in chat. The model receives a status, not the password or process output.

## Install

Secure Input is included in the [Pi catalog](../../README.md#pi) on Linux. If you already use the catalog, update it and remove any standalone copy before reloading. To install only Secure Input from a repository checkout:

```sh
pi install ./pi/secure-input
```

Run `/reload`. Requires the Linux Pi terminal UI (Pi 1.10 or later). No RPC, print or JSON fallback. This registers a model tool named `secure_input`, not a shell hook: it cannot intercept every password prompt in a regular Bash command. Ask Pi to use Secure Input explicitly if needed.

## Use

- “Test backup.zip with Secure Input.” Uses `/usr/bin/7z` to test an archive without extracting it.
- “Extract backup.zip to a new directory called restored.” Uses 7-Zip, including for supported 7z and RAR archives. The parent must exist. The destination must be new; it is created with mode 0700. A failed operation may leave partial files. Only extract archives you trust.
- “Restart cups.service with sudo.” **Check the entire root command** and press Enter to authorize it, even on passwordless systems. A second, masked prompt opens only if sudo requests a password. Uses `/usr/bin/sudo -k -S` with a per-call prompt marker, not a separate cached login. Only noninteractive commands in `/usr/bin` are supported. Policies requiring a controlling TTY, a different prompt or multiple challenges may not work.

**Enter** submits, **Esc** or **Ctrl+C** cancels, **Ctrl+U** clears. The field accepts a single nonempty line of up to 1024 UTF-8 bytes. Bracketed paste preserves spaces; multiline paste requires a reset. If the command does not fit, enlarge the terminal or cancel. There is no automatic password retry.

## Other programs

For a trusted CLI that takes one password line on standard input, manually add a named preset to `~/.pi/agent/secure-input.json` (or your Pi agent directory), then `/reload`. Example for an existing local helper:

```json
{
  "unlock-backup": ["/usr/local/bin/backup-helper", "unlock", "--password-stdin"]
}
```

Ask Pi to “use the unlock-backup preset”. The model can select a name, not change its arguments. The absolute executable and argument list are fixed at load time. No shell expansion; the process runs in the displayed directory with only a system PATH and UTF-8 locale. Use only a trusted program that won't log, store or forward the password unexpectedly. Never put secrets in this file. Missing or invalid presets are ignored.

## Security boundary

- All tool arguments, preset names and paths are public. The password goes through a local pipe, not argv, environment, temporary files, editor history or the tool result. The extension clears its input buffer and does not retain credentials. It does not guarantee erasure of JS strings or OS buffers.
- Masking is **not isolation**. Trust Pi, its extensions (which can observe raw keys), your terminal, the selected programs and the working directory. Avoid input recording and untrusted clipboard managers. A popup is not proof of authenticity.
- Approval authorizes the actual command, not just a password check. A root program, interpreter, script or preset can have arbitrary side effects. Inspect the preview and decline anything unexpected. This tool runs processes directly; it does not delegate to Pi's Bash tool or its hooks. Cancelling cannot undo completed actions. Extracted data remains accessible to Pi.
