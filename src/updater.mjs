import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const DEFAULT_REPO = { owner: 'joshua-cislini', repo: 'agy-discord-rpc' };

const TRUSTED_GITHUB_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

const SYNC_ENTRIES = [
  'plugin.json',
  'package.json',
  'hooks.json',
  'mcp_config.json',
  'README.md',
  'LICENSE',
  'assets',
  'rules',
  'scripts',
  'skills',
  'src',
];

const EXECUTABLE_SCRIPTS = [
  'scripts/hook-report.mjs',
  'scripts/hook-report.sh',
  'scripts/mcp-server.mjs',
  'scripts/update.mjs',
];

/**
 * Parse a semantic version string (with optional leading "v") into comparable parts.
 */
export function parseSemver(raw) {
  const cleaned = String(raw || '').trim().replace(/^v/i, '');
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/**
 * Compare two semantic version strings (-1 if a < b, 0 if equal, 1 if a > b).
 */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return String(a || '').localeCompare(String(b || ''));
  }

  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) {
      return pa[key] > pb[key] ? 1 : -1;
    }
  }

  const preA = pa.prerelease;
  const preB = pb.prerelease;
  if (preA.length === 0 && preB.length === 0) return 0;
  if (preA.length === 0) return 1;
  if (preB.length === 0) return -1;

  const len = Math.max(preA.length, preB.length);
  for (let i = 0; i < len; i++) {
    if (i >= preA.length) return -1;
    if (i >= preB.length) return 1;
    const idA = preA[i];
    const idB = preB[i];
    const numA = /^\d+$/.test(idA);
    const numB = /^\d+$/.test(idB);
    if (numA && numB) {
      const diff = Number(idA) - Number(idB);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (numA !== numB) {
      return numA ? -1 : 1;
    } else if (idA !== idB) {
      return idA > idB ? 1 : -1;
    }
  }
  return 0;
}

/**
 * Extract `{ owner, repo }` from a GitHub repository URL or string.
 */
