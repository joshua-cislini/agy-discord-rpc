#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkForUpdate, installLatestUpdate } from '../src/updater.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const flags = new Set(argv);
  return {
    checkOnly: flags.has('--check'),
    force: flags.has('--force'),
    json: flags.has('--json'),
    help: flags.has('--help') || flags.has('-h'),
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(
      [
        'Usage: node scripts/update.mjs [--check] [--force] [--json]',
        '',
        'Options:',
        '  --check   Check GitHub Releases for a newer version without installing',
        '  --force   Install even if already up to date (or git working tree is dirty)',
        '  --json    Print machine-readable JSON output',
        '',
      ].join('\n'),
    );
    return;
  }

  const result = opts.checkOnly
    ? await checkForUpdate({ pluginRoot: PLUGIN_ROOT })
    : await installLatestUpdate({ pluginRoot: PLUGIN_ROOT, force: opts.force });

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  if (opts.checkOnly) {
    if (result.updateAvailable) {
      process.stdout.write(
        `Update available: ${result.currentVersion} -> ${result.latestVersion} (${result.latestTag})\nRelease: ${result.releaseUrl}\nRun "npm run update" (or ask Antigravity to update) to install.\n`,
      );
    } else {
      process.stdout.write(
        `Already up to date (v${result.currentVersion}).\nRelease: ${result.releaseUrl}\n`,
      );
    }
    return;
  }

  if (result.updated) {
    process.stdout.write(
      `Updated discord-rpc: ${result.previousVersion} -> ${result.installedVersion} (${result.installType}).\n`,
    );
    if (result.preservedWindowsHook) {
      process.stdout.write('Preserved Windows hooks.json fallback (.\\scripts\\hook-report.cmd).\n');
    }
    process.stdout.write('Restart Antigravity to load the updated MCP server and hooks.\n');
  } else if (result.reason === 'dirty_git_worktree') {
    process.stderr.write(`${result.error}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`Already on the latest version (v${result.currentVersion}).\n`);
  }
}

main().catch((err) => {
  process.stderr.write(`Update error: ${err?.message || String(err)}\n`);
  process.exit(1);
});
