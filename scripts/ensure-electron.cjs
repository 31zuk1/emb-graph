#!/usr/bin/env node

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execSync, spawn } = require('node:child_process');

const electronRoot = path.join(__dirname, '..', 'node_modules', 'electron');
const installScript = path.join(electronRoot, 'install.js');
const pathFile = path.join(electronRoot, 'path.txt');

function getElectronVersion() {
  const pkg = require(path.join(electronRoot, 'package.json'));
  return pkg.version;
}

function getTargetPlatform() {
  return process.env.npm_config_platform || process.platform;
}

function getTargetArch(platform) {
  let arch = process.env.npm_config_arch || process.arch;

  // Match electron/install.js behavior for Rosetta.
  if (platform === 'darwin' && process.platform === 'darwin' && arch === 'x64' && process.env.npm_config_arch === undefined) {
    try {
      const output = execSync('sysctl -in sysctl.proc_translated');
      if (String(output).trim() === '1') {
        arch = 'arm64';
      }
    } catch {
      // Ignore failures.
    }
  }

  return arch;
}

function getPlatformExecutablePath(platform) {
  switch (platform) {
    case 'darwin':
    case 'mas':
      return 'Electron.app/Contents/MacOS/Electron';
    case 'linux':
    case 'freebsd':
    case 'openbsd':
      return 'electron';
    case 'win32':
      return 'electron.exe';
    default:
      throw new Error(`Unsupported platform: ${platform}`);
  }
}

function getExecutablePath() {
  if (!fs.existsSync(pathFile)) {
    return null;
  }

  const relativeExecutable = fs.readFileSync(pathFile, 'utf8').trim();
  if (!relativeExecutable) {
    return null;
  }

  if (process.env.ELECTRON_OVERRIDE_DIST_PATH) {
    return path.join(process.env.ELECTRON_OVERRIDE_DIST_PATH, relativeExecutable);
  }

  return path.join(electronRoot, 'dist', relativeExecutable);
}

function isElectronInstalled() {
  const executable = getExecutablePath();
  return Boolean(executable && fs.existsSync(executable));
}

function formatMiB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function findLatestDownloadZip() {
  const tmpRoot = os.tmpdir();
  let newest = null;

  let entries = [];
  try {
    entries = fs.readdirSync(tmpRoot, { withFileTypes: true });
  } catch {
    return null;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('electron-download-')) {
      continue;
    }

    const dirPath = path.join(tmpRoot, entry.name);
    let children = [];
    try {
      children = fs.readdirSync(dirPath);
    } catch {
      continue;
    }

    for (const childName of children) {
      if (!childName.endsWith('.zip') || !childName.startsWith('electron-')) {
        continue;
      }

      const zipPath = path.join(dirPath, childName);
      let stat = null;
      try {
        stat = fs.statSync(zipPath);
      } catch {
        continue;
      }

      if (!newest || stat.mtimeMs > newest.mtimeMs) {
        newest = {
          zipPath,
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          folder: entry.name,
        };
      }
    }
  }

  return newest;
}

function startProgressTimer() {
  let lastSize = -1;
  let stalledCount = 0;

  const timer = setInterval(() => {
    const latest = findLatestDownloadZip();
    if (!latest) {
      return;
    }

    if (latest.size !== lastSize) {
      lastSize = latest.size;
      stalledCount = 0;
      console.log(`[ensure-electron] Downloading... ${formatMiB(latest.size)} (${latest.folder})`);
      return;
    }

    stalledCount += 1;
    if (stalledCount >= 3) {
      console.log(`[ensure-electron] Waiting for network... current ${formatMiB(latest.size)}`);
      stalledCount = 0;
    }
  }, 10000);

  return () => {
    clearInterval(timer);
  };
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      stdio: 'inherit',
      ...options,
    });

    child.on('error', () => {
      resolve(1);
    });

    child.on('exit', (code, signal) => {
      if (typeof code === 'number') {
        resolve(code);
        return;
      }

      if (signal) {
        resolve(1);
        return;
      }

      resolve(1);
    });
  });
}

