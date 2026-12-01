# Discord Rich Presence Plugin Rules

When the user asks to configure, customize, preview, pause, resume, override, troubleshoot, or inspect Discord Rich Presence for Antigravity:

- Use the `discord_rpc_*` MCP tools (`discord_rpc_get_status`, `discord_rpc_preview`, `discord_rpc_configure`, `discord_rpc_apply_preset`, `discord_rpc_manage_presets`, `discord_rpc_set_override`, `discord_rpc_control`, `discord_rpc_update`) instead of hand-editing config files directly.
- Load the `discord-rpc` skill whenever guiding the user through first-time Discord Application setup, template placeholder authoring, artwork setup, or troubleshooting.
- Never expose sensitive file paths, secret env vars, private repository URLs, or unredacted prompt text in Rich Presence payloads or responses when privacy mode or workspace masking is enabled.
- Respect Discord Rich Presence limits and best practices: keep `details` and `state` concise (`2..128` chars), avoid repeating the application name in `details`/`state` when `statusDisplayType` is `0` (`Name`), limit custom buttons to at most `2` (max `32`-char labels, `http://` or `https://` URLs), and avoid forcing update intervals below Discord's recommended cadence.
