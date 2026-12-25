# Inline Screenshots

Ask the agent to show a screenshot. It uses `show_screenshot` directly or from Code Mode to place an image in the transcript. Click or tap to zoom in or download it. No command, external hosting or side pane is needed.

```js
await tools.show_screenshot({ path: "desktop.png", caption: "Desktop" })
await tools.show_screenshot({ path: "phone.png", caption: "Mobile" })
```

This shows an existing file, not a live screen capture. Only explicitly shared images appear inline. Plain file references, Markdown and inspection with `read` are unchanged. The agent needs access to the built-in coding tool `read` on the conversation's machine. Its image preparation may resize or convert an image; PNG, JPEG, WebP and GIF previews are supported.

The prepared snapshot is stored in the session, not linked to the file. It remains visible to session readers after a reload or if the original changes or disappears. Check screenshots for secrets before sharing. The browser requests snapshots by ID only, never by file path or external URL.
