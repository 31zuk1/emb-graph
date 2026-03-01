import fs from 'node:fs/promises';
import path from 'node:path';
import type { StoredSettings } from '../types';

const SETTINGS_FILE = 'settings.json';

function normalize(input: Partial<StoredSettings>): StoredSettings {
  return {
    apiKey: input.apiKey || '',
    modelName: input.modelName || 'text-embedding-3-small',
  };
}

function getSettingsPath(userDataPath: string): string {
  return path.join(userDataPath, SETTINGS_FILE);
}

export async function readStoredSettings(userDataPath: string): Promise<StoredSettings> {
  const settingsPath = getSettingsPath(userDataPath);

  try {
    const raw = await fs.readFile(settingsPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredSettings>;
    return normalize(parsed);
  } catch {
    return normalize({});
  }
}

export async function writeStoredSettings(
  userDataPath: string,
  patch: Partial<StoredSettings>,
): Promise<StoredSettings> {
  const settingsPath = getSettingsPath(userDataPath);
  const current = await readStoredSettings(userDataPath);
  const next = normalize({ ...current, ...patch });

  await fs.mkdir(path.dirname(settingsPath), { recursive: true });
  await fs.writeFile(settingsPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');

  return next;
}
