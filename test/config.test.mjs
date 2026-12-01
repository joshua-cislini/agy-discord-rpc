import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import {
  applyPresetToConfig,
  deepMergeConfig,
  deleteCustomPreset,
  lintConfigAndPayload,
  loadConfig,
  resolveDataDir,
  saveConfig,
  saveCustomPreset,
} from '../src/config.mjs';
import { DEFAULT_CLIENT_ID, DEFAULT_CONFIG } from '../src/constants.mjs';

const tempDirs = [];
function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'discord-rpc-cfg-test-'));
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

describe('config management', () => {
  it('resolves data dir ignoring unexpanded placeholders', () => {
    const dir = resolveDataDir({
      DISCORD_RPC_PLUGIN_DATA: '${PLUGIN_DATA}',
      PLUGIN_DATA: 'C:\\custom\\data',
    });
    assert.equal(dir, path.resolve('C:\\custom\\data'));
  });

  it('loads defaults with zero-config clientId, passes lint, and persists atomic config updates', () => {
    const dir = makeTempDir();
    const initial = loadConfig(dir, {});
    assert.equal(initial.preset, 'detailed');
    assert.equal(initial.clientId, DEFAULT_CLIENT_ID);
    assert.equal(initial.activityType, 0);
    assert.equal(initial.buttons.length, 2);

    const defaultLint = lintConfigAndPayload(initial, {
      activity: {
        type: 0,
        status_display_type: 0,
        details: 'Editing server.ts',
        state: 'my-app (main)',
        timestamps: { start: 1_700_000_000 },
      },
    });
    assert.equal(defaultLint.ok, true);

    const saved = saveConfig(dir, {
      clientId: '123456789012345678',
      activityType: 3,
      statusDisplayType: 2,
    });
    assert.equal(saved.clientId, '123456789012345678');
    assert.equal(saved.activityType, 3);
    assert.equal(saved.statusDisplayType, 2);

    const reloaded = loadConfig(dir, {});
    assert.equal(reloaded.clientId, '123456789012345678');
    assert.equal(reloaded.activityType, 3);
  });

  it('deep-merges nested patches and replaces arrays', () => {
    const merged = deepMergeConfig(DEFAULT_CONFIG, {
      privacy: { privacyMode: true, hiddenWorkspaces: ['secret-repo'] },
      buttons: [{ enabled: true, label: 'Docs', url: 'https://example.com' }],
    });
    assert.equal(merged.privacy.privacyMode, true);
    assert.deepEqual(merged.privacy.hiddenWorkspaces, ['secret-repo']);
    assert.equal(merged.buttons.length, 1);
    assert.equal(merged.buttons[0].label, 'Docs');
  });

  it('applies built-in presets while preserving clientId and custom presets', () => {
    const base = {
      ...DEFAULT_CONFIG,
      clientId: '999888777666555444',
      privacy: { ...DEFAULT_CONFIG.privacy, hiddenWorkspaces: ['private-*'] },
    };
    const priv = applyPresetToConfig(base, 'privacy');
    assert.equal(priv.preset, 'privacy');
    assert.equal(priv.privacy.privacyMode, true);
    assert.equal(priv.clientId, '999888777666555444');
    assert.deepEqual(priv.privacy.hiddenWorkspaces, ['private-*']);

    const showcase = applyPresetToConfig(priv, 'showcase');
    assert.equal(showcase.preset, 'showcase');
    assert.equal(showcase.statusDisplayType, 2);
    assert.equal(showcase.party.enabled, true);
    assert.equal(showcase.privacy.allowRepoLinks, true);
  });

  it('saves, applies, and deletes custom presets', () => {
    const withClient = { ...DEFAULT_CONFIG, clientId: '123456789012345678', activityType: 5 };
    const saved = saveCustomPreset(withClient, 'competing-mode', 'Hackathon mode');
    assert.ok(saved.customPresets['competing-mode']);
    assert.equal(saved.customPresets['competing-mode'].patch.activityType, 5);

    const reset = applyPresetToConfig(saved, 'minimal');
    assert.equal(reset.activityType, 0);

    const reapplied = applyPresetToConfig(reset, 'competing-mode');
    assert.equal(reapplied.activityType, 5);
    assert.equal(reapplied.clientId, '123456789012345678');

    const deleted = deleteCustomPreset(reapplied, 'competing-mode');
    assert.equal(deleted.customPresets['competing-mode'], undefined);
  });

  it('lints Discord constraints and Best Practices accurately', () => {
    const badCfg = {
      ...DEFAULT_CONFIG,
      clientId: 'not-a-snowflake',
      activityType: 99,
      statusDisplayType: 0,
      advanced: { ...DEFAULT_CONFIG.advanced, minUpdateIntervalMs: 3000, appNameLabel: 'Antigravity' },
    };
    const badRendered = {
      activity: {
        type: 99,
        status_display_type: 0,
        details: 'Using Antigravity for something very long that exceeds forty eight characters easily',
        state: 'A',
        timestamps: { start: Date.now() }, // ms instead of sec -> error
        buttons: [{ label: 'Way too long button label exceeding 32 chars', url: 'ftp://invalid.example' }],
      },
    };
    const lint = lintConfigAndPayload(badCfg, badRendered);
    assert.equal(lint.ok, false);
    assert.ok(lint.errors.some((e) => e.includes('clientId')));
    assert.ok(lint.errors.some((e) => e.includes('activityType')));
    assert.ok(lint.errors.some((e) => e.includes('at least 2 characters')));
    assert.ok(lint.errors.some((e) => e.includes('Unix seconds')));
    assert.ok(lint.errors.some((e) => e.includes('Button 1 label')));
    assert.ok(lint.errors.some((e) => e.includes('Button 1 URL')));
    assert.ok(lint.warnings.some((w) => w.includes('minUpdateIntervalMs')));
    assert.ok(lint.warnings.some((w) => w.includes('repeats "Antigravity"')));
    assert.ok(lint.warnings.some((w) => w.includes('<48 chars')));
  });
});
