import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readActivityState } from '../src/state.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const HOOK_SCRIPT = path.join(PLUGIN_ROOT, 'scripts', 'hook-report.mjs');
const HOOK_CMD = path.join(PLUGIN_ROOT, 'scripts', 'hook-report.cmd');

const tempDirs = [];
function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'discord-rpc-hook-test-'));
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

function runChild(cmd, args, { cwd, env, stdinJson }) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    if (stdinJson !== undefined) {
      child.stdin.write(typeof stdinJson === 'string' ? stdinJson : JSON.stringify(stdinJson));
    }
    child.stdin.end();
  });
}

describe('hook-report lifecycle runner', () => {
  it('processes SessionStart, PreInvocation, PostToolUse, and Stop payloads cleanly', async () => {
    const dataDir = makeTempDir();
    const env = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      DISCORD_RPC_PLUGIN_DATA: dataDir,
    };

    const sessionRes = await runChild(process.execPath, [HOOK_SCRIPT], {
      cwd: PLUGIN_ROOT,
      env,
      stdinJson: {
        hookEventName: 'SessionStart',
        conversationId: 'conv-1',
        workspacePaths: [PLUGIN_ROOT],
        modelName: 'gemini-4-neon',
      },
    });
    assert.equal(sessionRes.code, 0);
    assert.equal(sessionRes.stdout.trim(), '{}');

    const preRes = await runChild(process.execPath, [HOOK_SCRIPT], {
      cwd: PLUGIN_ROOT,
      env,
      stdinJson: {
        hookEventName: 'PreInvocation',
        conversationId: 'conv-1',
        workspacePaths: [PLUGIN_ROOT],
        modelName: 'gemini-4-neon',
        lastUserInput: 'Implement Discord RPC',
      },
    });
    assert.equal(preRes.code, 0);
    assert.equal(preRes.stdout.trim(), '{}');

    const toolRes = await runChild(process.execPath, [HOOK_SCRIPT], {
      cwd: PLUGIN_ROOT,
      env,
      stdinJson: {
        hookEventName: 'PostToolUse',
        conversationId: 'conv-1',
        workspacePaths: [PLUGIN_ROOT],
        modelName: 'gemini-4-neon',
        toolCall: {
          name: 'edit_file',
          args: { Path: path.join(PLUGIN_ROOT, 'src', 'renderer.mjs') },
        },
      },
    });
    assert.equal(toolRes.code, 0);
    assert.equal(toolRes.stdout.trim(), '{}');

    let state = readActivityState(dataDir);
    assert.equal(state.phase, 'editing');
    assert.equal(state.workspaceName, path.basename(PLUGIN_ROOT));
    assert.equal(state.fileName, 'renderer.mjs');
    assert.equal(state.language, 'JavaScript');
    assert.equal(state.toolsCount, 1);
    assert.equal(state.invocations, 1);

    const stopRes = await runChild(process.execPath, [HOOK_SCRIPT], {
      cwd: PLUGIN_ROOT,
      env,
      stdinJson: {
        hookEventName: 'Stop',
        conversationId: 'conv-1',
        workspacePaths: [PLUGIN_ROOT],
      },
    });
    assert.equal(stopRes.code, 0);
    assert.equal(stopRes.stdout.trim(), '{}');
    state = readActivityState(dataDir);
    assert.equal(state.phase, 'idle');
  });

  it('always returns {} on invalid stdin without crashing', async () => {
    const dataDir = makeTempDir();
    const res = await runChild(process.execPath, [HOOK_SCRIPT], {
      cwd: PLUGIN_ROOT,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DISCORD_RPC_PLUGIN_DATA: dataDir },
      stdinJson: '{not-valid-json',
    });
    assert.equal(res.code, 0);
    assert.equal(res.stdout.trim(), '{}');
  });

  if (process.platform === 'win32') {
    it('runs cleanly via Windows cmd /c hook-report.cmd launcher', async () => {
      const dataDir = makeTempDir();
      const res = await runChild('cmd.exe', ['/c', HOOK_CMD], {
        cwd: PLUGIN_ROOT,
        env: { ...process.env, DISCORD_RPC_PLUGIN_DATA: dataDir },
        stdinJson: {
          hookEventName: 'PostToolUse',
          workspacePaths: [PLUGIN_ROOT],
          toolCall: {
            name: 'read_file',
            args: { Path: path.join(PLUGIN_ROOT, 'plugin.json') },
          },
        },
      });
      assert.equal(res.code, 0);
      assert.equal(res.stdout.trim(), '{}');
      const state = readActivityState(dataDir);
      assert.equal(state.phase, 'reading');
      assert.equal(state.fileName, 'plugin.json');
      assert.equal(state.language, 'JSON');
    });
  }
});
