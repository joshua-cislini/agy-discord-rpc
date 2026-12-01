import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { writeJsonAtomic } from '../src/config.mjs';
import { DiscordRpcService } from '../src/service.mjs';
import { getStateFilePath, readActivityState } from '../src/state.mjs';

const tempDirs = [];
function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'discord-rpc-svc-test-'));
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

describe('DiscordRpcService session lifecycle', () => {
  it('resets stale session timers and counters on fresh leader startup', async () => {
    const dataDir = makeTempDir();
    const staleMs = Date.now() - 5 * 60 * 60 * 1000;

    writeJsonAtomic(getStateFilePath(dataDir), {
      sessionStartedAtMs: staleMs,
      workspaceStartedAtMs: staleMs,
      fileStartedAtMs: staleMs,
      turnStartedAtMs: staleMs,
      lastEventAtMs: staleMs,
      idleSinceMs: staleMs + 1000,
      phase: 'idle',
      workspaceName: 'my-app',
      filesTouched: ['old.ts'],
      toolsCount: 15,
      invocations: 4,
      subagents: 2,
    });

    // Dead PID simulates an ungraceful exit / OS reboot leaving a stale lock file
    writeJsonAtomic(path.join(dataDir, 'leader.lock.json'), {
      pid: 999999,
      acquiredAtMs: staleMs,
    });

    const beforeStartMs = Date.now();
    const service = new DiscordRpcService({ dataDir, enableIpc: false });
    await service.start();

    try {
      assert.equal(service.isLeader, true);
      const state = readActivityState(dataDir);
      assert.ok(state.sessionStartedAtMs >= beforeStartMs);
      assert.ok(state.workspaceStartedAtMs >= beforeStartMs);
      assert.ok(state.fileStartedAtMs >= beforeStartMs);
      assert.ok(state.turnStartedAtMs >= beforeStartMs);
      assert.equal(state.idleSinceMs, null);
      assert.equal(state.phase, 'working');
      assert.equal(state.toolsCount, 0);
      assert.equal(state.invocations, 0);
      assert.equal(state.subagents, 0);
      assert.deepEqual(state.filesTouched, []);
      assert.equal(state.workspaceName, 'my-app');
    } finally {
      await service.shutdown();
    }
  });

  it('preserves ongoing session timer when a live leader already exists', async () => {
    const dataDir = makeTempDir();
    const oldMs = Date.now() - 20 * 60 * 1000;

    writeJsonAtomic(getStateFilePath(dataDir), {
      sessionStartedAtMs: oldMs,
      workspaceStartedAtMs: oldMs,
      fileStartedAtMs: oldMs,
      turnStartedAtMs: oldMs,
      lastEventAtMs: oldMs,
      phase: 'editing',
      toolsCount: 7,
    });

    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
      stdio: 'ignore',
    });

    const service = new DiscordRpcService({ dataDir, enableIpc: false });
    try {
      writeJsonAtomic(path.join(dataDir, 'leader.lock.json'), {
        pid: child.pid,
        acquiredAtMs: oldMs,
      });

      await service.start();
      assert.equal(service.isLeader, false);
      const state = readActivityState(dataDir);
      assert.equal(state.sessionStartedAtMs, oldMs);
      assert.equal(state.toolsCount, 7);
    } finally {
      await service.shutdown();
      try {
        child.kill();
      } catch {}
    }
  });
});
