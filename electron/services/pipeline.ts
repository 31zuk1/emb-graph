import crypto from 'node:crypto';
import {
  getCachePath,
  makeCacheKey,
  readEmbeddingCache,
  writeEmbeddingCache,
  type CacheEntry,
} from './embedding-cache';
import { buildKnnGraph, buildNodesFromDocs } from './knn-graph';
import {
  EMBEDDING_TITLE_WEIGHT,
  clusterMarkdownDocsByTitle,
  loadMarkdownDocsByRelativePaths,
  scanMarkdownDocs,
} from './markdown';
import { LocalTfidfProvider } from './providers/local-tfidf-provider';
import { OpenAIProvider } from './providers/openai-provider';
import type { EmbeddingProvider } from './providers/embedding-provider';
import type {
  BuildGraphRequest,
  BuildGraphResult,
  BuildLocalGraphRequest,
  BuildLocalGraphResult,
  BuildProgressEvent,
  MarkdownDoc,
} from '../types';

const DEFAULT_MODEL = 'text-embedding-3-small';
const DEFAULT_THRESHOLD = 0.2;
const DEFAULT_MAX_FILES = 160;
const DEFAULT_KNN_K = 8;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizeThreshold(value: number | undefined): number {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return DEFAULT_THRESHOLD;
  }

  const normalized = value > 1 ? value / 100 : value;
  return clamp(normalized, 0, 0.99);
}

function normalizeMaxFiles(value: number | undefined): number {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return DEFAULT_MAX_FILES;
  }

  return clamp(Math.round(value), 2, 500);
}

function normalizeKnnK(value: number | undefined): number {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return DEFAULT_KNN_K;
  }

  return clamp(Math.round(value), 5, 10);
}

function createProvider(input: { apiKey?: string; modelName?: string }): {
  provider: EmbeddingProvider;
  warnings: string[];
} {
  const warnings: string[] = [];
  const apiKey = input.apiKey?.trim() || '';

  if (apiKey) {
    const modelName = input.modelName?.trim() || DEFAULT_MODEL;
    return {
      provider: new OpenAIProvider(apiKey, modelName),
      warnings,
    };
  }

  warnings.push('OpenAI API key is not set. Using local TF-IDF provider.');
  return {
    provider: new LocalTfidfProvider(),
    warnings,
  };
}

function buildCorpusHash(docs: MarkdownDoc[], providerName: string, modelName: string): string {
  const hash = crypto.createHash('sha1');
  hash.update(providerName);
  hash.update(modelName);

  docs.forEach((doc) => {
    hash.update(doc.clusterKey);
    hash.update(String(Math.round(doc.mtimeMs)));
    hash.update(String(doc.sourceCount));
    hash.update(doc.sourcePaths.join('|'));
  });

  return hash.digest('hex');
}

function buildDocFingerprint(doc: MarkdownDoc): string {
  const hash = crypto.createHash('sha1');
  hash.update(doc.clusterKey);
  hash.update(doc.title);
  hash.update(String(Math.round(doc.mtimeMs)));
  hash.update(String(doc.sourceCount));
  hash.update(doc.sourcePaths.join('|'));
  hash.update(doc.embeddingInput);
  return hash.digest('hex');
}

function emitProgress(
  emit: ((event: BuildProgressEvent) => void) | undefined,
  stage: BuildProgressEvent['stage'],
  message: string,
  current?: number,
  total?: number,
): void {
  if (!emit) {
    return;
  }

  emit({ stage, message, current, total });
}

interface EmbeddingRunResult {
  vectors: number[][];
  cacheHit: number;
  cacheMiss: number;
  cachePath: string;
}

async function embedDocsWithCache(input: {
  rootDir: string;
  docs: MarkdownDoc[];
  provider: EmbeddingProvider;
  emit?: (event: BuildProgressEvent) => void;
  emitPrefix?: string;
}): Promise<EmbeddingRunResult> {
  const { rootDir, docs, provider, emit, emitPrefix = '' } = input;

  const cache = await readEmbeddingCache(rootDir);
  const cachePath = getCachePath(rootDir);

  const corpusHash = provider.requiresCorpusFingerprint
    ? buildCorpusHash(docs, provider.providerName, provider.modelName)
    : '';

  const vectors: number[][] = new Array(docs.length);
  const missingDocs: MarkdownDoc[] = [];
  const missingIndices: number[] = [];
  const missingCacheFingerprints: string[] = [];

  let cacheHit = 0;
  let cacheMiss = 0;

  docs.forEach((doc, index) => {
    const docFingerprint = buildDocFingerprint(doc);
    const cacheFingerprint = provider.requiresCorpusFingerprint
      ? `${corpusHash}:${docFingerprint}`
      : docFingerprint;

    const key = makeCacheKey({
      relpath: doc.relativePath,
      mtimeMs: doc.mtimeMs,
      provider: provider.providerName,
      model: provider.modelName,
      corpusHash: cacheFingerprint,
    });

    const cached = cache.get(key);
    if (cached) {
      vectors[index] = cached.vector;
      cacheHit += 1;
      return;
    }

    missingDocs.push(doc);
    missingIndices.push(index);
    missingCacheFingerprints.push(cacheFingerprint);
    cacheMiss += 1;
  });

  emitProgress(
    emit,
    'embedding',
    `${emitPrefix}Preparing embeddings (${cacheHit}/${docs.length} cache hit).`.trim(),
    cacheHit,
    docs.length,
  );

  if (missingDocs.length > 0) {
    const embeddedVectors = await provider.embedDocuments(
      missingDocs.map((doc) => ({ id: doc.id, text: doc.embeddingInput })),
      (current, total) => {
        emitProgress(
          emit,
          'embedding',
          `${emitPrefix}Embedding documents (${cacheHit + current}/${docs.length})...`.trim(),
          cacheHit + current,
          docs.length,
        );

        if (current === total) {
          emitProgress(
            emit,
            'embedding',
            `${emitPrefix}Embeddings done (${docs.length}/${docs.length}).`.trim(),
            docs.length,
            docs.length,
          );
        }
      },
    );

    embeddedVectors.forEach((vector, missingIndex) => {
      const doc = missingDocs[missingIndex];
      const originalIndex = missingIndices[missingIndex];
      const cacheFingerprint = missingCacheFingerprints[missingIndex];

      vectors[originalIndex] = vector;

      const key = makeCacheKey({
        relpath: doc.relativePath,
        mtimeMs: doc.mtimeMs,
        provider: provider.providerName,
        model: provider.modelName,
        corpusHash: cacheFingerprint,
      });

      const cacheEntry: CacheEntry = {
        key,
        relpath: doc.relativePath,
        mtimeMs: doc.mtimeMs,
        provider: provider.providerName,
        model: provider.modelName,
        corpusHash: cacheFingerprint,
        vector,
        updatedAt: Date.now(),
      };

      cache.set(key, cacheEntry);
    });

    await writeEmbeddingCache(rootDir, cache);
  }

  const hasMissingVector = vectors.some((vector) => !Array.isArray(vector));
  if (hasMissingVector) {
    throw new Error('Embedding failed: missing vectors after embedding stage.');
  }

  return {
    vectors,
    cacheHit,
    cacheMiss,
    cachePath,
  };
}

