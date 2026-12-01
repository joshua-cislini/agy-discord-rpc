import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { promisify } from 'node:util';
import {
  checkForUpdate,
  compareSemver,
  installLatestUpdate,
  isTrustedGitHubUrl,
  parseGitHubRepo,
} from '../src/updater.mjs';

const execFileAsync = promisify(execFile);

const tempDirs = [];
function makeTempDir(prefix = 'discord-rpc-upd-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

describe('plugin updater', () => {
  it('compares semantic versions accurately', () => {
    assert.equal(compareSemver('1.0.1', '1.0.0'), 1);
    assert.equal(compareSemver('v1.0.1', '1.0.1'), 0);
    assert.equal(compareSemver('1.0.0', '1.0.1'), -1);
    assert.equal(compareSemver('1.0.0', '1.0.0-beta.1'), 1);
    assert.equal(compareSemver('1.0.0-beta.2', '1.0.0-beta.1'), 1);
    assert.equal(compareSemver('2.0.0', '1.9.9'), 1);
  });

  it('parses GitHub repository slugs and validates trusted HTTPS URLs', () => {
    assert.deepEqual(
      parseGitHubRepo('https://github.com/joshua-cislini/agy-discord-rpc.git'),
      { owner: 'joshua-cislini', repo: 'agy-discord-rpc' },
    );
    assert.deepEqual(
      parseGitHubRepo({ type: 'git', url: 'git@github.com:acme/plugin.git' }),
      { owner: 'acme', repo: 'plugin' },
    );

    assert.equal(isTrustedGitHubUrl('https://api.github.com/repos/a/b/tarball/v1.0.1'), true);
    assert.equal(isTrustedGitHubUrl('https://codeload.github.com/a/b/tar.gz/v1.0.1'), true);
    assert.equal(isTrustedGitHubUrl('http://api.github.com/repos/a/b'), false);
    assert.equal(isTrustedGitHubUrl('https://evil.example.com/archive.tar.gz'), false);
  });

  it('checks GitHub Releases and falls back to tags on 404', async () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, 'plugin.json'),
      JSON.stringify({
        name: 'discord-rpc',
        version: '1.0.0',
        repository: 'https://github.com/joshua-cislini/agy-discord-rpc',
      }),
    );

    const releaseCheck = await checkForUpdate({
      pluginRoot: dir,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          tag_name: 'v1.0.2',
          name: 'v1.0.2',
          html_url: 'https://github.com/joshua-cislini/agy-discord-rpc/releases/tag/v1.0.2',
          body: 'Bug fixes',
          tarball_url: 'https://api.github.com/repos/joshua-cislini/agy-discord-rpc/tarball/v1.0.2',
        }),
      }),
    });
    assert.equal(releaseCheck.updateAvailable, true);
    assert.equal(releaseCheck.currentVersion, '1.0.0');
    assert.equal(releaseCheck.latestVersion, '1.0.2');
    assert.equal(releaseCheck.installType, 'directory');

    const upToDate = await checkForUpdate({
      pluginRoot: dir,
      fetchImpl: async (url) => {
        if (url.endsWith('/releases/latest')) {
          return { ok: false, status: 404 };
        }
        return {
          ok: true,
          status: 200,
          json: async () => [
            {
              name: 'v1.0.0',
              tarball_url: 'https://api.github.com/repos/joshua-cislini/agy-discord-rpc/tarball/v1.0.0',
            },
          ],
        };
      },
    });
    assert.equal(upToDate.updateAvailable, false);
    assert.equal(upToDate.latestTag, 'v1.0.0');
  });

  it('installs a newer release archive into a directory install and preserves Windows hooks.json', async () => {
    const installDir = makeTempDir('discord-rpc-install-');
    const stageParent = makeTempDir('discord-rpc-stage-');
    const stageFolder = 'agy-discord-rpc-v1.0.2';
    const stageDir = path.join(stageParent, stageFolder);
    fs.mkdirSync(path.join(stageDir, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(stageDir, 'src'), { recursive: true });

    // Existing install at 1.0.0 with Windows hook-report.cmd override
    fs.mkdirSync(path.join(installDir, 'scripts'), { recursive: true });
    fs.writeFileSync(
      path.join(installDir, 'plugin.json'),
      JSON.stringify({
        name: 'discord-rpc',
        version: '1.0.0',
        repository: 'https://github.com/joshua-cislini/agy-discord-rpc',
      }),
    );
    fs.writeFileSync(
      path.join(installDir, 'hooks.json'),
      JSON.stringify({
        'discord-rpc-activity': {
          SessionStart: [{ type: 'command', command: '.\\scripts\\hook-report.cmd', timeout: 5 }],
        },
      }),
    );

    // Build a real .tar.gz archive for v1.0.2
    fs.writeFileSync(
      path.join(stageDir, 'plugin.json'),
      JSON.stringify({
        name: 'discord-rpc',
        version: '1.0.2',
        repository: 'https://github.com/joshua-cislini/agy-discord-rpc',
      }),
    );
    fs.writeFileSync(
      path.join(stageDir, 'hooks.json'),
      JSON.stringify({
        'discord-rpc-activity': {
          SessionStart: [{ type: 'command', command: 'node ./scripts/hook-report.mjs', timeout: 5 }],
        },
      }),
    );
    fs.writeFileSync(path.join(stageDir, 'src', 'marker.mjs'), 'export const v = "1.0.2";\n');

    const archivePath = path.join(stageParent, 'release.tar.gz');
    await execFileAsync('tar', ['-czf', archivePath, '-C', stageParent, stageFolder]);
    const archiveBuf = fs.readFileSync(archivePath);

    const tarballUrl = 'https://api.github.com/repos/joshua-cislini/agy-discord-rpc/tarball/v1.0.2';
    const res = await installLatestUpdate({
      pluginRoot: installDir,
      fetchImpl: async (url) => {
        if (url.endsWith('/releases/latest')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              tag_name: 'v1.0.2',
              name: 'v1.0.2',
              html_url: 'https://github.com/joshua-cislini/agy-discord-rpc/releases/tag/v1.0.2',
              tarball_url: tarballUrl,
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          url: tarballUrl,
          arrayBuffer: async () => archiveBuf.buffer.slice(
            archiveBuf.byteOffset,
            archiveBuf.byteOffset + archiveBuf.byteLength,
          ),
        };
      },
    });

    assert.equal(res.updated, true);
    assert.equal(res.previousVersion, '1.0.0');
    assert.equal(res.installedVersion, '1.0.2');
    assert.equal(res.preservedWindowsHook, true);
    assert.equal(res.restartRequired, true);

    const installedManifest = JSON.parse(fs.readFileSync(path.join(installDir, 'plugin.json'), 'utf8'));
    assert.equal(installedManifest.version, '1.0.2');
    const hooksContent = fs.readFileSync(path.join(installDir, 'hooks.json'), 'utf8');
    assert.ok(hooksContent.includes('hook-report.cmd'));
    assert.ok(fs.existsSync(path.join(installDir, 'src', 'marker.mjs')));
  });

  it('refuses to overwrite a dirty git working tree unless force is set', async () => {
    const gitDir = makeTempDir('discord-rpc-git-');
    fs.mkdirSync(path.join(gitDir, '.git'), { recursive: true });
    fs.writeFileSync(
      path.join(gitDir, 'plugin.json'),
      JSON.stringify({
        name: 'discord-rpc',
        version: '1.0.0',
        repository: 'https://github.com/joshua-cislini/agy-discord-rpc',
      }),
    );

    const res = await installLatestUpdate({
      pluginRoot: gitDir,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          tag_name: 'v1.0.2',
          name: 'v1.0.2',
          html_url: 'https://github.com/joshua-cislini/agy-discord-rpc/releases/tag/v1.0.2',
          tarball_url: 'https://api.github.com/repos/joshua-cislini/agy-discord-rpc/tarball/v1.0.2',
        }),
      }),
      execFileImpl: async (_cmd, args) => {
        if (args[0] === 'status') {
          return { stdout: ' M src/service.mjs\n', stderr: '' };
        }
        throw new Error(`Unexpected command: ${args.join(' ')}`);
      },
    });

    assert.equal(res.updated, false);
    assert.equal(res.skipped, true);
    assert.equal(res.reason, 'dirty_git_worktree');
  });
});
