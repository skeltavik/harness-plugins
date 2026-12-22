# Dynamic Context

Dynamic Context replaces Pi's skill list with a compact index. The model calls `load_skill` with an exact name to read the instructions through Pi's normal `read` tool. Your `/skill:name` commands still work.

For Pi Roam, use the [native Dynamic Context plugin](../../roam/dynamic-context/) instead.

## Install

Included in the [Harness plugins catalog](../../README.md) for Pi 1.10.0 or later. If you filter extensions, enable Dynamic Context in `pi config`. Disable any previous local copy first.

To install only this plugin from a checkout:

```sh
pi install ./pi/dynamic-context
```

With `codemode` enabled, the plugin also moves the declarations for `learn_from_feedback`, `manage_skill`, and `recall_facts` out of the direct tool list. Their guidelines stay in the prompt. `web_search` stays direct.

Run `PI_FULL_CONTEXT=1 pi` to skip this plugin for one session.
