<div align="center">

<img src="assets/logo.svg" alt="Antigravity Discord Rich Presence logo" width="88" />

# Antigravity Discord Rich Presence

**Zero-config, zero-dependency Discord Rich Presence plugin (`discord-rpc`) for [Google Antigravity](https://antigravity.google).**

Works out of the box with Discord Desktop, customize templates, presets, activity verbs, member-list display modes, clickable links, buttons, artwork URLs, party counters, focus timers, and privacy filters.

[Installation](#installation) · [Quick Start](#quick-start) · [Features](#features) · [Customization](#customization) · [MCP Tools](#mcp-tools) · [Updating](#updating) · [Troubleshooting](#troubleshooting) · [Development](#development)

</div>

---

## Installation

Make sure **Discord Desktop** (Stable, PTB, or Canary) is running locally—web browser Discord does not expose local IPC pipes/sockets.

### Option 1: Ask Your Agent Directly (Recommended)

Paste this prompt directly into Antigravity:

```text
Install the Antigravity Discord Rich Presence plugin from https://github.com/joshua-cislini/agy-discord-rpc.
```

### Option 2: Antigravity CLI

```bash
agy plugin install https://github.com/joshua-cislini/agy-discord-rpc
```

### Option 3: Release Archive (`.zip`)

1. Download the latest `.zip` archive from [GitHub Releases](https://github.com/joshua-cislini/agy-discord-rpc/releases/latest).
2. Extract its contents into your Antigravity plugins directory (so `plugin.json` lives directly inside `discord-rpc/`):
   - **Windows:** `%USERPROFILE%\.gemini\config\plugins\discord-rpc\`
   - **macOS / Linux:** `~/.gemini/config/plugins/discord-rpc/`

### Option 4: Clone from Source

```bash
# macOS / Linux
git clone https://github.com/joshua-cislini/agy-discord-rpc.git ~/.gemini/config/plugins/discord-rpc
```

```powershell
# Windows (PowerShell)
git clone https://github.com/joshua-cislini/agy-discord-rpc.git "$env:USERPROFILE\.gemini\config\plugins\discord-rpc"
```

**Restart Antigravity** after installing so the plugin's MCP server and lifecycle hooks load cleanly.

---

## Quick Start

### Zero-Config Out of the Box

This plugin ships with a built-in public Discord Application ID (`1577406606923010170`, configured in [`src/constants.mjs`](src/constants.mjs)), so you do **not** need to create a Discord Developer Portal application before broadcasting activity.

Once installed with Discord Desktop running, try asking Antigravity:

- *"Show my live Discord Rich Presence preview, status, and Best Practices audit"*
- *"Switch my Discord Rich Presence to the showcase preset"*
- *"Start a 25-minute Focus Sprint timer on Discord Rich Presence"*
- *"Enable Discord Rich Presence privacy mode"*
- *"Set a 30-minute custom status override: Live coding / Building a plugin"*

### Optional: Use Your Own Discord App & Custom Artwork

If you want a custom application name on Discord or your own uploaded art assets:

1. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications) and copy its 17–20 digit **Application ID**.
2. Ask Antigravity to set `clientId` via `discord_rpc_configure` (or export `DISCORD_CLIENT_ID` in your environment).
3. For artwork, either upload **1024×1024** assets under **Rich Presence → Art Assets** and reference their keys, **or** set `assets.largeImage`, `assets.smallImage`, `assets.languageImages`, or `assets.phaseImages` directly to external `https://` image URLs (static or animated GIF, WebP, or AVIF).

---

## Features

- **Zero External Dependencies:** Pure Node.js ESM implementation with no `node_modules` required.
- **5 Built-in Presets + Custom Presets:** Save and switch presets anytime via `discord_rpc_apply_preset` and `discord_rpc_manage_presets`:

  | Preset | Display Behavior |
  | --- | --- |
  | `detailed` | Shows `{phaseVerb} {file}` and `{workspace} • {branch}` (with per-phase templates), elapsed session timer, and phase/language artwork. |
  | `minimal` | Clean two-line `{phase}` / `{workspace}` status without file names, small images, or buttons. |
  | `privacy` | Redacts file names, workspaces, Git branches, model names, repo URLs, and prompt/conversation titles (`{phase}` / `Private session`). |
  | `showcase` | Surfaces `details` in Discord member lists (`statusDisplayType: 2`), enables clickable repo links, repo button, and subagent party counters. |
  | `focus` | **Focus Sprint** mode with a countdown timer (`timestamps.mode: "countdown"`) and `statusDisplayType: 1` (`State`). |

- **Rich Discord SDK Capabilities:** Supports `activityType` (`0` Playing, `2` Listening, `3` Watching, `5` Competing), `statusDisplayType` (`0` App Name, `1` State, `2` Details), clickable `detailsUrl` / `stateUrl` / `assets.largeUrl` / `assets.smallUrl`, up to `2` custom buttons (1–32 char labels, `http://`/`https://` URLs), and party counters (`subagents` or custom `size` / `max`).
- **6 Timer Modes:** `session`, `workspace`, `file`, `turn`, `countdown` (Focus Sprint), or `none` (sent in Unix epoch seconds).
- **Privacy & Idle Controls:** One-click `privacyMode`, per-field toggles (`hideFilenames`, `hideWorkspace`, `hideBranch`, `hideModel`), opt-in flags (`allowConversationTitle`, `allowPromptPreview`, `allowRepoLinks`), `hiddenWorkspaces` glob/substring matching (`mask` or `clear`), configurable idle timeout (`idle.timeoutSec`, default `300`s) with `idle_status` / `clear` / `keep` actions, and timed or permanent manual overrides.
- **Built-in Best Practices Linter:** Validates Client ID format, `2–128` character limits, `<48` character mini-profile conciseness, app-name repetition when `statusDisplayType` is `0`, URL schemes and lengths, button limits, Unix-second timestamps, and IPC cadence (`>= 15000` ms recommended).
- **Resilient Local IPC:** Connects over `\\.\pipe\discord-ipc-0..9` on Windows and `XDG_RUNTIME_DIR` / `TMPDIR` / `/tmp` sockets (including Linux Snap `snap.discord` and Flatpak `app/com.discordapp.Discord`) on macOS/Linux. Deduplicates identical payloads, enforces rate limits, elects a single leader across multiple windows, and automatically falls back without extended fields if an older Discord client rejects them.

---

## Customization

### Activity Types & Member-List Display Modes

| Setting | Values |
| --- | --- |
| `activityType` | `0` (Playing), `2` (Listening), `3` (Watching), `5` (Competing) |
| `statusDisplayType` | `0` (App Name), `1` (State line), `2` (Details line) |

### Per-Phase Templates & 17 Placeholders

Customize `templates.active` and `templates.idle` globally or override any of the 10 agent phases: `thinking`, `editing`, `reading`, `running`, `researching`, `browsing`, `orchestrating`, `using_mcp`, `working`, and `idle`.

| Placeholder | Description | Example |
| --- | --- | --- |
| `{phase}` | Human-readable agent phase label | `Editing` |
| `{phaseVerb}` | Action verb for the current phase | `Editing` |
| `{workspace}` | Current workspace folder name | `my-app` |
| `{file}` | Active file basename | `server.ts` |
| `{ext}` | Active file extension | `.ts` |
| `{language}` | Detected programming language | `TypeScript` |
| `{branch}` | Current Git branch name | `main` |
| `{repo}` | Git `origin` repository name | `acme/my-app` |
| `{repoUrl}` | Normalized HTTPS repository URL *(opt-in: `privacy.allowRepoLinks`)* | `https://github.com/acme/my-app` |
| `{model}` | Humanized active model name | `Gemini 4 Neon` |
| `{tool}` | Current or last executed tool label | `edit_file` |
| `{conversation}` | Active conversation title/summary *(opt-in: `privacy.allowConversationTitle`)* | `Refactor auth` |
| `{prompt}` | Sanitized prompt preview *(opt-in: `privacy.allowPromptPreview`)* | `Fix failing test` |
| `{filesCount}` | Unique files touched in this session | `7` |
| `{toolsCount}` | Total tool calls in this session | `24` |
| `{invocations}` | Total model turns in this session | `6` |
| `{subagents}` | Subagent delegations in this session | `2` |

---

## MCP Tools

The MCP server ([`mcp_config.json`](mcp_config.json) → [`scripts/mcp-server.mjs`](scripts/mcp-server.mjs)) exposes 8 tools:

| Tool | Purpose |
| --- | --- |
| `discord_rpc_get_status` | Inspect live IPC connection state, Discord user, rendered preview, raw `SET_ACTIVITY` payload, config, and Best Practices audit |
| `discord_rpc_preview` | Dry-run preview and lint any config patch or simulated activity state without saving |
| `discord_rpc_configure` | Update and persist any setting and sync immediately to Discord |
| `discord_rpc_apply_preset` | Switch to a built-in or custom preset, or omit `presetName` to list presets and placeholders |
| `discord_rpc_manage_presets` | Save or delete custom presets, or reset configuration to defaults (preserving `clientId`) |
| `discord_rpc_set_override` | Pin a custom Rich Presence override with optional `durationMinutes` expiry, or clear an active override |
| `discord_rpc_control` | Runtime actions: `pause`, `resume`, `clear`, `reconnect`, `sync`, `reset_timer`, `start_focus_timer` |
| `discord_rpc_update` | Check GitHub Releases for a newer version (`check`) or install the latest release safely (`install`) |

---

## Updating

### Option 1: Ask Your Agent Directly

Paste either prompt into Antigravity:

- *"Check if there's an update for Discord Rich Presence"*
- *"Update my Discord Rich Presence plugin to the latest release"*

Antigravity calls `discord_rpc_update`, preserves your configuration in `${PLUGIN_DATA}` and any Windows `hook-report.cmd` setting in [`hooks.json`](hooks.json), and reminds you to restart Antigravity if an update was installed.

### Option 2: CLI

```bash
# Check for a newer GitHub Release
npm run check-update

# Download and install the latest release (or fast-forward a clean git install)
npm run update

# Or reinstall via Antigravity CLI
agy plugin install https://github.com/joshua-cislini/agy-discord-rpc
```

**Restart Antigravity** after updating so the new MCP server and hooks reload.

---

## How It Works

1. **Lifecycle Hooks:** [`hooks.json`](hooks.json) invokes [`scripts/hook-report.mjs`](scripts/hook-report.mjs) on `SessionStart`, `PreInvocation`, `PostToolUse`, `PostInvocation`, and `Stop`, recording the current phase, file, language, Git branch/remote, model, and session counters in `activity-state.json`.
2. **Background MCP Service:** [`scripts/mcp-server.mjs`](scripts/mcp-server.mjs) watches the plugin data directory, renders the activity payload according to your config and privacy rules, elects a single leader across open Antigravity windows, and sends `SET_ACTIVITY` updates over Discord's local IPC socket.
3. **Plugin Knowledge & Guardrails:** [`skills/discord-rpc/SKILL.md`](skills/discord-rpc/SKILL.md) and [`rules/AGENTS.md`](rules/AGENTS.md) guide Antigravity to use the `discord_rpc_*` tools, respect privacy filters, and follow Discord Rich Presence best practices.

### Persistent Data Location

Configuration (`config.json`), live state (`activity-state.json`), and leader lock (`leader.lock.json`) are stored in:

- **Windows:** `%USERPROFILE%\.gemini\antigravity\plugin_data\discord-rpc\`
- **macOS / Linux:** `~/.gemini/antigravity/plugin_data/discord-rpc/`

You can override this location with the `DISCORD_RPC_PLUGIN_DATA` (or `PLUGIN_DATA`) environment variable.

---

## Troubleshooting

- **Discord not detected:** Make sure Discord Desktop (Stable, PTB, or Canary) is running on the same machine. Web browser Discord does not expose local IPC pipes. Linux Snap and Flatpak socket paths are scanned automatically.
- **Windows without global `node` on `PATH`:** [`hooks.json`](hooks.json) runs `"node ./scripts/hook-report.mjs"` by default. If `node` is not installed globally on Windows, change the hook command in [`hooks.json`](hooks.json) to `".\\scripts\\hook-report.cmd"` ([`scripts/hook-report.cmd`](scripts/hook-report.cmd)) to fall back to Antigravity's bundled Node runtime (`ELECTRON_RUN_AS_NODE=1`).
- **Buttons aren't clickable when I test them myself:** Discord disables clicking your *own* Rich Presence buttons by design, have a friend or second account verify button links.
- **Custom Client ID rejected:** Confirm you copied the 17–20 digit numeric **Application ID** from the Discord Developer Portal (`General Information`), not a bot token or client secret.
- **Older Discord client rejects extended fields:** If Discord rejects `status_display_type`, `details_url`, `state_url`, `large_url`, or `small_url`, the IPC client automatically strips those fields and retries with classic Rich Presence so your status still appears.

---

## Development

Zero npm dependencies, pure Node.js (`>= 20`):

```bash
# Validate the Antigravity plugin manifest
agy plugin validate --strict .

# Run all test suites
npm test
# or directly:
node --test
```

---

## License

[MIT](LICENSE) © Joshua Cislini
