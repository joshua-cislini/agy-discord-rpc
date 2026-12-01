import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import path from 'node:path';

export const IPC_OPCODES = Object.freeze({
  HANDSHAKE: 0,
  FRAME: 1,
  CLOSE: 2,
  PING: 3,
  PONG: 4,
});

/**
 * Encode a Discord IPC binary frame: [uint32le opcode][uint32le length][utf8 json].
 */
export function encodeFrame(opcode, payloadObj) {
  const json = typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj);
  const body = Buffer.from(json, 'utf8');
  const packet = Buffer.allocUnsafe(8 + body.length);
  packet.writeUInt32LE(opcode >>> 0, 0);
  packet.writeUInt32LE(body.length >>> 0, 4);
  body.copy(packet, 8);
  return packet;
}

/**
 * Decode as many complete Discord IPC frames as available from buffer.
 */
export function decodeFrames(buffer) {
  const frames = [];
  let offset = 0;

  while (buffer.length - offset >= 8) {
    const opcode = buffer.readUInt32LE(offset);
    const length = buffer.readUInt32LE(offset + 4);
    if (length > 16 * 1024 * 1024) {
      throw new Error(`Discord IPC frame too large: ${length} bytes`);
    }
    if (buffer.length - offset < 8 + length) {
      break;
    }
    const bodyStr = buffer.subarray(offset + 8, offset + 8 + length).toString('utf8');
    let payload = null;
    try {
      payload = JSON.parse(bodyStr);
    } catch {
      payload = bodyStr;
    }
    frames.push({ opcode, payload });
    offset += 8 + length;
  }

  return {
    frames,
    remainder: offset === 0 ? buffer : buffer.subarray(offset),
  };
}

/**
 * Enumerate candidate Discord IPC pipe / socket paths across Windows, macOS, and Linux (incl. Snap/Flatpak).
 */
export function getCandidatePipePaths(platform = process.platform, env = process.env) {
  const paths = [];
  if (platform === 'win32') {
    for (let i = 0; i < 10; i++) {
      paths.push(`\\\\.\\pipe\\discord-ipc-${i}`);
    }
    return paths;
  }

  const baseDirs = [];
  for (const key of ['XDG_RUNTIME_DIR', 'TMPDIR', 'TMP', 'TEMP']) {
    const val = String(env?.[key] || '').trim();
    if (val) baseDirs.push(val);
  }
  baseDirs.push('/tmp');

  const uniqueDirs = Array.from(new Set(baseDirs));
  const subdirs = ['', 'snap.discord', 'app/com.discordapp.Discord'];

  for (let i = 0; i < 10; i++) {
    for (const dir of uniqueDirs) {
      for (const sub of subdirs) {
        paths.push(sub ? path.join(dir, sub, `discord-ipc-${i}`) : path.join(dir, `discord-ipc-${i}`));
      }
    }
  }
  return Array.from(new Set(paths));
}

/**
 * Strip newer Discord Rich Presence fields for automatic fallback on older Discord desktop clients.
 */
export function stripExtendedFields(activity) {
  if (!activity || typeof activity !== 'object') return activity;
  const copy = { ...activity };
  delete copy.status_display_type;
  delete copy.details_url;
  delete copy.state_url;
  if (copy.assets && typeof copy.assets === 'object') {
    const assetsCopy = { ...copy.assets };
    delete assetsCopy.large_url;
    delete assetsCopy.small_url;
    copy.assets = assetsCopy;
  }
  return copy;
}

function hasExtendedFields(activity) {
  if (!activity || typeof activity !== 'object') return false;
  if (
    activity.status_display_type !== undefined ||
    activity.details_url !== undefined ||
    activity.state_url !== undefined
  ) {
    return true;
  }
  return Boolean(activity.assets && (activity.assets.large_url !== undefined || activity.assets.small_url !== undefined));
}

