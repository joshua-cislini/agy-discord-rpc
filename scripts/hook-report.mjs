#!/usr/bin/env node
import { resolveDataDir } from '../src/config.mjs';
import { updateActivityState } from '../src/state.mjs';

function readStdinWithTimeout(timeoutMs = 500) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve('');
      return;
    }
    const chunks = [];
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.stdin.removeAllListeners('data');
      process.stdin.removeAllListeners('end');
      process.stdin.removeAllListeners('error');
      try {
        process.stdin.pause();
      } catch {}
      resolve(Buffer.concat(chunks).toString('utf8'));
    };

    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();

    process.stdin.on('data', (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    try {
      process.stdin.resume();
    } catch {
      finish();
    }
  });
}

async function main() {
  try {
    const raw = await readStdinWithTimeout(500);
    if (!raw || !raw.trim()) return;
    const payload = JSON.parse(raw);
    if (!payload || typeof payload !== 'object') return;
    const dataDir = resolveDataDir(process.env);
    updateActivityState(dataDir, payload);
  } catch {
    // Never fail or block the Antigravity agent loop.
  } finally {
    process.stdout.write('{}\n');
  }
}

main()
  .catch(() => {})
  .finally(() => process.exit(0));
