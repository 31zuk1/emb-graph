import fs from 'node:fs/promises';
import path from 'node:path';

export interface CacheEntry {
  key: string;
  relpath: string;
  mtimeMs: number;
  provider: string;
  model: string;
  corpusHash?: string;
  vector: number[];
  updatedAt: number;
}

interface CacheFileShape {
  version: 1;
  entries: CacheEntry[];
}

const CACHE_FILE_NAME = '.embedding_cache.json';
const CACHE_VERSION = 1;
const MAX_CACHE_ENTRIES = 5000;

function normalizeArray(value: unknown): CacheEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter((entry) => {
    if (typeof entry !== 'object' || entry === null) {
      return false;
    }

    const candidate = entry as Partial<CacheEntry>;
    return (
      typeof candidate.key === 'string' &&
      typeof candidate.relpath === 'string' &&
      typeof candidate.mtimeMs === 'number' &&
      typeof candidate.provider === 'string' &&
      typeof candidate.model === 'string' &&
      Array.isArray(candidate.vector)
    );
  }) as CacheEntry[];
}

export function getCachePath(rootDir: string): string {
  return path.join(rootDir, CACHE_FILE_NAME);
}

export function makeCacheKey(input: {
  relpath: string;
  mtimeMs: number;
  provider: string;
  model: string;
  corpusHash?: string;
}): string {
  const { relpath, mtimeMs, provider, model, corpusHash = '' } = input;
  return [relpath, mtimeMs.toFixed(0), provider, model, corpusHash].join('::');
}

export async function readEmbeddingCache(rootDir: string): Promise<Map<string, CacheEntry>> {
  const cachePath = getCachePath(rootDir);

  try {
    const raw = await fs.readFile(cachePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<CacheFileShape>;

    if (parsed.version !== CACHE_VERSION) {
      return new Map();
    }

    const entries = normalizeArray(parsed.entries);
    const map = new Map<string, CacheEntry>();
    entries.forEach((entry) => {
      map.set(entry.key, entry);
    });

    return map;
  } catch {
    return new Map();
  }
}

export async function writeEmbeddingCache(rootDir: string, entries: Map<string, CacheEntry>): Promise<void> {
  const cachePath = getCachePath(rootDir);

  const sorted = Array.from(entries.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  const trimmed = sorted.slice(0, MAX_CACHE_ENTRIES);

  const payload: CacheFileShape = {
    version: CACHE_VERSION,
    entries: trimmed,
  };

  await fs.writeFile(cachePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}
