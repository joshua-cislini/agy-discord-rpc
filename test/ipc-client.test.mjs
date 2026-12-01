import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import {
  decodeFrames,
  DiscordIpcClient,
  encodeFrame,
  getCandidatePipePaths,
  IPC_OPCODES,
  stripExtendedFields,
} from '../src/ipc-client.mjs';

const socketFilesToUnlink = [];
function makeTestPipePath(label) {
  const id = `${process.pid}-${Math.random().toString(36).slice(2, 7)}`;
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\discord-rpc-test-${label}-${id}`;
  }
  const baseDir = os.tmpdir().length <= 40 ? os.tmpdir() : '/tmp';
  const sockPath = path.join(baseDir, `drpc-${label}-${id}.sock`);
  socketFilesToUnlink.push(sockPath);
  return sockPath;
}

const serversToClose = [];
after(async () => {
  for (const srv of serversToClose) {
    await new Promise((r) => srv.close(() => r()));
  }
  for (const sockPath of socketFilesToUnlink) {
    try {
      fs.unlinkSync(sockPath);
    } catch {}
  }
});

describe('Discord IPC client & framing', () => {
  it('encodes and decodes fragmented and multi-frame buffers', () => {
    const f1 = encodeFrame(IPC_OPCODES.HANDSHAKE, { v: 1, client_id: '123' });
    const f2 = encodeFrame(IPC_OPCODES.FRAME, { cmd: 'SET_ACTIVITY', nonce: 'abc' });
    const combined = Buffer.concat([f1, f2]);

    const part1 = decodeFrames(combined.subarray(0, 12));
    assert.equal(part1.frames.length, 0);
    assert.equal(part1.remainder.length, 12);

    const rest = Buffer.concat([part1.remainder, combined.subarray(12)]);
    const all = decodeFrames(rest);
    assert.equal(all.frames.length, 2);
    assert.equal(all.remainder.length, 0);
    assert.equal(all.frames[0].opcode, IPC_OPCODES.HANDSHAKE);
    assert.deepEqual(all.frames[0].payload, { v: 1, client_id: '123' });
    assert.equal(all.frames[1].payload.cmd, 'SET_ACTIVITY');
  });

  it('enumerates Windows and Unix/Snap/Flatpak candidate pipe paths', () => {
    const winPaths = getCandidatePipePaths('win32', {});
    assert.equal(winPaths[0], '\\\\.\\pipe\\discord-ipc-0');
    assert.equal(winPaths.length, 10);

    const linuxPaths = getCandidatePipePaths('linux', { XDG_RUNTIME_DIR: '/run/user/1000' });
    assert.ok(linuxPaths.includes(path.join('/run/user/1000', 'discord-ipc-0')));
    assert.ok(linuxPaths.includes(path.join('/run/user/1000', 'snap.discord', 'discord-ipc-0')));
    assert.ok(linuxPaths.includes(path.join('/run/user/1000', 'app/com.discordapp.Discord', 'discord-ipc-0')));
  });

  it('strips extended fields cleanly', () => {
    const stripped = stripExtendedFields({
      type: 0,
      status_display_type: 2,
      details: 'Editing app.ts',
      details_url: 'https://example.com',
      state_url: 'https://example.com',
      assets: {
        large_image: 'antigravity',
        large_url: 'https://example.com',
        small_url: 'https://example.com',
      },
    });
    assert.equal(stripped.status_display_type, undefined);
    assert.equal(stripped.details_url, undefined);
    assert.equal(stripped.state_url, undefined);
    assert.equal(stripped.assets.large_image, 'antigravity');
    assert.equal(stripped.assets.large_url, undefined);
    assert.equal(stripped.assets.small_url, undefined);
  });

  it('connects to mock Discord IPC server, handles PING/PONG, SET_ACTIVITY, fallback retry, and CLEAR_ACTIVITY', async () => {
    const pipePath = makeTestPipePath('mock');
    const seenCommands = [];
    let pongsReceived = 0;
    let rejectExtendedOnce = true;

    const server = net.createServer((sock) => {
      let buf = Buffer.alloc(0);
      sock.on('data', (chunk) => {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        const { frames, remainder } = decodeFrames(buf);
        buf = remainder;
        for (const frame of frames) {
          if (frame.opcode === IPC_OPCODES.HANDSHAKE) {
            // Coalesce READY + PING in a single chunk to exercise trailing handshake frame handling
            const readyFrame = encodeFrame(IPC_OPCODES.FRAME, {
              cmd: 'DISPATCH',
              evt: 'READY',
              data: { user: { id: '42', username: 'joshua' } },
            });
            const pingFrame = encodeFrame(IPC_OPCODES.PING, { nonce: 'ping1' });
            sock.write(Buffer.concat([readyFrame, pingFrame]));
          } else if (frame.opcode === IPC_OPCODES.PONG) {
            pongsReceived += 1;
          } else if (frame.opcode === IPC_OPCODES.FRAME) {
            seenCommands.push(frame.payload);
            const { cmd, args, nonce } = frame.payload;
            if (
              cmd === 'SET_ACTIVITY' &&
              args?.activity?.status_display_type !== undefined &&
              rejectExtendedOnce
            ) {
              rejectExtendedOnce = false;
              sock.write(
                encodeFrame(IPC_OPCODES.FRAME, {
                  cmd,
                  evt: 'ERROR',
                  nonce,
                  data: { code: 4000, message: 'Unknown field status_display_type' },
                }),
              );
            } else {
              sock.write(
                encodeFrame(IPC_OPCODES.FRAME, {
                  cmd,
                  evt: null,
                  nonce,
                  data: args?.activity || null,
                }),
              );
            }
          }
        }
      });
    });

    await new Promise((resolve) => server.listen(pipePath, resolve));
    serversToClose.push(server);

    const client = new DiscordIpcClient({
      pipePaths: [pipePath],
      minUpdateIntervalMs: 500,
    });

    const user = await client.connect('123456789012345678');
    assert.equal(user.username, 'joshua');

    const res = await client.setActivity({
      type: 0,
      status_display_type: 2,
      details: 'Editing test.ts',
      details_url: 'https://example.com',
      state: 'Workspace',
      timestamps: { start: 1_700_000_000 },
    });
    assert.equal(res.ok, true);
    assert.equal(res.fallbackUsed, true);

    const clearRes = await client.clearActivity();
    assert.equal(clearRes.cleared, true);

    await client.disconnect();

    assert.equal(pongsReceived, 1);
    assert.equal(seenCommands.length, 3); // initial SET_ACTIVITY, fallback SET_ACTIVITY, CLEAR
    assert.equal(seenCommands[1].args.activity.status_display_type, undefined);
    assert.equal(seenCommands[2].args.activity, undefined);
  });
});
