import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyPresetToConfig } from '../src/config.mjs';
import { DEFAULT_CONFIG } from '../src/constants.mjs';
import { renderPresence, renderTemplate, sanitizeText } from '../src/renderer.mjs';

const sampleState = {
  sessionStartedAtMs: 1_700_000_000_000,
  workspaceStartedAtMs: 1_700_000_100_000,
  fileStartedAtMs: 1_700_000_200_000,
  turnStartedAtMs: 1_700_000_300_000,
  lastEventAtMs: 1_700_000_400_000,
  idleSinceMs: null,
  phase: 'editing',
  workspaceName: 'my-awesome-app',
  workspacePath: 'C:\\projects\\my-awesome-app',
  fileName: 'server.ts',
  fileExt: '.ts',
  language: 'TypeScript',
  branch: 'feat/discord-rpc',
  repo: 'acme/my-awesome-app',
  repoUrl: 'https://github.com/acme/my-awesome-app',
  model: 'Gemini 4 Neon',
  tool: 'edit_file',
  lastUserInput: 'Add Discord Rich Presence support',
  filesTouched: ['a.ts', 'b.ts', 'server.ts'],
  toolsCount: 12,
  invocations: 4,
  subagents: 2,
};

describe('presence renderer', () => {
  it('renders templates and collapses dangling separators', () => {
    assert.equal(renderTemplate('{workspace} • {branch}', { workspace: 'app', branch: '' }), 'app');
    assert.equal(renderTemplate('{workspace} ()', { workspace: 'app' }), 'app');
    assert.equal(sanitizeText('X'), 'X ');
    assert.equal(sanitizeText('A'.repeat(200), 128).length, 128);
  });

  it('renders detailed presence with Unix-second timestamps and per-phase templates', () => {
    const nowMs = 1_700_000_420_000;
    const res = renderPresence(DEFAULT_CONFIG, sampleState, null, nowMs);
    assert.equal(res.shouldClear, false);
    assert.equal(res.effectivePhase, 'editing');
    assert.equal(res.activity.type, 0);
    assert.equal(res.activity.status_display_type, 0);
    assert.equal(res.activity.details, 'Editing server.ts');
    assert.equal(res.activity.state, 'my-awesome-app (feat/discord-rpc)');
    assert.equal(res.activity.timestamps.start, 1_700_000_000);
    assert.equal(res.activity.assets.large_image, 'antigravity');
    assert.equal(res.activity.assets.large_text, 'my-awesome-app • TypeScript');
  });

  it('applies all 17 placeholders when opted in', () => {
    const cfg = {
      ...DEFAULT_CONFIG,
      privacy: {
        ...DEFAULT_CONFIG.privacy,
        allowConversationTitle: true,
        allowPromptPreview: true,
        allowRepoLinks: true,
      },
      templates: {
        ...DEFAULT_CONFIG.templates,
        editing: {
          details: '{phaseVerb} {file} ({ext}) [{language}]',
          state: '{workspace} {branch} {repo} {model} {tool} {filesCount}/{toolsCount}/{invocations}/{subagents}',
        },
      },
      urls: {
        detailsUrl: '{repoUrl}',
        stateUrl: 'https://antigravity.google',
      },
      assets: {
        ...DEFAULT_CONFIG.assets,
        showSmallImage: true,
        phaseImages: { editing: 'edit-icon' },
        smallText: '{conversation} | {prompt}',
      },
    };
    const res = renderPresence(
      cfg,
      sampleState,
      { title: 'Build plugin' },
      1_700_000_410_000,
    );
    assert.equal(res.activity.details, 'Editing server.ts (.ts) [TypeScript]');
    assert.equal(
      res.activity.state,
      'my-awesome-app feat/discord-rpc acme/my-awesome-app Gemini 4 Neon edit_file 3/12/4/2',
    );
    assert.equal(res.activity.details_url, 'https://github.com/acme/my-awesome-app');
    assert.equal(res.activity.state_url, 'https://antigravity.google');
    assert.equal(res.activity.assets.small_image, 'edit-icon');
    assert.equal(res.activity.assets.small_text, 'Build plugin | Add Discord Rich Presence support');
  });

  it('enforces privacy mode and hidden workspace masking/clearing', () => {
    const privCfg = applyPresetToConfig(DEFAULT_CONFIG, 'privacy');
    const masked = renderPresence(privCfg, sampleState, { title: 'Secret' }, 1_700_000_410_000);
    assert.equal(masked.shouldClear, false);
    assert.equal(masked.privacyActive, true);
    assert.equal(masked.activity.details, 'Editing');
    assert.equal(masked.activity.state, 'Private session');
    assert.equal(masked.activity.buttons, undefined);

    const hiddenClearCfg = {
      ...DEFAULT_CONFIG,
      privacy: {
        ...DEFAULT_CONFIG.privacy,
        hiddenWorkspaces: ['my-awesome-*'],
        hiddenWorkspaceAction: 'clear',
      },
    };
    const cleared = renderPresence(hiddenClearCfg, sampleState, null, 1_700_000_410_000);
    assert.equal(cleared.shouldClear, true);
    assert.equal(cleared.reason, 'hidden_workspace');
  });

  it('handles idle timeout, pause, countdown timer, and manual override expiry', () => {
    const nowMs = 1_700_000_800_000; // 400s after lastEventAtMs
    const idleRes = renderPresence(DEFAULT_CONFIG, sampleState, null, nowMs);
    assert.equal(idleRes.effectivePhase, 'idle');
    assert.equal(idleRes.activity.details, 'Idle');

    const idleClearCfg = {
      ...DEFAULT_CONFIG,
      idle: { ...DEFAULT_CONFIG.idle, action: 'clear' },
    };
    assert.equal(renderPresence(idleClearCfg, sampleState, null, nowMs).shouldClear, true);

    const focusCfg = {
      ...applyPresetToConfig(DEFAULT_CONFIG, 'focus'),
      timestamps: { mode: 'countdown', countdownEndMs: 1_700_001_000_000 },
    };
    const focusRes = renderPresence(focusCfg, sampleState, null, 1_700_000_410_000);
    assert.equal(focusRes.activity.status_display_type, 1);
    assert.equal(focusRes.activity.timestamps.end, 1_700_001_000);

    const ovActiveCfg = {
      ...DEFAULT_CONFIG,
      override: {
        ...DEFAULT_CONFIG.override,
        active: true,
        expiresAtMs: 1_700_000_500_000,
        details: 'Streaming coding',
        state: 'Custom status',
        activityType: 5,
      },
    };
    const ovRes = renderPresence(ovActiveCfg, sampleState, null, 1_700_000_410_000);
    assert.equal(ovRes.reason, 'override');
    assert.equal(ovRes.activity.type, 5);
    assert.equal(ovRes.activity.details, 'Streaming coding');

    const expiredOvRes = renderPresence(ovActiveCfg, sampleState, null, 1_700_000_600_000);
    assert.equal(expiredOvRes.reason, 'active');
  });

  it('supports showcase party counters and buttons limited to 2', () => {
    const cfg = {
      ...applyPresetToConfig(DEFAULT_CONFIG, 'showcase'),
      buttons: [
        { enabled: true, label: 'Repo', url: '{repoUrl}' },
        { enabled: true, label: 'Docs', url: 'https://antigravity.google' },
        { enabled: true, label: 'Extra', url: 'https://example.com' },
      ],
    };
    const res = renderPresence(cfg, sampleState, null, 1_700_000_410_000);
    assert.equal(res.activity.status_display_type, 2);
    assert.deepEqual(res.activity.party, { id: 'antigravity-session', size: [3, 4] });
    assert.equal(res.activity.buttons.length, 2);
    assert.equal(res.activity.buttons[0].url, 'https://github.com/acme/my-awesome-app');
  });
});
