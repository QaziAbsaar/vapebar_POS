#!/usr/bin/env node
/**
 * Points better-sqlite3-multiple-ciphers's compiled binary at the ABI of whoever is about to load it.
 *
 * Node and Electron use different native module ABIs (Node 22 is 127, Electron 33 is
 * 130), so one compiled binary cannot serve both:
 *
 *   node scripts/native-abi.mjs electron   # before dev / build / preview
 *   node scripts/native-abi.mjs node       # before tests
 *
 * Why this is a script and not just two npm commands: npm rebuild replaces the .node
 * binary but leaves @electron/rebuild's `build/Release/.forge-meta` marker untouched.
 * That marker records the Electron ABI, so the next `electron-builder install-app-deps`
 * reads it, concludes the module is already correct, and silently skips the rebuild —
 * leaving an Electron app that crashes on startup with a NODE_MODULE_VERSION mismatch.
 * Clearing the marker forces the rebuild to actually happen.
 *
 * Runs on Windows, macOS and Linux: it is a `postinstall` hook, so every CI job runs
 * it before anything else, and a failure here fails the whole job.
 */

import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)

/*
 * Not `new URL(import.meta.url).pathname`: on Windows that keeps the leading
 * slash and percent-encodes the drive letter, so the path handed to
 * `execFileSync` as its cwd does not exist and every command fails.
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)))

const target = process.argv[2]
if (target !== 'node' && target !== 'electron') {
  console.error('Usage: node scripts/native-abi.mjs <node|electron>')
  process.exit(1)
}

const packageDir = dirname(require.resolve('better-sqlite3-multiple-ciphers/package.json'))

/** @electron/rebuild writes this marker next to the binary it produced. */
function clearRebuildMarkers(directory) {
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true, recursive: true })
  } catch {
    return
  }

  for (const entry of entries) {
    if (entry.isFile() && entry.name === '.forge-meta') {
      // `path` was renamed `parentPath` in Node 21; both are read so the script
      // works on whichever Node is running it.
      rmSync(join(entry.parentPath ?? entry.path ?? directory, entry.name), { force: true })
    }
  }
}

/*
 * Windows needs the shell. npm and npx are batch files there, and since the fix
 * for CVE-2024-27980 Node refuses to spawn a .cmd or .bat through execFileSync
 * without one — it throws EINVAL. So naming `npm.cmd` explicitly does not help;
 * the command has to be handed to cmd.exe, which is what `shell` does.
 *
 * Only on Windows, and only for these two commands. Both argument lists are
 * fixed strings rather than anything a user supplies, so the extra round of
 * quoting `shell` brings carries no injection risk.
 */
function run(command, args) {
  execFileSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  })
}

if (target === 'node') {
  // prebuild-install fetches the Node-ABI binary and overwrites whatever was there.
  run('npm', ['rebuild', 'better-sqlite3-multiple-ciphers'])
  console.log('[native-abi] better-sqlite3-multiple-ciphers rebuilt for Node')
} else {
  clearRebuildMarkers(packageDir)
  run('npx', ['electron-builder', 'install-app-deps'])
  console.log('[native-abi] better-sqlite3-multiple-ciphers rebuilt for Electron')
}
