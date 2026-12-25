import fs from 'node:fs';
import path from 'node:path';

export interface PortableState {
  isPortable: boolean;
  dataDir: string | null;
  source: 'portable-exe' | 'flag-file' | 'cli-flag' | 'standard';
}

export interface PortableDetectOptions {
  env?: NodeJS.ProcessEnv;
  argv?: string[];
  execPath?: string;
}

let currentPortableState: PortableState = {
  isPortable: false,
  dataDir: null,
  source: 'standard',
};

function isDirectoryWritable(dirPath: string): boolean {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    const probe = path.join(dirPath, `.write-probe-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

export function detectPortableMode(options: PortableDetectOptions = {}): PortableState {
  const env = options.env ?? process.env;
  const argv = options.argv ?? process.argv;
  const execPath = options.execPath ?? process.execPath;
  const execDir = path.dirname(execPath);

  const portableExeDir = env.PORTABLE_EXECUTABLE_DIR?.trim();
  if (portableExeDir) {
    return {
      isPortable: true,
      dataDir: path.join(portableExeDir, 'Transcript Trimmer Batch Data'),
      source: 'portable-exe',
    };
  }

  const flagPath = path.join(execDir, 'portable.flag');
  if (fs.existsSync(flagPath)) {
    return {
      isPortable: true,
      dataDir: path.join(execDir, 'data'),
      source: 'flag-file',
    };
  }

  const hasCliFlag = argv.includes('--portable');
  const hasEnvFlag =
    env.TRANSCRIPT_TRIMMER_BATCH_PORTABLE === '1' ||
    env.TRANSCRIPT_TRIMMER_BATCH_PORTABLE === 'true' ||
    env.TRANSCRIPT_TRIMMER_PORTABLE === '1';

  if (hasCliFlag || hasEnvFlag) {
    return {
      isPortable: true,
      dataDir: path.join(execDir, 'data'),
      source: 'cli-flag',
    };
  }

  return {
    isPortable: false,
    dataDir: null,
    source: 'standard',
  };
}

export function configurePortablePaths(
  appObj: Pick<Electron.App, 'setPath' | 'getPath'>
): PortableState {
  const detected = detectPortableMode();

  if (detected.isPortable && detected.dataDir) {
    if (isDirectoryWritable(detected.dataDir)) {
      const sessionDir = path.join(detected.dataDir, 'session');
      const logsDir = path.join(detected.dataDir, 'logs');
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.mkdirSync(logsDir, { recursive: true });

      appObj.setPath('userData', detected.dataDir);
      appObj.setPath('sessionData', sessionDir);
      appObj.setPath('logs', logsDir);

      currentPortableState = detected;
      return currentPortableState;
    }
    console.warn(
      `[Transcript Trimmer Batch] Portable data dir not writable (${detected.dataDir}); falling back to standard userData.`
    );
  }

  currentPortableState = {
    isPortable: false,
    dataDir: appObj.getPath('userData'),
    source: 'standard',
  };
  return currentPortableState;
}

export function getPortableState(): PortableState {
  return currentPortableState;
}