export async function runGraphBuild(
  request: BuildGraphRequest,
  emit: (event: BuildProgressEvent) => void,
): Promise<BuildGraphResult> {
  const rootDir = request.rootDir;
  if (!rootDir) {
    throw new Error('Please choose a markdown folder first.');
  }

  const threshold = normalizeThreshold(request.threshold);
  const maxFiles = normalizeMaxFiles(request.maxFiles);
  const knnK = normalizeKnnK(request.knnK);

  emitProgress(emit, 'scanning files', 'Scanning markdown files...');
  const scannedDocs = await scanMarkdownDocs(rootDir, maxFiles);

  if (scannedDocs.length === 0) {
    throw new Error('No markdown files were found in the selected folder.');
  }

  const docs = clusterMarkdownDocsByTitle(scannedDocs);
  if (docs.length === 0) {
    throw new Error('No markdown documents remained after title clustering.');
  }

  emitProgress(
    emit,
    'scanning files',
    `Found ${scannedDocs.length} markdown files, clustered to ${docs.length} title groups.`,
    docs.length,
    docs.length,
  );

  const { provider, warnings } = createProvider({
    apiKey: request.apiKey,
    modelName: request.modelName,
  });

  if (scannedDocs.length !== docs.length) {
    warnings.push(`Title pre-clustering merged ${scannedDocs.length - docs.length} files into existing title groups.`);
  }

  const { vectors, cachePath, cacheHit, cacheMiss } = await embedDocsWithCache({
    rootDir,
    docs,
    provider,
    emit,
  });

  emitProgress(emit, 'building knn graph', 'Building k-NN similarity graph...');

  const nodes = buildNodesFromDocs(docs);
  const { edges, maxEdges } = buildKnnGraph(nodes, vectors, threshold, knnK);

  emitProgress(emit, 'rendering', 'Sending graph data to renderer...');

  return {
    nodes,
    edges,
    stats: {
      scannedFiles: scannedDocs.length,
      groupedFiles: docs.length,
      totalFiles: nodes.length,
      edgeCount: edges.length,
      threshold,
      knnK,
      maxEdges,
      titleWeight: EMBEDDING_TITLE_WEIGHT,
      embeddingMode: provider.providerName,
      modelName: provider.modelName,
      selectionRule: 'newest modified first (mtime desc) + pre-cluster by normalized title',
      cachePath,
      cacheHit,
      cacheMiss,
      warnings,
    },
  };
}

export async function runLocalGraphBuild(request: BuildLocalGraphRequest): Promise<BuildLocalGraphResult> {
  const rootDir = request.rootDir;
  if (!rootDir) {
    throw new Error('Please choose a markdown folder first.');
  }

  const sourcePaths = request.sourcePaths?.filter(Boolean) ?? [];
  if (sourcePaths.length === 0) {
    throw new Error('No source markdown files were provided for local graph.');
  }

  const threshold = normalizeThreshold(request.threshold);
  const knnK = normalizeKnnK(request.knnK);

  const { provider, warnings } = createProvider({
    apiKey: request.apiKey,
    modelName: request.modelName,
  });

  const docs = await loadMarkdownDocsByRelativePaths(rootDir, sourcePaths);
  if (docs.length === 0) {
    throw new Error('Selected cluster markdown files were not found.');
  }

  const { vectors, cachePath, cacheHit, cacheMiss } = await embedDocsWithCache({
    rootDir,
    docs,
    provider,
    emitPrefix: '[local] ',
  });

  const nodes = buildNodesFromDocs(docs);
  const { edges, maxEdges } = buildKnnGraph(nodes, vectors, threshold, knnK);

  return {
    parentTitle: request.parentTitle?.trim() || docs[0].title,
    sourceCount: docs.length,
    nodes,
    edges,
    stats: {
      totalFiles: nodes.length,
      edgeCount: edges.length,
      threshold,
      knnK,
      maxEdges,
      embeddingMode: provider.providerName,
      modelName: provider.modelName,
      cachePath,
      cacheHit,
      cacheMiss,
      warnings,
    },
  };
}