export function parseGitHubRepo(repository) {
  const raw = typeof repository === 'string'
    ? repository
    : typeof repository?.url === 'string'
      ? repository.url
      : '';
  const match = raw.trim().match(/github\.com[:/]([^/]+)\/([^/#?]+?)(?:\.git)?(?:[/?#]|$)/i);
  if (!match) return { ...DEFAULT_REPO };
  return {
    owner: match[1],
    repo: match[2],
  };
}

/**
 * Verify a download or API URL uses HTTPS on a trusted GitHub host.
 */
export function isTrustedGitHubUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:' && TRUSTED_GITHUB_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Detect whether the plugin root is a Git clone or an extracted/copied directory.
 */
export function detectInstallType(pluginRoot) {
  return fs.existsSync(path.join(pluginRoot, '.git')) ? 'git' : 'directory';
}

function readManifest(pluginRoot) {
  const manifestPath = path.join(pluginRoot, 'plugin.json');
  const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  return {
    name: String(raw?.name || 'discord-rpc').trim(),
    version: String(raw?.version || '1.0.0').trim(),
    repository: raw?.repository || `https://github.com/${DEFAULT_REPO.owner}/${DEFAULT_REPO.repo}`,
  };
}

function findPluginDir(extractRoot) {
  const direct = path.join(extractRoot, 'plugin.json');
  if (fs.existsSync(direct)) return extractRoot;

  const entries = fs.readdirSync(extractRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(extractRoot, entry.name);
    if (fs.existsSync(path.join(candidate, 'plugin.json'))) {
      return candidate;
    }
  }
  throw new Error('Extracted update archive does not contain plugin.json');
}

function preserveWindowsHookIfNeeded(pluginRoot, hadWindowsCmdHook) {
  if (!hadWindowsCmdHook) return false;
  const hooksPath = path.join(pluginRoot, 'hooks.json');
  if (!fs.existsSync(hooksPath)) return false;
  const raw = fs.readFileSync(hooksPath, 'utf8');
  if (raw.includes('hook-report.cmd')) return true;
  const updated = raw.replaceAll('node ./scripts/hook-report.mjs', '.\\\\scripts\\\\hook-report.cmd');
  if (updated !== raw) {
    fs.writeFileSync(hooksPath, updated, 'utf8');
    return true;
  }
  return false;
}

/**
 * Check GitHub Releases (falling back to tags if no release exists) for a newer plugin version.
 */
export async function checkForUpdate({ pluginRoot, fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  if (!pluginRoot) throw new Error('pluginRoot is required');
  const manifest = readManifest(pluginRoot);
  const { owner, repo } = parseGitHubRepo(manifest.repository);
  const repoSlug = `${owner}/${repo}`;
  const repoUrl = `https://github.com/${repoSlug}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': `agy-discord-rpc/${manifest.version}`,
  };

  const latestUrl = `https://api.github.com/repos/${repoSlug}/releases/latest`;
  let releaseData = null;

  const latestResp = await fetchImpl(latestUrl, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (latestResp.status === 404) {
    const tagsResp = await fetchImpl(`https://api.github.com/repos/${repoSlug}/tags?per_page=1`, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!tagsResp.ok) {
      throw new Error(`GitHub tags lookup failed (${tagsResp.status})`);
    }
    const tags = await tagsResp.json();
    const firstTag = Array.isArray(tags) ? tags[0] : null;
    if (!firstTag?.name) {
      throw new Error(`No releases or tags found for ${repoSlug}`);
    }
    const tag = String(firstTag.name).trim();
    releaseData = {
      tag_name: tag,
      name: tag,
      html_url: `${repoUrl}/releases/tag/${encodeURIComponent(tag)}`,
      body: '',
      published_at: null,
      tarball_url: firstTag.tarball_url || `https://api.github.com/repos/${repoSlug}/tarball/${encodeURIComponent(tag)}`,
      zipball_url: firstTag.zipball_url || `https://api.github.com/repos/${repoSlug}/zipball/${encodeURIComponent(tag)}`,
    };
  } else if (!latestResp.ok) {
    throw new Error(`GitHub release lookup failed (${latestResp.status})`);
  } else {
    releaseData = await latestResp.json();
  }

  const latestTag = String(releaseData?.tag_name || '').trim();
  const latestVersion = latestTag.replace(/^v/i, '');
  if (!latestVersion) {
    throw new Error('Latest GitHub release is missing tag_name');
  }

  const updateAvailable = compareSemver(latestVersion, manifest.version) > 0;

  return {
    ok: true,
    currentVersion: manifest.version,
    latestVersion,
    latestTag,
    updateAvailable,
    releaseName: String(releaseData?.name || latestTag),
    releaseUrl: String(releaseData?.html_url || `${repoUrl}/releases/latest`),
    releaseNotes: String(releaseData?.body || ''),
    publishedAt: releaseData?.published_at || null,
    tarballUrl: String(
      releaseData?.tarball_url || `https://api.github.com/repos/${repoSlug}/tarball/${encodeURIComponent(latestTag)}`,
    ),
    zipballUrl: String(
      releaseData?.zipball_url || `https://api.github.com/repos/${repoSlug}/zipball/${encodeURIComponent(latestTag)}`,
    ),
    repository: repoUrl,
    installType: detectInstallType(pluginRoot),
  };
}

/**
 * Download and install the latest GitHub Release (or fast-forward a clean git install),
 * preserving user config in PLUGIN_DATA and Windows hook-report.cmd overrides in hooks.json.
 */
export async function installLatestUpdate({
  pluginRoot,
  force = false,
  fetchImpl = fetch,
  execFileImpl = execFileAsync,
  timeoutMs = 15000,
} = {}) {
  const check = await checkForUpdate({ pluginRoot, fetchImpl, timeoutMs });
  if (!check.updateAvailable && !force) {
    return {
      ...check,
      updated: false,
      skipped: true,
      reason: 'already_up_to_date',
      restartRequired: false,
    };
  }

  const hooksPath = path.join(pluginRoot, 'hooks.json');
  const hadWindowsCmdHook = fs.existsSync(hooksPath)
    && fs.readFileSync(hooksPath, 'utf8').includes('hook-report.cmd');

  if (check.installType === 'git') {
    const statusOut = await execFileImpl('git', ['status', '--porcelain'], { cwd: pluginRoot });
    const dirtyLines = String(statusOut?.stdout || '')
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter(Boolean);

    const nonHookDirty = dirtyLines.filter((line) => !line.endsWith('hooks.json'));
    if (nonHookDirty.length > 0 && !force) {
      return {
        ...check,
        updated: false,
        skipped: true,
        reason: 'dirty_git_worktree',
        error: `Uncommitted local changes prevent automatic git update (${nonHookDirty.length} file(s) modified). Commit, stash, or pass force=true.`,
        restartRequired: false,
      };
    }

    if (hadWindowsCmdHook && dirtyLines.some((line) => line.endsWith('hooks.json'))) {
      await execFileImpl('git', ['checkout', '--', 'hooks.json'], { cwd: pluginRoot });
    }

    await execFileImpl('git', ['fetch', '--tags', 'origin'], { cwd: pluginRoot });
    try {
      await execFileImpl('git', ['merge', '--ff-only', check.latestTag], { cwd: pluginRoot });
    } catch {
      await execFileImpl('git', ['checkout', '--detach', check.latestTag], { cwd: pluginRoot });
    }
  } else {
    const downloadUrl = check.tarballUrl || check.zipballUrl;
    if (!isTrustedGitHubUrl(downloadUrl)) {
      throw new Error(`Refusing untrusted download URL: ${downloadUrl}`);
    }

    const resp = await fetchImpl(downloadUrl, {
      headers: {
        Accept: 'application/octet-stream',
        'User-Agent': `agy-discord-rpc/${check.currentVersion}`,
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!resp.ok) {
      throw new Error(`Failed to download update archive (${resp.status})`);
    }
    if (resp.url && !isTrustedGitHubUrl(resp.url)) {
      throw new Error(`Refusing untrusted redirect URL: ${resp.url}`);
    }

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'discord-rpc-update-'));
    try {
      const archiveBytes = Buffer.from(await resp.arrayBuffer());
      const isZip = !check.tarballUrl || (resp.url || downloadUrl).toLowerCase().endsWith('.zip');
      const archivePath = path.join(tmpRoot, isZip ? 'release.zip' : 'release.tar.gz');
      const extractDir = path.join(tmpRoot, 'extracted');
      fs.mkdirSync(extractDir, { recursive: true });
      fs.writeFileSync(archivePath, archiveBytes);

      if (isZip) {
        if (process.platform === 'win32') {
          await execFileImpl(
            'powershell',
            [
              '-NoProfile',
              '-Command',
              `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
            ],
            { cwd: tmpRoot },
          );
        } else {
          await execFileImpl('unzip', ['-q', archivePath, '-d', extractDir], { cwd: tmpRoot });
        }
      } else {
        await execFileImpl('tar', ['-xzf', archivePath, '-C', extractDir], { cwd: tmpRoot });
      }

      const sourceDir = findPluginDir(extractDir);
      const stagedManifest = readManifest(sourceDir);
      if (stagedManifest.name !== 'discord-rpc') {
        throw new Error(`Unexpected plugin name "${stagedManifest.name}" in update archive`);
      }

      for (const entry of SYNC_ENTRIES) {
        const srcEntry = path.join(sourceDir, entry);
        if (!fs.existsSync(srcEntry)) continue;
        const destEntry = path.join(pluginRoot, entry);
        fs.cpSync(srcEntry, destEntry, { recursive: true, force: true });
      }

      if (process.platform !== 'win32') {
        for (const rel of EXECUTABLE_SCRIPTS) {
          const target = path.join(pluginRoot, rel);
          if (fs.existsSync(target)) {
            fs.chmodSync(target, 0o755);
          }
        }
      }
    } finally {
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      } catch {}
    }
  }

  const preservedWindowsHook = preserveWindowsHookIfNeeded(pluginRoot, hadWindowsCmdHook);
  const updatedManifest = readManifest(pluginRoot);

  return {
    ...check,
    updated: true,
    skipped: false,
    previousVersion: check.currentVersion,
    installedVersion: updatedManifest.version,
    preservedWindowsHook,
    restartRequired: true,
  };
}
