import fs from 'node:fs';
import path from 'node:path';
import {
  applyPresetToConfig,
  deepMergeConfig,
  deleteCustomPreset,
  lintConfigAndPayload,
  loadConfig,
  resolveDataDir,
  saveConfig,
  saveCustomPreset,
  writeJsonAtomic,
} from './config.mjs';
import { DEFAULT_CLIENT_ID, PRESETS } from './constants.mjs';
import { DiscordIpcClient } from './ipc-client.mjs';
import { fetchActiveConversation } from './ls-poller.mjs';
import { renderPresence } from './renderer.mjs';
import { getStateFilePath, readActivityState, updateActivityState } from './state.mjs';

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export class DiscordRpcService {
  constructor(options = {}) {
    this.env = options.env || process.env;
    this.dataDir = options.dataDir || resolveDataDir(this.env);
    this.lockPath = path.join(this.dataDir, 'leader.lock.json');
    this.enableIpc = options.enableIpc !== false;
    this.ipc = options.ipcClient || new DiscordIpcClient({
      env: this.env,
      pipePaths: options.pipePaths,
    });

    this.config = loadConfig(this.dataDir, this.env);
    this.state = readActivityState(this.dataDir);
    this.lsInfo = null;
    this.lastRendered = null;
    this.lastSyncAtMs = 0;
    this.lastError = '';
    this.isLeader = false;
    this.started = false;
    this.shuttingDown = false;

    this.logs = [];
    this.watchers = [];
    this.pollTimer = null;
    this.idleTimer = null;
    this.reconnectTimer = null;
    this.reconnectAttempt = 0;
    this.syncPromise = null;

    this.ipc.on('ready', ({ pipePath, user }) => {
      this.reconnectAttempt = 0;
      this.lastError = '';
      this.#log('info', `Connected to Discord IPC (${pipePath}) as ${user?.username || 'unknown'}`);
    });

    this.ipc.on('fallback', ({ originalError }) => {
      this.#log('warn', `Older Discord client fallback activated (${originalError})`);
    });

    this.ipc.on('disconnected', ({ reason }) => {
      this.#log('warn', `Discord IPC disconnected: ${reason}`);
      if (this.started && !this.shuttingDown) {
        this.#scheduleReconnect();
      }
    });

    this.ipc.on('error', (err) => {
      this.lastError = err?.message || String(err);
      this.#log('error', `Discord IPC error: ${this.lastError}`);
    });
  }

  #log(level, message) {
    const entry = {
      ts: new Date().toISOString(),
      level,
      message: String(message),
    };
    this.logs.push(entry);
    if (this.logs.length > 50) {
      this.logs.splice(0, this.logs.length - 50);
    }
  }

  async start() {
    if (this.started) return;
    this.started = true;
    fs.mkdirSync(this.dataDir, { recursive: true });
    const becameLeaderOnStart = this.#acquireOrCheckLeader();
    if (becameLeaderOnStart) {
      this.#resetSessionState();
    }

    this.ipc.setMinUpdateIntervalMs(this.config.advanced?.minUpdateIntervalMs || 15000);

    try {
      const watcher = fs.watch(this.dataDir, (_, filename) => {
        if (!filename || filename === 'config.json' || filename === 'activity-state.json') {
          void this.sync({ immediate: false });
        }
      });
      watcher.unref?.();
      this.watchers.push(watcher);
    } catch {
      // Fallback poll handles environments without fs.watch
    }

    this.pollTimer = setInterval(() => {
      this.#acquireOrCheckLeader();
      void this.sync({ immediate: false });
    }, 2500);
    this.pollTimer.unref?.();

    this.idleTimer = setInterval(() => {
      void this.sync({ immediate: false });
    }, 5000);
    this.idleTimer.unref?.();

    await this.sync({ immediate: true });
  }

  #acquireOrCheckLeader() {
    try {
      if (fs.existsSync(this.lockPath)) {
        const raw = JSON.parse(fs.readFileSync(this.lockPath, 'utf8'));
        if (raw && raw.pid && raw.pid !== process.pid && isPidAlive(raw.pid)) {
          this.isLeader = false;
          return false;
        }
      }
      writeJsonAtomic(this.lockPath, {
        pid: process.pid,
        acquiredAtMs: Date.now(),
      });
      this.isLeader = true;
      return true;
    } catch {
      this.isLeader = true;
      return true;
    }
  }

  #releaseLeader() {
    if (!this.isLeader) return;
    try {
      if (fs.existsSync(this.lockPath)) {
        const raw = JSON.parse(fs.readFileSync(this.lockPath, 'utf8'));
        if (raw?.pid === process.pid) {
          fs.unlinkSync(this.lockPath);
        }
      }
    } catch {}
    this.isLeader = false;
  }

  #scheduleReconnect() {
    if (this.reconnectTimer || !this.enableIpc || this.shuttingDown) return;
    if (!this.config.enabled || this.config.paused || !this.config.clientId) return;

    const baseMs = Number(this.config.advanced?.reconnectIntervalMs || 5000);
    const invalidId = !/^\d{17,20}$/.test(String(this.config.clientId || '').trim());
    const delay = invalidId
      ? 30000
      : Math.min(30000, baseMs * Math.pow(2, Math.min(3, this.reconnectAttempt)));
    this.reconnectAttempt += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.sync({ immediate: true });
    }, delay);
    this.reconnectTimer.unref?.();
  }

  async sync({ immediate = false, forceReconnect = false } = {}) {
    if (this.shuttingDown) return this.getStatus();
    if (this.syncPromise) return await this.syncPromise;

    this.syncPromise = this.#runSync({ immediate, forceReconnect }).finally(() => {
      this.syncPromise = null;
    });
    return await this.syncPromise;
  }

  async #runSync({ immediate, forceReconnect }) {
    this.config = loadConfig(this.dataDir, this.env);
    this.state = readActivityState(this.dataDir);
    this.ipc.setMinUpdateIntervalMs(this.config.advanced?.minUpdateIntervalMs || 15000);

    if (
      this.config.advanced?.pollLsConversation &&
      this.config.privacy?.allowConversationTitle &&
      !this.config.privacy?.privacyMode
    ) {
      const conv = await fetchActiveConversation(this.env, this.state.conversationId);
      if (conv) this.lsInfo = conv;
    }

    const rendered = renderPresence(this.config, this.state, this.lsInfo, Date.now());
    this.lastRendered = rendered;

    if (!this.enableIpc || !this.isLeader) {
      return this.getStatus();
    }

    if (rendered.shouldClear) {
      if (this.ipc.connected) {
        try {
          await this.ipc.clearActivity();
          this.lastSyncAtMs = Date.now();
          this.#log('info', `Cleared Discord Rich Presence (${rendered.reason})`);
        } catch (err) {
          this.lastError = err?.message || String(err);
          this.#log('error', `Failed to clear presence: ${this.lastError}`);
        }
      }
      return this.getStatus();
    }

    const clientId = String(this.config.clientId || '').trim();
    if (!/^\d{17,20}$/.test(clientId)) {
      if (this.ipc.connected) {
        await this.ipc.disconnect();
      }
      return this.getStatus();
    }

    try {
      if (forceReconnect || !this.ipc.connected || this.ipc.clientId !== clientId) {
        await this.ipc.connect(clientId);
      }
      const res = await this.ipc.scheduleActivity(rendered.activity, { immediate });
      if (!res?.skipped) {
        this.lastSyncAtMs = Date.now();
        this.lastError = '';
        if (res?.ok) {
          this.#log('info', `Updated presence (${rendered.effectivePhase})`);
        }
      }
    } catch (err) {
      this.lastError = err?.message || String(err);
      this.#log('warn', `Sync error: ${this.lastError}`);
      this.#scheduleReconnect();
    }

    return this.getStatus();
  }

  getStatus() {
    this.config = loadConfig(this.dataDir, this.env);
    this.state = readActivityState(this.dataDir);
    const rendered = this.lastRendered || renderPresence(this.config, this.state, this.lsInfo, Date.now());
    const lint = lintConfigAndPayload(this.config, rendered);

    return {
      dataDir: this.dataDir,
      isLeader: this.isLeader,
      ipc: this.ipc.getStatus(),
      lastSyncAtMs: this.lastSyncAtMs,
      lastError: this.lastError,
      config: this.config,
      state: this.state,
      rendered,
      lint,
      presets: {
        builtIn: Object.entries(PRESETS).map(([id, p]) => ({
          id,
          label: p.label,
          description: p.description,
        })),
        custom: Object.entries(this.config.customPresets || {}).map(([id, p]) => ({
          id,
          label: p.label || id,
          description: p.description || '',
          savedAt: p.savedAt || '',
        })),
      },
      logs: [...this.logs],
    };
  }

  preview(patch = null, simulatedState = null) {
    const baseConfig = loadConfig(this.dataDir, this.env);
    const baseState = readActivityState(this.dataDir);
    const mergedConfig = patch ? deepMergeConfig(baseConfig, patch) : baseConfig;
    const mergedState = simulatedState ? { ...baseState, ...simulatedState } : baseState;
    const rendered = renderPresence(mergedConfig, mergedState, this.lsInfo, Date.now());
    const lint = lintConfigAndPayload(mergedConfig, rendered);
    return {
      rendered,
      lint,
      effectiveConfig: mergedConfig,
    };
  }

  async configure(patch) {
    const current = loadConfig(this.dataDir, this.env);
    const updated = saveConfig(this.dataDir, deepMergeConfig(current, patch), this.env);
    this.config = updated;
    this.#log('info', 'Saved updated Rich Presence configuration');
    return await this.sync({ immediate: true });
  }

  async applyPreset(presetName) {
    const current = loadConfig(this.dataDir, this.env);
    const next = applyPresetToConfig(current, presetName);
    this.config = saveConfig(this.dataDir, next, this.env);
    this.#log('info', `Applied preset "${presetName}"`);
    return await this.sync({ immediate: true });
  }

  async managePresets({ action, name, description }) {
    const current = loadConfig(this.dataDir, this.env);
    if (action === 'save') {
      this.config = saveConfig(this.dataDir, saveCustomPreset(current, name, description), this.env);
      this.#log('info', `Saved custom preset "${name}"`);
    } else if (action === 'delete') {
      this.config = saveConfig(this.dataDir, deleteCustomPreset(current, name), this.env);
      this.#log('info', `Deleted custom preset "${name}"`);
    } else if (action === 'reset') {
      const preservedClientId = current.clientId || DEFAULT_CLIENT_ID;
      this.config = saveConfig(this.dataDir, { clientId: preservedClientId }, this.env);
      this.#log('info', 'Reset Rich Presence configuration to defaults');
    } else {
      throw new Error(`Unknown preset action "${action}". Expected "save", "delete", or "reset".`);
    }
    return await this.sync({ immediate: true });
  }

  async setOverride(overrideInput = {}) {
    const current = loadConfig(this.dataDir, this.env);
    if (overrideInput.clear) {
      this.config = saveConfig(
        this.dataDir,
        deepMergeConfig(current, {
          override: {
            active: false,
            expiresAtMs: null,
          },
        }),
        this.env,
      );
      this.#log('info', 'Cleared manual Rich Presence override');
      return await this.sync({ immediate: true });
    }

    const durationMinutes = Number(overrideInput.durationMinutes);
    const expiresAtMs =
      Number.isFinite(durationMinutes) && durationMinutes > 0
        ? Date.now() + durationMinutes * 60 * 1000
        : null;

    const patch = {
      override: {
        active: true,
        expiresAtMs,
        details: overrideInput.details ?? current.override?.details ?? '',
        state: overrideInput.state ?? current.override?.state ?? '',
        activityType: overrideInput.activityType ?? null,
        statusDisplayType: overrideInput.statusDisplayType ?? null,
        largeImage: overrideInput.largeImage ?? '',
        largeText: overrideInput.largeText ?? '',
        smallImage: overrideInput.smallImage ?? '',
        smallText: overrideInput.smallText ?? '',
        buttons: Array.isArray(overrideInput.buttons) ? overrideInput.buttons : [],
      },
    };
    this.config = saveConfig(this.dataDir, deepMergeConfig(current, patch), this.env);
    this.#log('info', 'Activated manual Rich Presence override');
    return await this.sync({ immediate: true });
  }

  async control({ action, minutes }) {
    const current = loadConfig(this.dataDir, this.env);
    if (action === 'pause') {
      this.config = saveConfig(this.dataDir, deepMergeConfig(current, { paused: true }), this.env);
      this.#log('info', 'Paused Rich Presence broadcasting');
    } else if (action === 'resume') {
      this.config = saveConfig(this.dataDir, deepMergeConfig(current, { paused: false }), this.env);
      this.#log('info', 'Resumed Rich Presence broadcasting');
    } else if (action === 'clear') {
      if (this.ipc.connected) {
        await this.ipc.clearActivity();
      }
      this.#log('info', 'Cleared active Rich Presence');
      return this.getStatus();
    } else if (action === 'reconnect') {
      return await this.sync({ immediate: true, forceReconnect: true });
    } else if (action === 'sync') {
      return await this.sync({ immediate: true });
    } else if (action === 'reset_timer') {
      const now = Date.now();
      const state = readActivityState(this.dataDir, now);
      state.sessionStartedAtMs = now;
      state.workspaceStartedAtMs = now;
      state.fileStartedAtMs = now;
      state.turnStartedAtMs = now;
      writeJsonAtomic(getStateFilePath(this.dataDir), state);
      this.#log('info', 'Reset session timers');
    } else if (action === 'start_focus_timer') {
      const mins = Number.isFinite(Number(minutes)) && Number(minutes) > 0 ? Number(minutes) : 25;
      const countdownEndMs = Date.now() + mins * 60 * 1000;
      this.config = saveConfig(
        this.dataDir,
        deepMergeConfig(current, {
          paused: false,
          timestamps: { mode: 'countdown', countdownEndMs },
        }),
        this.env,
      );
      this.#log('info', `Started ${mins}-minute focus countdown timer`);
    } else {
      throw new Error(
        `Unknown control action "${action}". Expected one of: pause, resume, clear, reconnect, sync, reset_timer, start_focus_timer.`,
      );
    }
    return await this.sync({ immediate: true });
  }

  recordHookPayload(payload) {
    this.state = updateActivityState(this.dataDir, payload);
    return this.state;
  }

  async shutdown() {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    for (const w of this.watchers) {
      try {
        w.close();
      } catch {}
    }
    this.watchers = [];
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.isLeader && this.ipc.connected) {
      try {
        await Promise.race([
          this.ipc.clearActivity(),
          new Promise((r) => setTimeout(r, 600)),
        ]);
      } catch {}
    }
    try {
      await this.ipc.disconnect();
    } catch {}
    this.#releaseLeader();
  }

  #resetSessionState(now = Date.now()) {
    const state = readActivityState(this.dataDir, now);
    state.sessionStartedAtMs = now;
    state.workspaceStartedAtMs = now;
    state.fileStartedAtMs = now;
    state.turnStartedAtMs = now;
    state.lastEventAtMs = now;
    state.idleSinceMs = null;
    if (state.phase === 'idle') {
      state.phase = 'working';
    }
    state.filesTouched = [];
    state.toolsCount = 0;
    state.invocations = 0;
    state.subagents = 0;
    writeJsonAtomic(getStateFilePath(this.dataDir), state);
    this.state = state;
  }
}
