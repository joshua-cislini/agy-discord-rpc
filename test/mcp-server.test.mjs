import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const SERVER_SCRIPT = path.join(PLUGIN_ROOT, 'scripts', 'mcp-server.mjs');

const tempDirs = [];
function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'discord-rpc-mcp-test-'));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

describe('MCP stdio server', () => {
  it('handles initialize, tools/list, and all customization tools cleanly', async () => {
    const dataDir = makeTempDir();
    const child = spawn(process.execPath, [SERVER_SCRIPT], {
      cwd: PLUGIN_ROOT,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        DISCORD_RPC_PLUGIN_DATA: dataDir,
        DISCORD_RPC_DISABLE_IPC: '1',
      },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const pending = new Map();
    let buffer = '';

    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let nlIdx;
      while ((nlIdx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nlIdx).trim();
        buffer = buffer.slice(nlIdx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id !== undefined && pending.has(msg.id)) {
          const resolve = pending.get(msg.id);
          pending.delete(msg.id);
          resolve(msg);
        }
      }
    });

    function rpc(id, method, params = {}) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`RPC timeout for ${method}`)), 4000);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    }

    const initResp = await rpc(1, 'initialize', { protocolVersion: '2025-03-26' });
    assert.equal(initResp.result.serverInfo.name, 'discord-rpc');

    const toolsResp = await rpc(2, 'tools/list');
    const toolNames = toolsResp.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('discord_rpc_get_status'));
    assert.ok(toolNames.includes('discord_rpc_preview'));
    assert.ok(toolNames.includes('discord_rpc_configure'));
    assert.ok(toolNames.includes('discord_rpc_apply_preset'));
    assert.ok(toolNames.includes('discord_rpc_manage_presets'));
    assert.ok(toolNames.includes('discord_rpc_set_override'));
    assert.ok(toolNames.includes('discord_rpc_control'));
    assert.ok(toolNames.includes('discord_rpc_update'));

    const statusResp = await rpc(3, 'tools/call', {
      name: 'discord_rpc_get_status',
      arguments: {},
    });
    assert.equal(statusResp.result.structuredContent.config.preset, 'detailed');

    const previewResp = await rpc(4, 'tools/call', {
      name: 'discord_rpc_preview',
      arguments: {
        configPatch: { activityType: 3, statusDisplayType: 2 },
        simulatedState: { phase: 'editing', fileName: 'app.ts', workspaceName: 'demo' },
      },
    });
    assert.equal(previewResp.result.structuredContent.rendered.activity.type, 3);
    assert.equal(previewResp.result.structuredContent.rendered.activity.details, 'Editing app.ts');

    const configResp = await rpc(5, 'tools/call', {
      name: 'discord_rpc_configure',
      arguments: { clientId: '123456789012345678', activityType: 5 },
    });
    assert.equal(configResp.result.structuredContent.config.clientId, '123456789012345678');
    assert.equal(configResp.result.structuredContent.config.activityType, 5);

    const presetResp = await rpc(6, 'tools/call', {
      name: 'discord_rpc_apply_preset',
      arguments: { presetName: 'showcase' },
    });
    assert.equal(presetResp.result.structuredContent.config.preset, 'showcase');

    const overrideResp = await rpc(7, 'tools/call', {
      name: 'discord_rpc_set_override',
      arguments: { details: 'Live demo', state: 'Building plugin', durationMinutes: 30 },
    });
    assert.equal(overrideResp.result.structuredContent.config.override.active, true);
    assert.equal(overrideResp.result.structuredContent.rendered.activity.details, 'Live demo');

    const controlResp = await rpc(8, 'tools/call', {
      name: 'discord_rpc_control',
      arguments: { action: 'start_focus_timer', minutes: 25 },
    });
    assert.equal(controlResp.result.structuredContent.config.timestamps.mode, 'countdown');

    const exitPromise = new Promise((resolve) => child.on('close', resolve));
    child.stdin.end();
    const exitCode = await exitPromise;
    assert.equal(exitCode, 0);
  });
});
