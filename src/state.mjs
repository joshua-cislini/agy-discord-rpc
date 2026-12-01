import fs from 'node:fs';
import path from 'node:path';
import {
  BASENAME_LANGUAGE_MAP,
  EXTENSION_LANGUAGE_MAP,
} from './constants.mjs';
import { writeJsonAtomic } from './config.mjs';

export function getStateFilePath(dataDir) {
  return path.join(dataDir, 'activity-state.json');
}

export function createInitialState(nowMs = Date.now()) {
  return {
    version: 1,
    sessionStartedAtMs: nowMs,
    workspaceStartedAtMs: nowMs,
    fileStartedAtMs: nowMs,
    turnStartedAtMs: nowMs,
    lastEventAtMs: nowMs,
    idleSinceMs: null,
    phase: 'working',
    workspacePath: '',
    workspaceName: '',
    filePath: '',
    fileName: '',
    fileExt: '',
    language: '',
    branch: '',
    repo: '',
    repoUrl: '',
    model: 'Auto',
    tool: '',
    conversationId: '',
    lastUserInput: '',
    filesTouched: [],
    toolsCount: 0,
    invocations: 0,
    subagents: 0,
  };
}

export function detectLanguage(filePath) {
  if (!filePath || typeof filePath !== 'string') return '';
  const base = path.basename(filePath).toLowerCase();
  if (BASENAME_LANGUAGE_MAP[base]) {
    return BASENAME_LANGUAGE_MAP[base];
  }
  const ext = path.extname(base).toLowerCase();
  if (ext && EXTENSION_LANGUAGE_MAP[ext]) {
    return EXTENSION_LANGUAGE_MAP[ext];
  }
  return '';
}

