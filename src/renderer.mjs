import path from 'node:path';
import {
  ACTIVITY_TYPES,
  DISCORD_LIMITS,
  PHASE_META,
  STATUS_DISPLAY_TYPES,
} from './constants.mjs';
import { isValidHttpUrl } from './config.mjs';

/**
 * Check if a workspace matches any user-configured hiddenWorkspace rule
 * (exact basename, path substring, or simple * glob).
 */
export function isWorkspaceHidden(workspaceName, workspacePath, rules = []) {
  if (!Array.isArray(rules) || rules.length === 0) return false;
  const targets = [workspaceName, workspacePath]
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  if (targets.length === 0) return false;

  for (const rawRule of rules) {
    const rule = String(rawRule || '').trim();
    if (!rule) continue;
    const escaped = rule
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*');
    const globRe = new RegExp(`^${escaped}$`, 'i');
    for (const target of targets) {
      if (
        target.toLowerCase() === rule.toLowerCase() ||
        target.toLowerCase().includes(rule.toLowerCase()) ||
        globRe.test(target)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Replace `{token}` placeholders and collapse dangling empty separators.
 */
export function renderTemplate(template, vars = {}) {
  if (!template || typeof template !== 'string') return '';
  let rendered = template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, key) => {
    const val = vars[key];
    return val === undefined || val === null ? '' : String(val);
  });

  // Clean up dangling separators left behind by empty placeholders
  rendered = rendered
    .replace(/\(\s*\)/g, '')
    .replace(/\[\s*\]/g, '')
    .replace(/\s*[•·|—-]\s*(?=[•·|—-]|$)/g, '')
    .replace(/^\s*[•·|—:-]\s*/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return rendered;
}

/**
 * Enforce Discord's 2..max character constraint on text fields.
 */
export function sanitizeText(value, max = DISCORD_LIMITS.textMax) {
  const str = String(value || '').trim();
  if (!str) return undefined;
  if (str.length === 1) return `${str} `;
  if (str.length <= max) return str;
  return `${str.slice(0, Math.max(1, max - 1))}…`;
}

export function sanitizeUrl(value, max = DISCORD_LIMITS.urlMax) {
  const str = String(value || '').trim();
  if (!str || str.length > max) return undefined;
  return isValidHttpUrl(str) ? str : undefined;
}

function buildTemplateVars(config, state, lsInfo, privacyFlags, effectivePhase) {
  const phaseInfo = PHASE_META[effectivePhase] || PHASE_META.working;
  const hideAll = privacyFlags.privacyMode;
  const hideWorkspace = hideAll || privacyFlags.hideWorkspace;
  const hideFile = hideAll || privacyFlags.hideFilenames;
  const hideBranch = hideAll || privacyFlags.hideBranch;
  const hideModel = hideAll || privacyFlags.hideModel;

  const workspace = hideWorkspace
    ? 'Private workspace'
    : state.workspaceName || (state.workspacePath ? path.basename(state.workspacePath) : 'Workspace');

  const file = hideFile
    ? 'a file'
    : state.fileName || 'workspace';

  const ext = hideFile ? '' : state.fileExt || '';
  const language = hideFile
    ? 'Code'
    : state.language || 'Text';

  const branch = hideBranch ? '' : state.branch || '';
  const repo = hideWorkspace || hideBranch ? '' : state.repo || '';
  const repoUrl =
    !hideAll && !hideWorkspace && !hideBranch && config.privacy?.allowRepoLinks && state.repoUrl
      ? state.repoUrl
      : '';

  const model = hideModel ? '' : state.model || 'Auto';
  const tool = hideAll ? 'tools' : state.tool || 'tools';

  const rawTitle = lsInfo?.title || lsInfo?.summary || '';
  const conversation =
    !hideAll && config.privacy?.allowConversationTitle && rawTitle
      ? String(rawTitle).trim().slice(0, 64)
      : '';

  const prompt =
    !hideAll && config.privacy?.allowPromptPreview && state.lastUserInput
      ? String(state.lastUserInput).trim().slice(0, 64)
      : '';

  return {
    phase: phaseInfo.label,
    phaseVerb: phaseInfo.verb,
    workspace,
    file,
    ext,
    language,
    branch,
    repo,
    repoUrl,
    model,
    tool,
    conversation,
    prompt,
    filesCount: String(Array.isArray(state.filesTouched) ? state.filesTouched.length : 0),
    toolsCount: String(Number(state.toolsCount) || 0),
    invocations: String(Number(state.invocations) || 0),
    subagents: String(Number(state.subagents) || 0),
  };
}

function resolveTimestamps(config, state, nowMs) {
  const mode = String(config?.timestamps?.mode || 'session');
  if (mode === 'none') return { timestamps: undefined, mode };

  if (mode === 'countdown') {
    const endMs = Number(config?.timestamps?.countdownEndMs);
    if (Number.isFinite(endMs) && endMs > nowMs) {
      return {
        mode,
        timestamps: {
          start: Math.floor(nowMs / 1000),
          end: Math.floor(endMs / 1000),
        },
      };
    }
    return {
      mode,
      timestamps: {
        start: Math.floor((state.sessionStartedAtMs || nowMs) / 1000),
      },
    };
  }

  let startMs = state.sessionStartedAtMs || nowMs;
  if (mode === 'workspace') startMs = state.workspaceStartedAtMs || startMs;
  else if (mode === 'file') startMs = state.fileStartedAtMs || startMs;
  else if (mode === 'turn') startMs = state.turnStartedAtMs || startMs;

  return {
    mode,
    timestamps: {
      start: Math.floor(startMs / 1000),
    },
  };
}

function resolveAssets(config, vars, effectivePhase) {
  const cfgAssets = config?.assets || {};
  const langKey = String(vars.language || '').toLowerCase();
  const phaseKey = String(effectivePhase || '').toLowerCase();

  let largeImage = '';
  if (cfgAssets.showLargeImage !== false) {
    largeImage =
      cfgAssets.languageImages?.[langKey] ||
      cfgAssets.languageImages?.[vars.language] ||
      cfgAssets.largeImage ||
      '';
  }

  let smallImage = '';
  if (cfgAssets.showSmallImage) {
    smallImage =
      cfgAssets.phaseImages?.[phaseKey] ||
      cfgAssets.smallImage ||
      '';
  }

  const assets = {};
  if (largeImage) {
    assets.large_image = String(largeImage).slice(0, DISCORD_LIMITS.assetKeyMax);
    const largeText = sanitizeText(renderTemplate(cfgAssets.largeText || '', vars));
    if (largeText) assets.large_text = largeText;
    const largeUrl = sanitizeUrl(renderTemplate(cfgAssets.largeUrl || '', vars));
    if (largeUrl) assets.large_url = largeUrl;
  }

  if (smallImage) {
    assets.small_image = String(smallImage).slice(0, DISCORD_LIMITS.assetKeyMax);
    const smallText = sanitizeText(renderTemplate(cfgAssets.smallText || '', vars));
    if (smallText) assets.small_text = smallText;
    const smallUrl = sanitizeUrl(renderTemplate(cfgAssets.smallUrl || '', vars));
    if (smallUrl) assets.small_url = smallUrl;
  }

  return Object.keys(assets).length > 0 ? assets : undefined;
}

function resolveButtons(rawButtons, vars) {
  if (!Array.isArray(rawButtons)) return undefined;
  const resolved = [];
  for (const btn of rawButtons) {
    if (!btn || btn.enabled === false) continue;
    const label = sanitizeText(renderTemplate(btn.label || '', vars), DISCORD_LIMITS.buttonLabelMax);
    const url = sanitizeUrl(renderTemplate(btn.url || '', vars), DISCORD_LIMITS.buttonUrlMax);
    if (!label || !url) continue;
    resolved.push({ label: label.trim(), url });
    if (resolved.length >= DISCORD_LIMITS.maxButtons) break;
  }
  return resolved.length > 0 ? resolved : undefined;
}

/**
 * Render the complete Discord Rich Presence SET_ACTIVITY payload and UI preview metadata.
 */
export function renderPresence(config, state, lsInfo = null, nowMs = Date.now()) {
  if (!config?.enabled) {
    return {
      shouldClear: true,
      reason: 'disabled',
      effectivePhase: state?.phase || 'working',
      privacyActive: Boolean(config?.privacy?.privacyMode),
      activity: null,
      preview: null,
    };
  }
  if (config?.paused) {
    return {
      shouldClear: true,
      reason: 'paused',
      effectivePhase: state?.phase || 'working',
      privacyActive: Boolean(config?.privacy?.privacyMode),
      activity: null,
      preview: null,
    };
  }

  const hiddenMatch = isWorkspaceHidden(
    state?.workspaceName,
    state?.workspacePath,
    config?.privacy?.hiddenWorkspaces,
  );
  if (hiddenMatch && config?.privacy?.hiddenWorkspaceAction === 'clear') {
    return {
      shouldClear: true,
      reason: 'hidden_workspace',
      effectivePhase: state?.phase || 'working',
      privacyActive: true,
      activity: null,
      preview: null,
    };
  }

  // Determine idle transition
  const timeoutMs = Math.max(0, Number(config?.idle?.timeoutSec ?? 300)) * 1000;
  const lastEventAt = Number(state?.lastEventAtMs || nowMs);
  const idleSince = state?.idleSinceMs ? Number(state.idleSinceMs) : lastEventAt;
  const isTimedOut = timeoutMs > 0 && nowMs - Math.max(lastEventAt, idleSince) >= timeoutMs;
  const isIdle = state?.phase === 'idle' || isTimedOut;

  if (isIdle && config?.idle?.action === 'clear') {
    return {
      shouldClear: true,
      reason: 'idle_clear',
      effectivePhase: 'idle',
      privacyActive: Boolean(config?.privacy?.privacyMode || hiddenMatch),
      activity: null,
      preview: null,
    };
  }

  const effectivePhase = isIdle && config?.idle?.action !== 'keep'
    ? 'idle'
    : state?.phase || 'working';

  const privacyFlags = {
    ...(config?.privacy || {}),
    privacyMode: Boolean(config?.privacy?.privacyMode || hiddenMatch),
  };

  const vars = buildTemplateVars(config, state || {}, lsInfo, privacyFlags, effectivePhase);

  // Check manual override
  const override = config?.override;
  const overrideActive =
    Boolean(override?.active) &&
    (!override?.expiresAtMs || Number(override.expiresAtMs) > nowMs);

  let activityType = Number(config?.activityType ?? 0);
  if (!Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, activityType)) {
    activityType = 0;
  }
  let statusDisplayType = Number(config?.statusDisplayType ?? 0);
  if (!Object.prototype.hasOwnProperty.call(STATUS_DISPLAY_TYPES, statusDisplayType)) {
    statusDisplayType = 0;
  }

  let details;
  let stateText;
  let detailsUrl;
  let stateUrl;
  let assets;
  let buttons;

  if (overrideActive) {
    if (override.activityType !== null && override.activityType !== undefined) {
      activityType = Number(override.activityType);
    }
    if (override.statusDisplayType !== null && override.statusDisplayType !== undefined) {
      statusDisplayType = Number(override.statusDisplayType);
    }
    details = sanitizeText(renderTemplate(override.details || '', vars));
    stateText = sanitizeText(renderTemplate(override.state || '', vars));

    const ovAssets = {};
    if (override.largeImage) {
      ovAssets.large_image = String(override.largeImage).slice(0, DISCORD_LIMITS.assetKeyMax);
      const lt = sanitizeText(renderTemplate(override.largeText || '', vars));
      if (lt) ovAssets.large_text = lt;
    }
    if (override.smallImage) {
      ovAssets.small_image = String(override.smallImage).slice(0, DISCORD_LIMITS.assetKeyMax);
      const st = sanitizeText(renderTemplate(override.smallText || '', vars));
      if (st) ovAssets.small_text = st;
    }
    assets = Object.keys(ovAssets).length > 0 ? ovAssets : resolveAssets(config, vars, effectivePhase);
    buttons =
      Array.isArray(override.buttons) && override.buttons.length > 0
        ? resolveButtons(override.buttons, vars)
        : resolveButtons(config?.buttons, vars);
  } else {
    const phaseTpl = config?.templates?.[effectivePhase];
    const activeTpl = config?.templates?.active || { details: '{phaseVerb} {file}', state: '{workspace}' };
    const idleTpl = {
      details: config?.idle?.details || config?.templates?.idle?.details || 'Idle',
      state: config?.idle?.state || config?.templates?.idle?.state || 'Waiting for next prompt',
    };
    const chosenTpl = effectivePhase === 'idle' ? idleTpl : (phaseTpl || activeTpl);

    details = sanitizeText(renderTemplate(chosenTpl.details || '', vars));
    stateText = sanitizeText(renderTemplate(chosenTpl.state || '', vars));
    detailsUrl = sanitizeUrl(renderTemplate(config?.urls?.detailsUrl || '', vars));
    stateUrl = sanitizeUrl(renderTemplate(config?.urls?.stateUrl || '', vars));
    assets = resolveAssets(config, vars, effectivePhase);
    buttons = resolveButtons(config?.buttons, vars);
  }

  const { timestamps, mode: timerMode } = resolveTimestamps(config, state || {}, nowMs);

  let party;
  if (config?.party?.enabled) {
    const max = Math.max(1, Number(config.party.max || 4));
    const computedSize =
      config.party.mode === 'subagents'
        ? Math.max(1, 1 + (Number(state?.subagents) || 0))
        : Math.max(1, Number(config.party.size || 1));
    party = {
      id: String(config.party.id || 'antigravity-session').slice(0, DISCORD_LIMITS.textMax),
      size: [Math.min(computedSize, max), max],
    };
  }

  const activity = {
    type: activityType,
    status_display_type: statusDisplayType,
  };
  if (details) activity.details = details;
  if (detailsUrl) activity.details_url = detailsUrl;
  if (stateText) activity.state = stateText;
  if (stateUrl) activity.state_url = stateUrl;
  if (timestamps) activity.timestamps = timestamps;
  if (assets) activity.assets = assets;
  if (buttons) activity.buttons = buttons;
  if (party) activity.party = party;

  const appName = config?.advanced?.appNameLabel || 'Antigravity';
  const verb = ACTIVITY_TYPES[activityType] || 'Playing';
  const memberListText =
    statusDisplayType === 2 && details
      ? `${verb} ${details}`
      : statusDisplayType === 1 && stateText
        ? `${verb} ${stateText}`
        : `${verb} ${appName}`;

  return {
    shouldClear: false,
    reason: overrideActive ? 'override' : 'active',
    effectivePhase,
    privacyActive: Boolean(privacyFlags.privacyMode),
    activity,
    preview: {
      appName,
      activityVerb: verb,
      statusDisplayLabel: STATUS_DISPLAY_TYPES[statusDisplayType] || 'Name',
      memberListText,
      timerMode,
      overrideActive,
      hiddenWorkspaceMatched: hiddenMatch,
      vars,
    },
  };
}
