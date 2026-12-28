import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const version = pkg.version;
const releaseDir = path.join(rootDir, 'release');
const portableOnly = process.argv.includes('--portable-only');
// Stage electron-builder output outside cloud-synced folders (e.g. Dropbox/OneDrive)
// to prevent EPERM/EBUSY file-locking errors on win-unpacked.tmp during extraction.
const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), `ttrim-batch-release-${version}-`));

function run(cmd, args) {
  console.log(`\n> ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, {
    cwd: rootDir,
    stdio: 'inherit',
  });
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(4 * 1024 * 1024);
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function formatMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const iconPath = path.join(rootDir, 'resources', 'icon.ico');
if (!fs.existsSync(iconPath)) {
  run('powershell', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    path.join(rootDir, 'scripts', 'generate-icon.ps1'),
    '-OutPath',
    iconPath,
  ]);
}

run(process.execPath, [path.join(rootDir, 'scripts', 'prepare-ffmpeg.mjs')]);
run(process.execPath, [path.join(rootDir, 'scripts', 'build-electron.mjs')]);
run(process.execPath, [path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js'), 'build']);

try {
  const ebCli = path.join(rootDir, 'node_modules', 'electron-builder', 'cli.js');
  const ebArgs = portableOnly
    ? [ebCli, '--win', 'portable', 'dir', '--x64', `-c.directories.output=${stagingDir}`]
    : [ebCli, '--win', 'nsis', 'portable', '--x64', `-c.directories.output=${stagingDir}`];
  run(process.execPath, ebArgs);

  const unpackedDir = path.join(stagingDir, 'win-unpacked');
  if (!fs.existsSync(unpackedDir)) {
    throw new Error(`Expected electron-builder output at ${unpackedDir}`);
  }

  const portableFolderName = `Transcript-Trimmer-Batch-${version}-win-x64-portable`;
  const portableFolderDir = path.join(stagingDir, portableFolderName);
  fs.cpSync(unpackedDir, portableFolderDir, { recursive: true });

  fs.writeFileSync(
    path.join(portableFolderDir, 'portable.flag'),
    'This marker file enables Portable Mode: all settings, logs, and audio cache are stored in ./data/ next to the executable.\n',
    'utf8'
  );
  fs.mkdirSync(path.join(portableFolderDir, 'data'), { recursive: true });

  const portableReadme = `Transcript Trimmer Batch v${version} — Fully Portable Edition (Windows x64)
==========================================================================

This folder is a self-contained, zero-installation version of Transcript Trimmer Batch.

What is included:
- Transcript Trimmer Batch.exe (Batch Queue GUI + headless --batch CLI)
- Bundled Silero VAD v5 ONNX neural voice detection model (resources/models/silero_vad.onnx)
- Bundled static FFmpeg & FFprobe binaries (resources/bin/)
- Self-contained portable storage (portable.flag -> stores settings, logs, and cache in ./data/)

How to use:
1. Double-click "Transcript Trimmer Batch.exe" to launch the Batch Queue UI — or drag and drop
   multiple audio/video files, folders, or .ttrim projects onto it.
2. For headless scripting, run:
   "Transcript Trimmer Batch.exe" --batch --input "C:\\Recordings" --output "C:\\Trimmed" --vad-preset natural
`;
  fs.writeFileSync(path.join(portableFolderDir, 'PORTABLE_README.txt'), portableReadme, 'utf8');

  const zipPath = path.join(stagingDir, `${portableFolderName}.zip`);
  run('powershell', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    `Compress-Archive -Path '${portableFolderDir}' -DestinationPath '${zipPath}' -Force`,
  ]);

  const artifacts = fs
    .readdirSync(stagingDir)
    .filter((f) => f.endsWith('.exe') || f.endsWith('.zip'))
    .sort();

  const checksums = artifacts.map((name) => {
    const full = path.join(stagingDir, name);
    return `${sha256File(full)}  ${name}`;
  });
  fs.writeFileSync(path.join(stagingDir, 'SHA256SUMS.txt'), checksums.join('\n') + '\n', 'utf8');

  fs.mkdirSync(releaseDir, { recursive: true });
  for (const existing of fs.readdirSync(releaseDir)) {
    try {
      fs.rmSync(path.join(releaseDir, existing), {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 250,
      });
    } catch {
      // Ignore transient cloud-sync locks on old directories; new artifacts below will still be copied cleanly.
    }
  }

  for (const name of [...artifacts, 'SHA256SUMS.txt']) {
    fs.copyFileSync(path.join(stagingDir, name), path.join(releaseDir, name));
  }

  console.log('\nRelease artifacts ready in release/:');
  for (const name of artifacts) {
    const stat = fs.statSync(path.join(releaseDir, name));
    console.log(`  - ${name} (${formatMb(stat.size)})`);
  }
} finally {
  fs.rmSync(stagingDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
}