export function humanizeModelName(rawModel) {
  const raw = String(rawModel || '').trim();
  if (!raw || raw.toLowerCase() === 'auto') return 'Auto';
  const cleaned = raw
    .replace(/^models\//i, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  return cleaned
    .split(/\s+/)
    .map((part) => {
      if (/^\d+(\.\d+)*$/.test(part)) return part;
      if (part.toLowerCase() === 'pro' || part.toLowerCase() === 'flash' || part.toLowerCase() === 'lite') {
        return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
      }
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

/**
 * Normalize git remote URLs (SSH/HTTPS) into clickable HTTPS URLs + owner/repo label.
 */
export function normalizeGitRemote(remoteUrl) {
  const raw = String(remoteUrl || '').trim();
  if (!raw) return { repo: '', repoUrl: '' };

  let httpsUrl = '';
  let repo = '';

  const scpMatch = raw.match(/^git@([^:]+):(.+?)(?:\.git)?$/i);
  if (scpMatch) {
    const host = scpMatch[1];
    const repoPath = scpMatch[2].replace(/^\/+/, '');
    httpsUrl = `https://${host}/${repoPath}`;
    repo = repoPath;
  } else if (/^ssh:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      const repoPath = parsed.pathname.replace(/^\/+/, '').replace(/\.git$/i, '');
      httpsUrl = `https://${parsed.hostname}/${repoPath}`;
      repo = repoPath;
    } catch {
      return { repo: '', repoUrl: '' };
    }
  } else if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      const repoPath = parsed.pathname.replace(/^\/+/, '').replace(/\.git$/i, '');
      httpsUrl = `https://${parsed.host}/${repoPath}`;
      repo = repoPath;
    } catch {
      return { repo: '', repoUrl: '' };
    }
  }

  return { repo, repoUrl: httpsUrl };
}

/**
 * Pure-FS Git metadata discovery (no subprocess spawns).
 * Walks up to 6 parent directories looking for .git/HEAD and .git/config.
 */
export function readGitInfo(startPath) {
  const empty = { branch: '', repo: '', repoUrl: '' };
  if (!startPath || typeof startPath !== 'string') return empty;

  let current = path.resolve(startPath);
  try {
    if (fs.existsSync(current) && fs.statSync(current).isFile()) {
      current = path.dirname(current);
    }
  } catch {
    return empty;
  }

  let gitDir = '';
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(current, '.git');
    try {
      if (fs.existsSync(candidate)) {
        const stat = fs.statSync(candidate);
        if (stat.isDirectory()) {
          gitDir = candidate;
          break;
        }
        if (stat.isFile()) {
          const content = fs.readFileSync(candidate, 'utf8');
          const match = content.match(/^gitdir:\s*(.+)$/im);
          if (match) {
            gitDir = path.resolve(current, match[1].trim());
            break;
          }
        }
      }
    } catch {
      // ignore access errors
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  if (!gitDir) return empty;

  let branch = '';
  try {
    const headRaw = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    const refMatch = headRaw.match(/^ref:\s*refs\/heads\/(.+)$/i);
    if (refMatch) {
      branch = refMatch[1].trim();
    } else if (/^[0-9a-f]{7,40}$/i.test(headRaw)) {
      branch = headRaw.slice(0, 7);
    }
  } catch {
    // ignore missing HEAD
  }

  let repo = '';
  let repoUrl = '';
  try {
    const cfgPath = fs.existsSync(path.join(gitDir, 'config'))
      ? path.join(gitDir, 'config')
      : path.join(path.dirname(gitDir), 'config');
    if (fs.existsSync(cfgPath)) {
      const cfgRaw = fs.readFileSync(cfgPath, 'utf8');
      const originSection = cfgRaw.match(/\[remote\s+"origin"\]([\s\S]*?)(?:\n\[|$)/i);
      if (originSection) {
        const urlMatch = originSection[1].match(/^\s*url\s*=\s*(.+)$/im);
        if (urlMatch) {
          const normalized = normalizeGitRemote(urlMatch[1]);
          repo = normalized.repo;
          repoUrl = normalized.repoUrl;
        }
      }
    }
  } catch {
    // ignore git config errors
  }

  return { branch, repo, repoUrl };
}

function extractFilePathFromArgs(args) {
  if (!args || typeof args !== 'object') return '';
  const directKeys = [
    'Path',
    'path',
    'file_path',
    'filePath',
    'TargetFile',
    'targetFile',
    'AbsolutePath',
    'absolutePath',
    'File',
    'file',
  ];
  for (const key of directKeys) {
    if (typeof args[key] === 'string' && args[key].trim()) {
      return args[key].trim();
    }
  }
  if (typeof args.SearchPath === 'string' && args.SearchPath.trim()) {
    return args.SearchPath.trim();
  }
  return '';
}

/**
 * Classify an Antigravity tool call into a Rich Presence phase and context.
 */
export function classifyTool(toolName, args = {}) {
  const name = String(toolName || '').trim();
  const lower = name.toLowerCase();
  const filePath = extractFilePathFromArgs(args);

  if (
    lower.includes('edit') ||
    lower.includes('write') ||
    lower.includes('replace') ||
    lower.includes('multi_replace') ||
    lower.includes('patch')
  ) {
    return { phase: 'editing', filePath, toolLabel: name };
  }
  if (
    lower.includes('read_file') ||
    lower.includes('view_file') ||
    lower.includes('view_code') ||
    lower.includes('read_resource')
  ) {
    return { phase: 'reading', filePath, toolLabel: name };
  }
  if (
    lower.includes('run_command') ||
    lower.includes('terminal') ||
    lower.includes('command_status') ||
    lower.includes('run_workflow')
  ) {
    return { phase: 'running', filePath, toolLabel: name };
  }
  if (
    lower.includes('search') ||
    lower.includes('grep') ||
    lower.includes('find_by_name') ||
    lower.includes('list_dir') ||
    lower.includes('web_search') ||
    lower.includes('gemini_search_docs') ||
    lower.includes('gemini_get_doc')
  ) {
    return { phase: 'researching', filePath, toolLabel: name };
  }
  if (lower.includes('browser')) {
    return { phase: 'browsing', filePath, toolLabel: name };
  }
  if (
    lower.includes('subagent') ||
    lower.includes('swarm') ||
    lower.includes('send_message') ||
    lower.includes('plan_mode')
  ) {
    return { phase: 'orchestrating', filePath, toolLabel: name };
  }
  if (lower.startsWith('mcp_') || lower.includes('call_mcp_tool')) {
    return { phase: 'using_mcp', filePath, toolLabel: name };
  }
  return { phase: 'working', filePath, toolLabel: name };
}

export function readActivityState(dataDir, nowMs = Date.now()) {
  const filePath = getStateFilePath(dataDir);
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return {
        ...createInitialState(nowMs),
        ...parsed,
        filesTouched: Array.isArray(parsed?.filesTouched) ? parsed.filesTouched : [],
      };
    }
  } catch {
    // Ignore parse errors
  }
  return createInitialState(nowMs);
}

/**
 * Update persisted activity state from an Antigravity lifecycle hook payload.
 */
export function updateActivityState(dataDir, hookPayload, nowMs = Date.now()) {
  const prev = readActivityState(dataDir, nowMs);
  const next = {
    ...prev,
    lastEventAtMs: nowMs,
  };

  const eventName = String(hookPayload?.hookEventName || '').trim();
  const workspacePaths = Array.isArray(hookPayload?.workspacePaths) ? hookPayload.workspacePaths : [];
  const nextWorkspacePath = String(
    workspacePaths[0] || hookPayload?.cwd || prev.workspacePath || '',
  ).trim();

  if (nextWorkspacePath && nextWorkspacePath !== prev.workspacePath) {
    next.workspacePath = nextWorkspacePath;
    next.workspaceName = path.basename(nextWorkspacePath) || nextWorkspacePath;
    next.workspaceStartedAtMs = nowMs;
  } else if (nextWorkspacePath && !next.workspaceName) {
    next.workspaceName = path.basename(nextWorkspacePath) || nextWorkspacePath;
  }

  if (hookPayload?.conversationId) {
    next.conversationId = String(hookPayload.conversationId);
  }
  if (hookPayload?.modelName) {
    next.model = humanizeModelName(hookPayload.modelName);
  }
  if (typeof hookPayload?.lastUserInput === 'string' && hookPayload.lastUserInput.trim()) {
    next.lastUserInput = hookPayload.lastUserInput.trim().replace(/\s+/g, ' ').slice(0, 120);
  }

  if (eventName === 'SessionStart') {
    next.sessionStartedAtMs = prev.sessionStartedAtMs || nowMs;
    next.turnStartedAtMs = nowMs;
    next.idleSinceMs = null;
    next.phase = 'working';
  } else if (eventName === 'PreInvocation') {
    next.phase = 'thinking';
    next.turnStartedAtMs = nowMs;
    next.idleSinceMs = null;
    next.invocations = (Number(prev.invocations) || 0) + 1;
  } else if (eventName === 'PostToolUse') {
    next.idleSinceMs = null;
    next.toolsCount = (Number(prev.toolsCount) || 0) + 1;
    const toolName = String(hookPayload?.toolCall?.name || '').trim();
    const toolArgs = hookPayload?.toolCall?.args || {};
    const classified = classifyTool(toolName, toolArgs);
    next.phase = classified.phase;
    next.tool = classified.toolLabel || next.tool;

    if (classified.phase === 'orchestrating' && toolName.toLowerCase().includes('invoke_subagent')) {
      next.subagents = (Number(prev.subagents) || 0) + 1;
    }

    if (classified.filePath) {
      const resolvedFile = path.isAbsolute(classified.filePath)
        ? classified.filePath
        : next.workspacePath
          ? path.resolve(next.workspacePath, classified.filePath)
          : classified.filePath;
      if (resolvedFile !== prev.filePath) {
        next.fileStartedAtMs = nowMs;
      }
      next.filePath = resolvedFile;
      next.fileName = path.basename(resolvedFile);
      next.fileExt = path.extname(resolvedFile).toLowerCase();
      next.language = detectLanguage(resolvedFile) || prev.language;

      const touched = new Set(Array.isArray(prev.filesTouched) ? prev.filesTouched : []);
      touched.add(resolvedFile);
      next.filesTouched = Array.from(touched).slice(-200);
    }
  } else if (eventName === 'PostInvocation') {
    next.idleSinceMs = null;
    if (next.phase === 'idle') {
      next.phase = 'working';
    }
  } else if (eventName === 'Stop') {
    next.phase = 'idle';
    next.idleSinceMs = nowMs;
  }

  const gitLookupPath = next.workspacePath || (next.filePath ? path.dirname(next.filePath) : '');
  if (gitLookupPath) {
    const git = readGitInfo(gitLookupPath);
    if (git.branch) next.branch = git.branch;
    if (git.repo) next.repo = git.repo;
    if (git.repoUrl) next.repoUrl = git.repoUrl;
  }

  writeJsonAtomic(getStateFilePath(dataDir), next);
  return next;
}