export class DiscordIpcClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.platform = options.platform || process.platform;
    this.env = options.env || process.env;
    this.customPipePaths = Array.isArray(options.pipePaths) ? options.pipePaths : null;
    this.pid = Number.isInteger(options.pid) ? options.pid : process.pid;
    this.requestTimeoutMs = Number(options.requestTimeoutMs) || 4000;

    this.socket = null;
    this.connected = false;
    this.connecting = false;
    this.clientId = '';
    this.pipePath = '';
    this.user = null;
    this.rxBuffer = Buffer.alloc(0);
    this.pending = new Map();

    // Rate-limit & deduplication state
    this.minUpdateIntervalMs = Number(options.minUpdateIntervalMs) || 15000;
    this.lastSentAtMs = 0;
    this.lastSentPayloadJson = null;
    this.queuedActivity = undefined;
    this.hasQueuedActivity = false;
    this.queueTimer = null;
  }

  getStatus() {
    return {
      connected: this.connected,
      connecting: this.connecting,
      clientId: this.clientId,
      pipePath: this.pipePath,
      user: this.user,
    };
  }

  setMinUpdateIntervalMs(ms) {
    const val = Number(ms);
    if (Number.isFinite(val) && val >= 500) {
      this.minUpdateIntervalMs = val;
    }
  }

  async connect(clientId) {
    const id = String(clientId || '').trim();
    if (!id) {
      throw new Error('Cannot connect to Discord IPC without a Client ID');
    }
    if (this.connected && this.clientId === id) {
      return this.user;
    }
    if (this.connected || this.connecting) {
      await this.disconnect();
    }

    this.connecting = true;
    this.clientId = id;
    const candidates = this.customPipePaths || getCandidatePipePaths(this.platform, this.env);

    let lastErr = null;
    try {
      for (const candidate of candidates) {
        try {
          const user = await this.#tryConnectPipe(candidate, id);
          this.pipePath = candidate;
          this.connected = true;
          this.connecting = false;
          this.user = user;
          this.lastSentPayloadJson = null;
          this.emit('ready', { pipePath: candidate, user });
          return user;
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr || new Error('Discord IPC pipe not found (is Discord Desktop running?)');
    } finally {
      this.connecting = false;
    }
  }

  #tryConnectPipe(pipePath, clientId) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let rx = Buffer.alloc(0);
      const sock = net.createConnection(pipePath);

      const cleanupListeners = () => {
        sock.removeListener('connect', onConnect);
        sock.removeListener('data', onHandshakeData);
        sock.removeListener('error', onError);
        sock.removeListener('close', onClose);
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        try {
          sock.destroy();
        } catch {}
        reject(new Error(`Discord IPC handshake timeout on ${pipePath}`));
      }, this.requestTimeoutMs);
      timer.unref?.();

      const onError = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupListeners();
        try {
          sock.destroy();
        } catch {}
        reject(err);
      };

      const onClose = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupListeners();
        reject(new Error(`Discord IPC socket closed during handshake on ${pipePath}`));
      };

      const onConnect = () => {
        try {
          sock.write(encodeFrame(IPC_OPCODES.HANDSHAKE, { v: 1, client_id: clientId }));
        } catch (err) {
          onError(err);
        }
      };

      const onHandshakeData = (chunk) => {
        rx = rx.length === 0 ? chunk : Buffer.concat([rx, chunk]);
        try {
          const decoded = decodeFrames(rx);
          rx = decoded.remainder;
          for (let i = 0; i < decoded.frames.length; i++) {
            const frame = decoded.frames[i];
            if (frame.opcode === IPC_OPCODES.CLOSE) {
              const msg = frame.payload?.message || 'Discord rejected handshake (check Client ID)';
              onError(new Error(msg));
              return;
            }
            if (frame.opcode === IPC_OPCODES.FRAME && frame.payload) {
              if (frame.payload.evt === 'ERROR') {
                onError(new Error(frame.payload.data?.message || 'Discord IPC handshake error'));
                return;
              }
              if (frame.payload.cmd === 'DISPATCH' && frame.payload.evt === 'READY') {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                cleanupListeners();
                const trailingFrames = decoded.frames.slice(i + 1);
                this.#attachLiveSocket(sock, rx, trailingFrames);
                resolve(frame.payload.data?.user || null);
                return;
              }
            }
          }
        } catch (err) {
          onError(err);
        }
      };

      sock.on('connect', onConnect);
      sock.on('data', onHandshakeData);
      sock.on('error', onError);
      sock.on('close', onClose);
    });
  }

  #attachLiveSocket(sock, initialRemainder, trailingFrames = []) {
    this.socket = sock;
    this.rxBuffer = initialRemainder || Buffer.alloc(0);

    sock.on('data', (chunk) => {
      this.rxBuffer = this.rxBuffer.length === 0 ? chunk : Buffer.concat([this.rxBuffer, chunk]);
      try {
        const decoded = decodeFrames(this.rxBuffer);
        this.rxBuffer = decoded.remainder;
        for (const frame of decoded.frames) {
          this.#handleLiveFrame(frame);
        }
      } catch (err) {
        this.emit('error', err);
      }
    });

    sock.on('error', (err) => {
      this.emit('error', err);
    });

    sock.on('close', () => {
      const wasConnected = this.connected;
      this.#cleanupLiveSocket();
      if (wasConnected) {
        this.emit('disconnected', { reason: 'socket_closed' });
      }
    });

    for (const frame of trailingFrames) {
      this.#handleLiveFrame(frame);
    }
  }

  #handleLiveFrame(frame) {
    if (frame.opcode === IPC_OPCODES.PING) {
      if (this.socket && !this.socket.destroyed) {
        try {
          this.socket.write(encodeFrame(IPC_OPCODES.PONG, frame.payload || {}));
        } catch {}
      }
      return;
    }
    if (frame.opcode === IPC_OPCODES.CLOSE) {
      this.emit('disconnected', { reason: frame.payload?.message || 'remote_close' });
      this.#cleanupLiveSocket();
      return;
    }
    if (frame.opcode === IPC_OPCODES.FRAME && frame.payload && typeof frame.payload === 'object') {
      const nonce = frame.payload.nonce;
      if (nonce && this.pending.has(nonce)) {
        const entry = this.pending.get(nonce);
        this.pending.delete(nonce);
        clearTimeout(entry.timer);
        if (frame.payload.evt === 'ERROR') {
          const err = new Error(frame.payload.data?.message || 'Discord IPC command error');
          err.code = frame.payload.data?.code;
          err.discordPayload = frame.payload;
          entry.reject(err);
        } else {
          entry.resolve(frame.payload);
        }
      }
    }
  }

  #cleanupLiveSocket() {
    this.connected = false;
    this.connecting = false;
    this.user = null;
    this.pipePath = '';
    this.lastSentPayloadJson = null;
    if (this.queueTimer) {
      clearTimeout(this.queueTimer);
      this.queueTimer = null;
    }
    this.hasQueuedActivity = false;
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Discord IPC disconnected'));
    }
    this.pending.clear();
    if (this.socket) {
      try {
        this.socket.removeAllListeners();
        if (!this.socket.destroyed) this.socket.destroy();
      } catch {}
      this.socket = null;
    }
  }

  #sendCommand(cmd, args) {
    if (!this.connected || !this.socket || this.socket.destroyed) {
      return Promise.reject(new Error('Discord IPC is not connected'));
    }
    const nonce = crypto.randomUUID();
    const packet = encodeFrame(IPC_OPCODES.FRAME, { cmd, args, nonce });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(nonce);
        reject(new Error(`Discord IPC timeout waiting for ${cmd}`));
      }, this.requestTimeoutMs);
      timer.unref?.();

      this.pending.set(nonce, { resolve, reject, timer });
      try {
        this.socket.write(packet);
      } catch (err) {
        this.pending.delete(nonce);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  /**
   * Queue or send SET_ACTIVITY (or clear when activity is null) respecting rate limits & deduplication.
   */
  async scheduleActivity(activity, { immediate = false } = {}) {
    const payloadKey = JSON.stringify(activity ?? null);
    if (payloadKey === this.lastSentPayloadJson) {
      return { skipped: true, reason: 'unchanged' };
    }

    const now = Date.now();
    const elapsed = now - this.lastSentAtMs;
    if (!immediate && this.lastSentAtMs > 0 && elapsed < this.minUpdateIntervalMs) {
      this.queuedActivity = activity;
      this.hasQueuedActivity = true;
      if (!this.queueTimer) {
        const delay = Math.max(50, this.minUpdateIntervalMs - elapsed);
        this.queueTimer = setTimeout(() => {
          this.queueTimer = null;
          if (!this.hasQueuedActivity) return;
          const next = this.queuedActivity;
          this.hasQueuedActivity = false;
          this.queuedActivity = undefined;
          void this.#flushActivity(next).catch((err) => this.emit('error', err));
        }, delay);
        this.queueTimer.unref?.();
      }
      return { queued: true };
    }

    if (this.queueTimer) {
      clearTimeout(this.queueTimer);
      this.queueTimer = null;
    }
    this.hasQueuedActivity = false;
    return await this.#flushActivity(activity);
  }

  async #flushActivity(activity) {
    if (!activity) {
      return await this.clearActivity();
    }
    return await this.setActivity(activity);
  }

  async setActivity(activity) {
    const payloadKey = JSON.stringify(activity);
    if (payloadKey === this.lastSentPayloadJson) {
      return { skipped: true, reason: 'unchanged' };
    }

    try {
      const res = await this.#sendCommand('SET_ACTIVITY', {
        pid: this.pid,
        activity,
      });
      this.lastSentAtMs = Date.now();
      this.lastSentPayloadJson = payloadKey;
      return { ok: true, fallbackUsed: false, response: res };
    } catch (err) {
      if (hasExtendedFields(activity) && err?.discordPayload?.evt === 'ERROR') {
        const stripped = stripExtendedFields(activity);
        const res = await this.#sendCommand('SET_ACTIVITY', {
          pid: this.pid,
          activity: stripped,
        });
        this.lastSentAtMs = Date.now();
        this.lastSentPayloadJson = payloadKey;
        this.emit('fallback', { originalError: err.message });
        return { ok: true, fallbackUsed: true, response: res };
      }
      throw err;
    }
  }

  async clearActivity() {
    if (this.lastSentPayloadJson === 'null') {
      return { skipped: true, reason: 'already_cleared' };
    }
    const res = await this.#sendCommand('SET_ACTIVITY', {
      pid: this.pid,
    });
    this.lastSentAtMs = Date.now();
    this.lastSentPayloadJson = 'null';
    return { ok: true, cleared: true, response: res };
  }

  async disconnect() {
    if (this.socket && !this.socket.destroyed) {
      try {
        this.socket.write(encodeFrame(IPC_OPCODES.CLOSE, {}));
      } catch {}
    }
    this.#cleanupLiveSocket();
  }
}
