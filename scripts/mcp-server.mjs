#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLACEHOLDERS, PRESETS } from '../src/constants.mjs';
import { DiscordRpcService } from '../src/service.mjs';
import { checkForUpdate, installLatestUpdate } from '../src/updater.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

const SUPPORTED_MCP_VERSIONS = new Set([
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
]);
const DEFAULT_MCP_VERSION = '2025-03-26';

function readPluginVersion() {
  try {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8'),
    );
    if (typeof manifest?.version === 'string' && manifest.version.trim()) {
      return manifest.version.trim();
    }
  } catch {}
  return '1.0.0';
}

const TOOL_DEFINITIONS = [
  {
    name: 'discord_rpc_get_status',
    description:
      'Get live Discord Rich Presence connection status, connected user, active rendered activity, raw SET_ACTIVITY payload, current config, Best Practices lint report, presets, and recent logs.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'discord_rpc_preview',
    description:
      'Dry-run preview how a config patch or simulated activity state renders in Discord Rich Presence and run the Best Practices linter without saving changes.',
    inputSchema: {
      type: 'object',
      properties: {
        configPatch: {
          type: 'object',
          description: 'Optional partial config object to preview against current settings.',
        },
        simulatedState: {
          type: 'object',
          description: 'Optional partial state (e.g., phase, fileName, language, workspaceName, branch, subagents) to preview.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'discord_rpc_configure',
    description:
      'Update and persist any Discord Rich Presence settings (clientId, activityType 0/2/3/5, statusDisplayType 0/1/2, per-phase templates, clickable URLs, timestamps mode, large/small assets & per-language/phase images, up to 2 buttons, party counters, privacy rules, hiddenWorkspaces, idle behavior, advanced intervals) and immediately sync to Discord.',
    inputSchema: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        paused: { type: 'boolean' },
        clientId: { type: 'string', description: 'Discord Application ID (17-20 digits).' },
        activityType: { type: 'integer', enum: [0, 2, 3, 5] },
        statusDisplayType: { type: 'integer', enum: [0, 1, 2] },
        templates: { type: 'object' },
        urls: { type: 'object' },
        timestamps: { type: 'object' },
        assets: { type: 'object' },
        buttons: { type: 'array', items: { type: 'object' } },
        party: { type: 'object' },
        privacy: { type: 'object' },
        idle: { type: 'object' },
        advanced: { type: 'object' },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'discord_rpc_apply_preset',
    description:
      'Apply a built-in preset (detailed, minimal, privacy, showcase, focus) or a saved custom preset, or omit presetName to list all available presets and placeholders.',
    inputSchema: {
      type: 'object',
      properties: {
        presetName: {
          type: 'string',
          description: 'Preset ID to apply. Omit to list built-in and custom presets.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'discord_rpc_manage_presets',
    description:
      'Save current settings as a named custom preset, delete a custom preset, or reset configuration back to defaults (preserving clientId).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['save', 'delete', 'reset'] },
        name: { type: 'string', description: 'Custom preset name (for save/delete).' },
        description: { type: 'string', description: 'Optional description when saving a custom preset.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_rpc_set_override',
    description:
      'Pin a custom Rich Presence override message (with optional expiration in minutes, custom activityType/statusDisplayType, assets, and buttons), or clear the active override.',
    inputSchema: {
      type: 'object',
      properties: {
        clear: { type: 'boolean', description: 'Set true to clear the manual override.' },
        details: { type: 'string' },
        state: { type: 'string' },
        durationMinutes: { type: 'number', description: 'Optional auto-expiry duration in minutes.' },
        activityType: { type: 'integer', enum: [0, 2, 3, 5] },
        statusDisplayType: { type: 'integer', enum: [0, 1, 2] },
        largeImage: { type: 'string' },
        largeText: { type: 'string' },
        smallImage: { type: 'string' },
        smallText: { type: 'string' },
        buttons: { type: 'array', items: { type: 'object' } },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'discord_rpc_control',
    description:
      'Control Rich Presence runtime behavior: pause, resume, clear, reconnect, sync, reset_timer, or start_focus_timer (Pomodoro countdown).',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['pause', 'resume', 'clear', 'reconnect', 'sync', 'reset_timer', 'start_focus_timer'],
        },
        minutes: {
          type: 'number',
          description: 'Focus countdown duration in minutes when action is start_focus_timer (default 25).',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_rpc_update',
    description:
      'Check GitHub Releases for a newer version of the discord-rpc plugin (action: "check") or download and install the latest release safely (action: "install") while preserving user config and Windows hook customizations.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['check', 'install'],
          description: 'Whether to only check for updates ("check", default) or install the latest release ("install").',
        },
        force: {
          type: 'boolean',
          description: 'Reinstall even if already on the latest version (or override dirty git check).',
        },
      },
      additionalProperties: false,
    },
  },
];

function formatToolResult(structuredContent, summaryText) {
  return {
    content: [
      {
        type: 'text',
        text: summaryText || JSON.stringify(structuredContent, null, 2),
      },
    ],
    structuredContent,
  };
}

function summarizeStatus(status) {
  const conn = status.ipc.connected
    ? `Connected (${status.ipc.pipePath}) as ${status.ipc.user?.username || 'Discord user'}`
    : `Disconnected${status.lastError ? `: ${status.lastError}` : ''}`;
  const lintSummary = status.lint.ok
    ? `Lint OK (${status.lint.warnings.length} warnings, ${status.lint.tips.length} tips)`
    : `Lint Errors: ${status.lint.errors.join(' | ')}`;
  const act = status.rendered?.activity;
  const activityLine = status.rendered?.shouldClear
    ? `Cleared (${status.rendered.reason})`
    : `${status.rendered?.preview?.memberListText || 'Active'} | details="${act?.details || ''}" | state="${act?.state || ''}"`;

  return [
    `Discord IPC: ${conn}`,
    `Preset: ${status.config.preset} | Enabled: ${status.config.enabled} | Paused: ${status.config.paused}`,
    `Rendered: ${activityLine}`,
    `Audit: ${lintSummary}`,
  ].join('\n');
}

async function handleToolCall(service, name, args = {}) {
  switch (name) {
    case 'discord_rpc_get_status': {
      const status = service.getStatus();
      return formatToolResult({ ...status, placeholders: PLACEHOLDERS }, summarizeStatus(status));
    }
    case 'discord_rpc_preview': {
      const result = service.preview(args?.configPatch || null, args?.simulatedState || null);
      const act = result.rendered?.activity;
      const summary = result.rendered?.shouldClear
        ? `Preview: Cleared (${result.rendered.reason})`
        : `Preview: ${result.rendered?.preview?.memberListText} | details="${act?.details || ''}" | state="${act?.state || ''}" | Lint ok=${result.lint.ok}`;
      return formatToolResult(result, summary);
    }
    case 'discord_rpc_configure': {
      const status = await service.configure(args || {});
      return formatToolResult(status, summarizeStatus(status));
    }
    case 'discord_rpc_apply_preset': {
      if (!args?.presetName) {
        const status = service.getStatus();
        return formatToolResult(
          {
            currentPreset: status.config.preset,
            presets: status.presets,
            builtInDetails: PRESETS,
            placeholders: PLACEHOLDERS,
          },
          `Current preset: ${status.config.preset}\nBuilt-in: ${Object.keys(PRESETS).join(', ')}`,
        );
      }
      const status = await service.applyPreset(args.presetName);
      return formatToolResult(status, summarizeStatus(status));
    }
    case 'discord_rpc_manage_presets': {
      const status = await service.managePresets(args || {});
      return formatToolResult(status, summarizeStatus(status));
    }
    case 'discord_rpc_set_override': {
      const status = await service.setOverride(args || {});
      return formatToolResult(status, summarizeStatus(status));
    }
    case 'discord_rpc_control': {
      const status = await service.control(args || {});
      return formatToolResult(status, summarizeStatus(status));
    }
    case 'discord_rpc_update': {
      const action = args?.action === 'install' ? 'install' : 'check';
      if (action === 'install') {
        const result = await installLatestUpdate({
          pluginRoot: PLUGIN_ROOT,
          force: Boolean(args?.force),
        });
        if (!result.updated) {
          const reasonMsg = result.reason === 'dirty_git_worktree'
            ? result.error
            : `Already up to date (v${result.currentVersion}). Release: ${result.releaseUrl}`;
          return {
            isError: result.reason === 'dirty_git_worktree',
            content: [{ type: 'text', text: reasonMsg }],
            structuredContent: result,
          };
        }
        const lines = [
          `Updated discord-rpc: ${result.previousVersion} -> ${result.installedVersion} (${result.installType}).`,
          ...(result.preservedWindowsHook
            ? ['Preserved Windows hooks.json fallback (.\\scripts\\hook-report.cmd).']
            : []),
          `Release: ${result.releaseUrl}`,
          'Restart Antigravity to load the updated MCP server and hooks.',
        ];
        return formatToolResult(result, lines.join('\n'));
      }

      const result = await checkForUpdate({ pluginRoot: PLUGIN_ROOT });
      const summary = result.updateAvailable
        ? `Update available: ${result.currentVersion} -> ${result.latestVersion} (${result.latestTag})\nRelease: ${result.releaseUrl}\nRun discord_rpc_update with action="install" to update.`
        : `Already up to date (v${result.currentVersion}).\nRelease: ${result.releaseUrl}`;
      return formatToolResult(result, summary);
    }
    default:
      return {
        isError: true,
        content: [{ type: 'text', text: `Unknown tool: ${name}` }],
      };
  }
}

export function createMcpServer(service) {
  const serverVersion = readPluginVersion();
  let shuttingDown = false;
  let rawBuffer = Buffer.alloc(0);

  function debugLog(msg) {
    if (process.env.DISCORD_RPC_DEBUG === '1') {
      process.stderr.write(`[discord-rpc-mcp] ${msg}\n`);
    }
  }

  async function shutdown(reason) {
    if (shuttingDown) return;
    shuttingDown = true;
    debugLog(`Shutting down (${reason})`);
    try {
      await Promise.race([
        service.shutdown(),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
    } catch {}
    process.exit(0);
  }

  function writeResponse(payload, mode) {
    if (shuttingDown) return;
    try {
      const serialized = JSON.stringify(payload);
      if (mode === 'lsp') {
        const len = Buffer.byteLength(serialized, 'utf8');
        process.stdout.write(`Content-Length: ${len}\r\n\r\n${serialized}`);
      } else {
        process.stdout.write(`${serialized}\n`);
      }
    } catch (err) {
      if (err?.code === 'EPIPE' || err?.code === 'ERR_STREAM_DESTROYED') {
        void shutdown('broken-pipe');
      }
    }
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
    const method = String(msg.method || '');

    if (!hasId) {
      // Notifications (e.g., notifications/initialized, notifications/cancelled)
      return null;
    }

    const id = msg.id;

    if (method === 'initialize') {
      const requested = String(msg.params?.protocolVersion || '').trim();
      const protocolVersion = SUPPORTED_MCP_VERSIONS.has(requested)
        ? requested
        : DEFAULT_MCP_VERSION;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: 'discord-rpc',
            version: serverVersion,
          },
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: TOOL_DEFINITIONS },
      };
    }

    if (method === 'tools/call') {
      try {
        const result = await handleToolCall(service, msg.params?.name, msg.params?.arguments || {});
        return { jsonrpc: '2.0', id, result };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: err?.message || String(err) }],
          },
        };
      }
    }

    if (method === 'resources/list') {
      return { jsonrpc: '2.0', id, result: { resources: [] } };
    }

    if (method === 'resources/templates/list') {
      return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } };
    }

    if (method === 'prompts/list') {
      return { jsonrpc: '2.0', id, result: { prompts: [] } };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Method not found: ${method}`,
      },
    };
  }

  async function dispatch(parsed, mode) {
    if (Array.isArray(parsed)) {
      const replies = [];
      for (const item of parsed) {
        const res = await handleMessage(item);
        if (res) replies.push(res);
      }
      if (replies.length > 0) writeResponse(replies, mode);
      return;
    }
    const res = await handleMessage(parsed);
    if (res) writeResponse(res, mode);
  }

  function drainBuffer() {
    while (rawBuffer.length > 0) {
      const preview = rawBuffer.subarray(0, Math.min(rawBuffer.length, 64)).toString('utf8');
      if (/^Content-Length:/i.test(preview.trimStart())) {
        const crlfIdx = rawBuffer.indexOf('\r\n\r\n');
        const lfIdx = crlfIdx < 0 ? rawBuffer.indexOf('\n\n') : -1;
        const headerEnd = crlfIdx >= 0 ? crlfIdx : lfIdx;
        const sepLen = crlfIdx >= 0 ? 4 : 2;
        if (headerEnd < 0) return;

        const headerStr = rawBuffer.subarray(0, headerEnd).toString('utf8');
        const match = headerStr.match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          rawBuffer = rawBuffer.subarray(headerEnd + sepLen);
          continue;
        }
        const contentLen = Number(match[1]);
        const totalLen = headerEnd + sepLen + contentLen;
        if (rawBuffer.length < totalLen) return;

        const body = rawBuffer.subarray(headerEnd + sepLen, totalLen).toString('utf8');
        rawBuffer = rawBuffer.subarray(totalLen);
        try {
          void dispatch(JSON.parse(body), 'lsp');
        } catch (err) {
          debugLog(`JSON parse error (LSP): ${err.message}`);
        }
        continue;
      }

      const nlIdx = rawBuffer.indexOf(0x0a);
      if (nlIdx < 0) return;
      const line = rawBuffer.subarray(0, nlIdx).toString('utf8').trim();
      rawBuffer = rawBuffer.subarray(nlIdx + 1);
      if (!line) continue;
      try {
        void dispatch(JSON.parse(line), 'line');
      } catch (err) {
        debugLog(`JSON parse error (line): ${err.message}`);
      }
    }
  }

  process.stdin.on('data', (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    rawBuffer = rawBuffer.length === 0 ? buf : Buffer.concat([rawBuffer, buf]);
    drainBuffer();
  });
  process.stdin.on('end', () => void shutdown('stdin-end'));
  process.stdin.on('close', () => void shutdown('stdin-close'));
  process.stdout.on('error', (err) => {
    if (err?.code === 'EPIPE' || err?.code === 'ERR_STREAM_DESTROYED') {
      void shutdown('stdout-epipe');
    }
  });
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.stdin.resume();

  return { shutdown };
}

async function main() {
  const enableIpc = process.env.DISCORD_RPC_DISABLE_IPC !== '1';
  const service = new DiscordRpcService({ enableIpc });
  await service.start();
  createMcpServer(service);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    if (process.env.DISCORD_RPC_DEBUG === '1') {
      process.stderr.write(`[discord-rpc-mcp] Fatal: ${err?.stack || err}\n`);
    }
    process.exit(1);
  });
}
