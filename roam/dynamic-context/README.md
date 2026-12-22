# Dynamic Context

Use a shorter skill index in Pi Roam. When a task matches, the agent calls `load_skill` with the exact skill name. Roam reads the instructions on the conversation's machine, through its normal `read` tool. Skill mentions are unchanged.

## Install

From the root of a local `harness-plugins` checkout:

```sh
pi-roam plugin install "$PWD"
```

Apply the pending change on the Plugins page. The source is the **whole repository**: the adapter and the Pi TUI package share `pi/dynamic-context/src/core.ts`. Keep the checkout in place. No TUI installation is needed.

Under Settings → Agent tools → Dynamic Context, switch **Load skills on demand** off to restore the full list. A workspace can override the inherited setting. Use Roam's own Skills settings to choose between home and project skills. The TUI-only `PI_FULL_CONTEXT` flag and its optional tool declaration filtering do not apply here.

## Behavior and limits

- Descriptions normally use the first sentence. As in the TUI, a heuristic keeps longer descriptions with common English routing restrictions. If essential rules would be shortened, put them first or turn off compact indexing.
- The loader resolves names against the conversation's currently offered skills on each call. There is no global path cache. It never accepts a path and does not grant file access. Hiding a skill from the model is **not** a file access restriction.
- Roam v1 exposes a rendered skill list rather than a public structured catalog. If the format changes, the index is ambiguous, another extension also wraps that section, or nested `read` is unavailable, the original prompt stays in place. Check the version when upgrading Roam.
- Tested on Pi Roam 1.10.0 and 1.11.0 with a scripted model and disposable project directories.
