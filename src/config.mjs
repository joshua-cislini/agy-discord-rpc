import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ACTIVITY_TYPES,
  DEFAULT_CLIENT_ID,
  DEFAULT_CONFIG,
  DISCORD_LIMITS,
  PRESETS,
  STATUS_DISPLAY_TYPES,
} from './constants.mjs';

const CLIENT_ID_RE = /^\d{17,20}$/;

/**
 * Clone a JSON-serializable object cleanly.
 */
export function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Resolve persistent plugin data directory without trusting unexpanded placeholders.
 */
export function resolveDataDir(env = process.env) {
  const candidates = [
    env?.DISCORD_RPC_PLUGIN_DATA,
    env?.PLUGIN_DATA,
  ];
  for (const raw of candidates) {
    const val = String(raw || '').trim();
    if (val && !val.includes('${')) {
      return path.resolve(val);
    }
  }
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'discord-rpc');
}

export function getConfigFilePath(dataDir) {
  return path.join(dataDir, 'config.json');
}

/**
 * Atomically write JSON data to disk using temp-file + rename.
 */
export function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`,
  );
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  fs.renameSync(tmpPath, filePath);
}

const REPLACE_MAP_KEYS = new Set(['languageImages', 'phaseImages', 'customPresets']);

/**
 * Deep-merge config patches while replacing arrays and handling map keys predictably.
 */
export function deepMergeConfig(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return cloneJson(base);
  }
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [key, val] of Object.entries(patch)) {
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      out[key] = cloneJson(val);
      continue;
    }
    if (
      val !== null &&
      typeof val === 'object' &&
      out[key] !== null &&
      typeof out[key] === 'object' &&
      !Array.isArray(out[key])
    ) {
      if (REPLACE_MAP_KEYS.has(key)) {
        const merged = { ...out[key] };
        for (const [subKey, subVal] of Object.entries(val)) {
          if (subVal === null || subVal === '') {
            delete merged[subKey];
          } else {
            merged[subKey] = cloneJson(subVal);
          }
        }
        out[key] = merged;
      } else {
        out[key] = deepMergeConfig(out[key], val);
      }
      continue;
    }
    out[key] = val;
  }
  return out;
}

/**
 * Normalize loaded config against DEFAULT_CONFIG and optional env overrides.
 */
export function normalizeConfig(raw, env = process.env) {
  const merged = deepMergeConfig(cloneJson(DEFAULT_CONFIG), raw || {});
  const explicitClientId = typeof raw?.clientId === 'string' ? raw.clientId.trim() : '';
  if (explicitClientId) {
    merged.clientId = explicitClientId;
  } else if (env?.DISCORD_CLIENT_ID && String(env.DISCORD_CLIENT_ID).trim()) {
    merged.clientId = String(env.DISCORD_CLIENT_ID).trim();
  } else {
    merged.clientId = String(merged.clientId || DEFAULT_CLIENT_ID).trim();
  }
  if (!Array.isArray(merged.buttons)) {
    merged.buttons = cloneJson(DEFAULT_CONFIG.buttons);
  }
  merged.buttons = merged.buttons.slice(0, DISCORD_LIMITS.maxButtons).map((btn) => ({
    enabled: Boolean(btn?.enabled),
    label: String(btn?.label ?? ''),
    url: String(btn?.url ?? ''),
  }));
  while (merged.buttons.length < DISCORD_LIMITS.maxButtons) {
    merged.buttons.push({ enabled: false, label: '', url: '' });
  }
  if (!Array.isArray(merged.privacy?.hiddenWorkspaces)) {
    merged.privacy.hiddenWorkspaces = [];
  }
  if (!merged.advanced || typeof merged.advanced !== 'object') {
    merged.advanced = cloneJson(DEFAULT_CONFIG.advanced);
  }
  const minInt = Number(merged.advanced.minUpdateIntervalMs);
  merged.advanced.minUpdateIntervalMs = Number.isFinite(minInt) && minInt >= 1000 ? minInt : 15000;
  const recInt = Number(merged.advanced.reconnectIntervalMs);
  merged.advanced.reconnectIntervalMs = Number.isFinite(recInt) && recInt >= 1000 ? recInt : 5000;
  return merged;
}

export function loadConfig(dataDir, env = process.env) {
  const filePath = getConfigFilePath(dataDir);
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return normalizeConfig(parsed, env);
    }
  } catch {
    // Fall back to defaults on corrupted config
  }
  return normalizeConfig({}, env);
}

export function saveConfig(dataDir, config, env = process.env) {
  const normalized = normalizeConfig(config, env);
  writeJsonAtomic(getConfigFilePath(dataDir), normalized);
  return normalized;
}

/**
 * Apply a built-in or user custom preset while preserving clientId, hiddenWorkspaces, and customPresets.
 */
export function applyPresetToConfig(currentConfig, presetName) {
  const key = String(presetName || '').trim();
  const builtIn = PRESETS[key];
  const custom = currentConfig?.customPresets?.[key];
  if (!builtIn && !custom) {
    throw new Error(`Unknown preset "${key}". Available built-in presets: ${Object.keys(PRESETS).join(', ')}`);
  }
  const patch = builtIn ? builtIn.patch : custom.patch;
  const preservedClientId = currentConfig.clientId || '';
  const preservedHidden = cloneJson(currentConfig.privacy?.hiddenWorkspaces || []);
  const preservedCustom = cloneJson(currentConfig.customPresets || {});
  const merged = deepMergeConfig(cloneJson(currentConfig), patch);
  merged.preset = key;
  merged.clientId = preservedClientId;
  merged.privacy.hiddenWorkspaces = preservedHidden;
  merged.customPresets = preservedCustom;
  return normalizeConfig(merged);
}

export function saveCustomPreset(currentConfig, name, description = '') {
  const key = String(name || '').trim();
  if (!key) throw new Error('Preset name is required');
  if (PRESETS[key]) throw new Error(`Cannot overwrite built-in preset "${key}"`);
  const snapshot = cloneJson(currentConfig);
  delete snapshot.clientId;
  delete snapshot.customPresets;
  delete snapshot.override;
  const next = cloneJson(currentConfig);
  next.customPresets = {
    ...(next.customPresets || {}),
    [key]: {
      label: key,
      description: String(description || 'Custom user preset'),
      savedAt: new Date().toISOString(),
      patch: snapshot,
    },
  };
  next.preset = key;
  return normalizeConfig(next);
}

export function deleteCustomPreset(currentConfig, name) {
  const key = String(name || '').trim();
  if (!currentConfig?.customPresets?.[key]) {
    throw new Error(`Custom preset "${key}" does not exist`);
  }
  const next = cloneJson(currentConfig);
  delete next.customPresets[key];
  if (next.preset === key) {
    next.preset = 'custom';
  }
  return normalizeConfig(next);
}

export function isValidHttpUrl(value) {
  if (!value || typeof value !== 'string') return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Validate config and rendered Discord Rich Presence payload against
 * Discord IPC constraints and Discord's Rich Presence Best Practices.
 */
export function lintConfigAndPayload(config, rendered) {
  const errors = [];
  const warnings = [];
  const tips = [];

  const clientId = String(config?.clientId || '').trim();
  if (!clientId) {
    errors.push('Missing Discord Application Client ID (clientId). Create an app at https://discord.com/developers/applications.');
  } else if (!CLIENT_ID_RE.test(clientId)) {
    errors.push(`Invalid clientId "${clientId}": must be a 17–20 digit numeric Discord Application ID (not a bot token).`);
  }

  if (!Object.prototype.hasOwnProperty.call(ACTIVITY_TYPES, Number(config?.activityType ?? 0))) {
    errors.push(`Unsupported activityType "${config?.activityType}". Valid values: 0 (Playing), 2 (Listening), 3 (Watching), 5 (Competing).`);
  }

  if (!Object.prototype.hasOwnProperty.call(STATUS_DISPLAY_TYPES, Number(config?.statusDisplayType ?? 0))) {
    errors.push(`Unsupported statusDisplayType "${config?.statusDisplayType}". Valid values: 0 (Name), 1 (State), 2 (Details).`);
  }

  const minInterval = Number(config?.advanced?.minUpdateIntervalMs ?? 15000);
  if (minInterval < DISCORD_LIMITS.recommendedMinIntervalMs) {
    warnings.push(
      `minUpdateIntervalMs (${minInterval}ms) is below Discord's recommended 15000ms cadence and may trigger IPC rate limits.`,
    );
  }

  const appName = String(config?.advanced?.appNameLabel || 'Antigravity').trim().toLowerCase();
  const statusDisplayType = Number(config?.statusDisplayType ?? 0);
  const activity = rendered?.activity;

  if (activity) {
    for (const field of ['details', 'state']) {
      const val = activity[field];
      if (!val) continue;
      if (val.length < DISCORD_LIMITS.textMin) {
        errors.push(`${field} must be at least ${DISCORD_LIMITS.textMin} characters.`);
      }
      if (val.length > DISCORD_LIMITS.textMax) {
        errors.push(`${field} exceeds ${DISCORD_LIMITS.textMax} characters.`);
      }
      if (val.length > 48) {
        warnings.push(`${field} is ${val.length} chars; Discord Best Practices recommend concise text (<48 chars) to avoid wrapping on mini-profiles.`);
      }
      if (statusDisplayType === 0 && appName && val.toLowerCase().includes(appName)) {
        warnings.push(`${field} repeats "${config?.advanced?.appNameLabel || 'Antigravity'}", which Discord already renders above it when statusDisplayType is 0 (Name).`);
      }
    }

    for (const urlField of ['details_url', 'state_url']) {
      if (activity[urlField]) {
        if (!isValidHttpUrl(activity[urlField])) {
          errors.push(`${urlField} must be an http:// or https:// URL.`);
        } else if (activity[urlField].length > DISCORD_LIMITS.urlMax) {
          errors.push(`${urlField} exceeds ${DISCORD_LIMITS.urlMax} characters.`);
        }
      }
    }

    if (activity.assets) {
      for (const txtField of ['large_text', 'small_text']) {
        const val = activity.assets[txtField];
        if (val && val.length < DISCORD_LIMITS.textMin) {
          errors.push(`assets.${txtField} must be at least ${DISCORD_LIMITS.textMin} characters.`);
        }
      }
      for (const imgField of ['large_image', 'small_image']) {
        const val = activity.assets[imgField];
        if (val && val.length > DISCORD_LIMITS.assetKeyMax) {
          errors.push(`assets.${imgField} exceeds ${DISCORD_LIMITS.assetKeyMax} characters.`);
        }
      }
      for (const urlField of ['large_url', 'small_url']) {
        const val = activity.assets[urlField];
        if (val && !isValidHttpUrl(val)) {
          errors.push(`assets.${urlField} must be an http:// or https:// URL.`);
        }
      }
    }

    if (Array.isArray(activity.buttons)) {
      if (activity.buttons.length > DISCORD_LIMITS.maxButtons) {
        errors.push(`Discord allows at most ${DISCORD_LIMITS.maxButtons} buttons.`);
      }
      activity.buttons.forEach((btn, idx) => {
        if (!btn.label || btn.label.length > DISCORD_LIMITS.buttonLabelMax) {
          errors.push(`Button ${idx + 1} label must be 1..${DISCORD_LIMITS.buttonLabelMax} characters.`);
        }
        if (!isValidHttpUrl(btn.url)) {
          errors.push(`Button ${idx + 1} URL must start with http:// or https://.`);
        } else if (btn.url.length > DISCORD_LIMITS.buttonUrlMax) {
          errors.push(`Button ${idx + 1} URL exceeds ${DISCORD_LIMITS.buttonUrlMax} characters.`);
        }
      });
    }

    if (activity.timestamps) {
      for (const k of ['start', 'end']) {
        const ts = activity.timestamps[k];
        if (ts !== undefined && ts > 10_000_000_000) {
          errors.push(`timestamps.${k} (${ts}) appears to be in milliseconds; Discord local IPC requires Unix seconds.`);
        }
      }
    }
  }

  // Check configured buttons that might be skipped due to unresolved {repoUrl}
  for (const [idx, btn] of (config?.buttons || []).entries()) {
    if (!btn?.enabled) continue;
    if (btn.url.includes('{repoUrl}') && (!config?.privacy?.allowRepoLinks || config?.privacy?.privacyMode)) {
      tips.push(`Button ${idx + 1} uses {repoUrl}, which is suppressed until privacy.allowRepoLinks is true and privacyMode is off.`);
    }
    if (!btn.label?.trim()) {
      warnings.push(`Enabled button ${idx + 1} has an empty label and will be omitted.`);
    }
  }

  if (config?.assets?.showLargeImage && !config?.assets?.largeImage) {
    tips.push('No largeImage asset key or URL is set; upload a 1024x1024 asset in Discord Developer Portal or set an https:// image URL.');
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    tips,
  };
}