async function runInstallScript(env) {
  return runCommand(process.execPath, [installScript], { env });
}

async function manualDownloadAndExtract() {
  const version = getElectronVersion();
  const platform = getTargetPlatform();
  const arch = getTargetArch(platform);
  const executablePath = getPlatformExecutablePath(platform);
  const artifactName = `electron-v${version}-${platform}-${arch}.zip`;

  const urls = [
    `https://github.com/electron/electron/releases/download/v${version}/${artifactName}`,
    `https://npmmirror.com/mirrors/electron/v${version}/${artifactName}`,
  ];

  const zipPath = path.join(os.tmpdir(), `electron-manual-${version}-${platform}-${arch}.zip`);
  let downloaded = false;

  for (const url of urls) {
    console.log(`[ensure-electron] Trying manual download: ${url}`);

    const curlExit = await runCommand('curl', [
      '-L',
      '--fail',
      '--retry', '20',
      '--retry-all-errors',
      '--retry-delay', '5',
      '--connect-timeout', '20',
      '--max-time', '0',
      '-C', '-',
      '-o', zipPath,
      url,
    ]);

    if (curlExit === 0) {
      downloaded = true;
      break;
    }

    console.log('[ensure-electron] Manual download failed, trying next mirror...');
  }

  if (!downloaded) {
    throw new Error('Manual download failed on all mirrors.');
  }

  const distPath = path.join(electronRoot, 'dist');
  fs.rmSync(distPath, { recursive: true, force: true });
  fs.mkdirSync(distPath, { recursive: true });

  console.log('[ensure-electron] Extracting downloaded archive...');
  const unzipExit = await runCommand('unzip', ['-q', '-o', zipPath, '-d', distPath]);
  if (unzipExit !== 0) {
    throw new Error('Failed to extract electron archive.');
  }

  fs.writeFileSync(pathFile, executablePath, 'utf8');

  const executableAbsolute = path.join(distPath, executablePath);
  if (!fs.existsSync(executableAbsolute)) {
    throw new Error(`Electron executable not found after extraction: ${executableAbsolute}`);
  }
}

async function main() {
  if (isElectronInstalled()) {
    console.log('[ensure-electron] Electron binary already present.');
    process.exit(0);
  }

  if (!fs.existsSync(installScript)) {
    console.error('[ensure-electron] install.js not found. Run `npm install` again.');
    process.exit(1);
  }

  console.log('[ensure-electron] Electron binary is missing. Starting download...');
  console.log('[ensure-electron] This can take a few minutes on slow networks.');

  if (process.env.ELECTRON_FORCE_CURL === '1') {
    console.log('[ensure-electron] ELECTRON_FORCE_CURL=1 detected. Skipping install.js and using fallback downloader.');
    try {
      await manualDownloadAndExtract();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[ensure-electron] Fallback failed: ${message}`);
      process.exit(1);
    }

    if (!isElectronInstalled()) {
      console.error('[ensure-electron] Download finished but electron binary is still missing.');
      process.exit(1);
    }

    console.log('[ensure-electron] Electron binary is ready.');
    process.exit(0);
  }

  const env = { ...process.env };
  if (!env.DEBUG && env.ELECTRON_DOWNLOAD_DEBUG === '1') {
    env.DEBUG = '@electron/get*';
  }

  const stopProgress = startProgressTimer();
  const installExit = await runInstallScript(env);
  stopProgress();

  if (installExit === 0 && isElectronInstalled()) {
    console.log('[ensure-electron] Electron binary is ready.');
    process.exit(0);
  }

  console.log(`[ensure-electron] install.js exited with ${installExit}. Trying resilient fallback...`);

  try {
    await manualDownloadAndExtract();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[ensure-electron] Fallback failed: ${message}`);
    process.exit(1);
  }

  if (!isElectronInstalled()) {
    console.error('[ensure-electron] Download finished but electron binary is still missing.');
    process.exit(1);
  }

  console.log('[ensure-electron] Electron binary is ready.');
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[ensure-electron] Unexpected error: ${message}`);
  process.exit(1);
});
