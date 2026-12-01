---
name: discord-rpc
description: >-
  Configure, preview, lint, and control Antigravity's Discord Rich Presence
  plugin. Use when the user wants to set up their Discord Application Client
  ID, customize Rich Presence templates, presets, activity types, status
  display modes, clickable links, buttons, party counters, timers, privacy
  filters, or troubleshoot local Discord IPC connection issues.
---

# Discord Rich Presence Skill

This plugin broadcasts live Antigravity coding and agent activity directly to the local Discord desktop client over Discord's IPC pipe (`discord-ipc-0`..`9`) using a zero-dependency Node.js MCP host and lightweight lifecycle hooks.

## 1. Zero-Config Default & Optional Custom Discord App

This plugin works **out of the box** using the built-in default Antigravity Discord Application ID (`1577406606923010170`)—no manual Developer Portal setup is required. Just install the plugin with Discord Desktop running and call `discord_rpc_get_status` to verify.

If you want a **custom application name** or **your own uploaded Developer Portal art assets**:
1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**.
2. Name it what you want displayed on your Discord profile (for example, `Antigravity`).
   - Remember: Discord shows your Application's **Name** automatically when `statusDisplayType` is `0` (`Name`).
3. Copy the **Application ID** (a 17–20 digit snowflake) from **General Information**.
4. Save it into the plugin using `discord_rpc_configure`:
   ```json
   {
     "clientId": "YOUR_17_TO_20_DIGIT_APPLICATION_ID"
   }
   ```
5. *(Optional Artwork)* Under **Rich Presence → Art Assets** in the Developer Portal, upload **1024×1024** PNG/JPG/WebP assets (e.g., `antigravity`, `thinking`, `typescript`, `python`) and reference their asset keys in `assets.largeImage` / `assets.smallImage`, **or** paste direct `https://` image URLs (Discord supports static & animated GIF/WebP/AVIF URLs directly in `large_image` / `small_image`).
6. Run `discord_rpc_get_status` to confirm IPC connection and inspect the live `SET_ACTIVITY` payload and Best Practices audit.

## 2. Customization Dimensions

### A. Built-in Presets (`discord_rpc_apply_preset`)
- `detailed`: Shows `{phaseVerb} {file}` / `Workspace: {workspace} ({branch})` with elapsed session timer and phase/language artwork.
- `minimal`: Clean two-line status (`{phase}` / `{workspace}`) without file names or buttons.
- `privacy`: Redacts filenames, workspaces, branches, model names, repo URLs, and prompt/conversation titles (`{phase}` / `Private session`).
- `showcase`: Highlights `details` in Discord's member list (`statusDisplayType: 2`), enables clickable `detailsUrl` / `stateUrl` / `largeUrl`, repo button, and subagent `party` counters.
- `focus`: Countdown Pomodoro/focus timer (`timestamps.mode: "countdown"`) with `statusDisplayType: 1` (`State`) and distraction-free status.

Users can also save or delete their own presets with `discord_rpc_manage_presets`.

### B. Activity Types & Status Display Modes
Aligned with Discord's Rich Presence SDKs:
- **`activityType`**:
  - `0` — **Playing** (*Playing Antigravity*)
  - `2` — **Listening** (*Listening to ...*)
  - `3` — **Watching** (*Watching ...*)
  - `5` — **Competing** (*Competing in ...*)
- **`statusDisplayType`** (controls what appears in the Discord member list & compact status):
  - `0` — **Name** (shows the Discord App Name)
  - `1` — **State** (surfaces the `state` line in the member list)
  - `2` — **Details** (surfaces the `details` line in the member list)

### C. Per-Phase Templates & Placeholders
`templates` supports global `active` / `idle` templates plus per-phase overrides for `thinking`, `editing`, `reading`, `running`, `researching`, `browsing`, `orchestrating`, `using_mcp`, `working`, and `idle`. Each entry has `{ details, state }`.

Available placeholders (17):
- `{phase}` — Human label (`Thinking`, `Editing`, `Reading`, `Running command`, `Researching`, `Browsing`, `Orchestrating`, `Using MCP`, `Working`, `Idle`)
- `{phaseVerb}` — Action verb (`Thinking in`, `Editing`, `Reading`, `Running in`, `Researching`, `Browsing`, `Coordinating`, `Calling tool in`, `Working in`, `Idle`)
- `{workspace}` — Workspace folder name
- `{file}` — Active file name
- `{ext}` — Active file extension (without or with dot, e.g. `.ts`)
- `{language}` — Detected programming language (`TypeScript`, `Python`, `Rust`, etc.)
- `{branch}` — Current Git branch (read safely from `.git/HEAD`)
- `{repo}` — Repository name from `origin` remote
- `{repoUrl}` — Normalized HTTPS repository URL (only populated when `privacy.allowRepoLinks` is `true` and privacy mode is off)
- `{model}` — Humanized model name
- `{tool}` — Current/last tool label
- `{conversation}` — Active Antigravity conversation title/summary (only when `privacy.allowConversationTitle` is `true`)
- `{prompt}` — Short sanitized prompt preview (only when `privacy.allowPromptPreview` is `true`)
- `{filesCount}` — Count of unique files touched this session
- `{toolsCount}` — Total tool invocations this session
- `{invocations}` — Model invocation turns this session
- `{subagents}` — Subagent delegations this session

### D. Timers, Artwork, Clickable URLs, Buttons, Party, Privacy & Idle
- **`timestamps.mode`**: `"session"` (since Antigravity started), `"workspace"`, `"file"`, `"turn"`, `"countdown"` (uses `timestamps.countdownEndMs` or `discord_rpc_control` `start_focus_timer`), or `"none"`. All IPC timestamps are automatically converted to **Unix epoch seconds**.
- **`assets`**: `largeImage`, `largeText`, `largeUrl`, `smallImage`, `smallText`, `smallUrl`, plus per-language overrides (`assets.languageImages`) and per-phase overrides (`assets.phaseImages`).
- **`urls`**: `detailsUrl` and `stateUrl` (`http://` or `https://`, max 256 chars) make the `details` and `state` text lines clickable on Discord.
- **`buttons`**: Up to 2 buttons (`{ enabled, label, url }`, label 1–32 chars, valid `http://`/`https://` URL). Note: Discord intentionally disables clicking your *own* Rich Presence buttons; ask a friend or alt account to verify button clicks.
- **`party`**: `{ enabled, mode: "subagents" | "custom", size, max, id }`.
- **`privacy`**: `privacyMode`, `hideFilenames`, `hideWorkspace`, `hideBranch`, `hideModel`, `allowConversationTitle`, `allowPromptPreview`, `allowRepoLinks`, `hiddenWorkspaces` (glob/substring/basename matches), `hiddenWorkspaceAction` (`"mask"` or `"clear"`).
- **`idle`**: `timeoutSec`, `action` (`"idle_status"`, `"clear"`, or `"keep"`), `details`, `state`, `resetTimerOnResume`.
- **`override`**: Pin a temporary or permanent custom status (`discord_rpc_set_override`) with optional `durationMinutes`.

## 3. Interactive Preview & Best Practices Workflow

Whenever the user asks to customize or preview their Discord Rich Presence:
1. Call `discord_rpc_get_status` (or `discord_rpc_preview` before applying changes) to inspect the rendered fields, `SET_ACTIVITY` payload, and Best Practices lint report.
2. Present a clean summary showing:
   - **Member List Line** (reflecting `statusDisplayType` and `activityType`)
   - **Details / State** (with clickable URLs if set)
   - **Timer**, **Assets (Large / Small + Tooltips)**, **Buttons**, **Party**
   - **Lint Warnings / Tips** (e.g., repeating app name when `statusDisplayType: 0`, strings >48 chars wrapping on mini-profiles, missing Client ID).
3. Apply changes with `discord_rpc_configure` / `discord_rpc_apply_preset` / `discord_rpc_control` and verify the updated status.

## 4. Checking for & Installing Updates (`discord_rpc_update`)

- To check GitHub Releases for a newer version without modifying files, call `discord_rpc_update` with `{ "action": "check" }`.
- To download and install the latest release, call `discord_rpc_update` with `{ "action": "install" }`.
  - User config and state in `${PLUGIN_DATA}` are never touched, and Windows `.\scripts\hook-report.cmd` overrides in `hooks.json` are preserved automatically.
  - If the plugin was installed as a Git clone and has uncommitted local edits outside `hooks.json`, the updater refuses safely unless `force: true` is passed.
  - Remind the user to **restart Antigravity** after installing an update so the updated MCP server and hooks reload.

## 5. Troubleshooting

- **Discord not detected**: Ensure the desktop Discord client (Stable, PTB, or Canary) is running on the same machine (web browser Discord does not expose `discord-ipc-*`). On Linux Snap/Flatpak Discord, this plugin automatically scans `snap.discord` and `app/com.discordapp.Discord` IPC socket paths.
- **Invalid Client ID**: Must be a 17–20 digit numeric Application ID from `https://discord.com/developers/applications`, NOT a bot token or secret.
- **Older Discord Client Rejecting Extended Fields**: If Discord returns an `ERROR` for `status_display_type`, `details_url`, `state_url`, `large_url`, or `small_url`, the IPC client automatically falls back and retries with classic Rich Presence fields so your status still displays.
- **Buttons not clickable by yourself**: Discord blocks self-clicks on Rich Presence buttons by design.
