import fs from 'node:fs/promises';
import path from 'node:path';
import type { MarkdownDoc } from '../types';

const IGNORED_DIRECTORIES = new Set([
  '.git',
  '.obsidian',
  '.trash',
  'node_modules',
  'dist',
  'build',
  '.next',
]);

const FRONTMATTER_PATTERN = /^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n?/;
const EMBEDDING_TOTAL_LIMIT = 2000;
const EMBEDDING_BODY_LIMIT = 1600;
const CLUSTER_BODY_PER_DOC_LIMIT = 700;
const CLUSTER_BODY_COMBINED_LIMIT = 2200;
const CLUSTER_MAX_SOURCE_DOCS = 5;

export const EMBEDDING_TITLE_WEIGHT = 4;

interface CandidateFile {
  absolutePath: string;
  relativePath: string;
  fileName: string;
  mtimeMs: number;
}

function normalizeForDisplay(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function stripFrontmatter(raw: string): string {
  const withoutBom = raw.replace(/^\uFEFF/, '');
  return withoutBom.replace(FRONTMATTER_PATTERN, '');
}

function extractTitle(bodyText: string, fallback: string): string {
  const h1Match = bodyText.match(/^\s*#\s+(.+)$/m);
  if (!h1Match) {
    return fallback;
  }

  const cleanedTitle = h1Match[1].replace(/\s+#+\s*$/, '');
  const title = normalizeForDisplay(cleanedTitle);
  return title || fallback;
}

function stripLeadingH1(bodyText: string): string {
  return bodyText.replace(/^\s*#\s+.+\r?\n?/, '').trim();
}

function makeSnippet(bodyText: string, length = 200): string {
  const compact = normalizeForDisplay(bodyText);
  if (!compact) {
    return '';
  }

  if (compact.length <= length) {
    return compact;
  }

  return `${compact.slice(0, length - 1)}…`;
}

function buildWeightedEmbeddingInput(title: string, bodyText: string): string {
  const safeTitle = normalizeForDisplay(title);
  const titleBlock = new Array(EMBEDDING_TITLE_WEIGHT).fill(safeTitle).join('\n');
  const compactBody = normalizeForDisplay(bodyText).slice(0, EMBEDDING_BODY_LIMIT);
  const merged = `${titleBlock}\n${compactBody}`.trim();
  return merged.slice(0, EMBEDDING_TOTAL_LIMIT);
}

function stripSessionAndDateMarkers(title: string): string {
  let cleaned = title.normalize('NFKC').trim();

  cleaned = cleaned.replace(
    /[\s　]*[-‐‑‒–—―ー－_:：|／/]\s*(?:第?\s*\d+\s*(?:回|版|号|報|件|本|稿)|(?:v|ver|version|vol)\.?\s*\d+)/gi,
    ' ',
  );
  cleaned = cleaned.replace(/第?\s*\d+\s*(?:回|版|号|報|件|本|稿)/gi, ' ');
  cleaned = cleaned.replace(/\b(?:v|ver|version|vol)\.?\s*\d+\b/gi, ' ');
  cleaned = cleaned.replace(/[\(\[（【]\s*(?:第?\s*)?\d+\s*(?:回|版|号|報|件|本|稿)?\s*[\)\]）】]/g, ' ');
  cleaned = cleaned.replace(/\b\d{4}[./-]\d{1,2}[./-]\d{1,2}\b/g, ' ');
  cleaned = cleaned.replace(/\b\d{4}年\d{1,2}月\d{1,2}日\b/g, ' ');
  cleaned = cleaned.replace(/[\s　]*[-‐‑‒–—―ー－_:：|／/]+[\s　]*$/g, ' ');
  cleaned = cleaned.replace(/[\s　]+/g, ' ').trim();

  return cleaned;
}

function normalizeTitleForCluster(title: string): string {
  let normalized = stripSessionAndDateMarkers(title).toLowerCase().trim();

  normalized = normalized.replace(/[\s　]*[\(\[（【].*?[\)\]）】]\s*$/g, '');
  normalized = normalized.replace(/[\s　]*(?:-|‐|‑|‒|–|—|―|ー|－|:|：|#|no\.?)\s*\d+\s*$/gi, '');
  normalized = normalized.replace(/[\s　]+/g, ' ').trim();

  return normalized || title.normalize('NFKC').toLowerCase().trim();
}

function chooseCanonicalTitle(docs: MarkdownDoc[]): string {
  const counts = new Map<string, number>();

  docs.forEach((doc) => {
    const key = normalizeForDisplay(stripSessionAndDateMarkers(doc.title));
    counts.set(key, (counts.get(key) || 0) + 1);
  });

  let selected = '';
  let bestCount = -1;

  counts.forEach((count, title) => {
    const normalizedTitle = title.replace(/[\s　]*[-‐‑‒–—―ー－_:：|／/]+$/g, '').trim();
    const candidate = normalizedTitle || title;

    if (count > bestCount) {
      selected = candidate;
      bestCount = count;
      return;
    }

    if (count === bestCount && selected && candidate.length < selected.length) {
      selected = candidate;
    }
  });

  return selected || docs[0]?.title || '';
}

function mergeBodiesForCluster(docs: MarkdownDoc[]): string {
  const uniqueBodies = new Set<string>();
  const parts: string[] = [];
  let used = 0;

  for (const doc of docs.slice(0, CLUSTER_MAX_SOURCE_DOCS)) {
    const compact = normalizeForDisplay(stripLeadingH1(doc.bodyText)).slice(0, CLUSTER_BODY_PER_DOC_LIMIT);
    if (!compact || uniqueBodies.has(compact)) {
      continue;
    }

    const needed = compact.length + (parts.length > 0 ? 1 : 0);
    if (used + needed > CLUSTER_BODY_COMBINED_LIMIT) {
      break;
    }

    uniqueBodies.add(compact);
    parts.push(compact);
    used += needed;
  }

  return parts.join('\n');
}

function isMarkdownFile(fileName: string): boolean {
  return fileName.toLowerCase().endsWith('.md');
}

function normalizeRelativePath(value: string): string {
  return value.replace(/\\/g, '/');
}

function isInsideRoot(rootDir: string, candidatePath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  return resolvedCandidate === resolvedRoot || resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`);
}

async function collectMarkdownCandidates(
  rootDir: string,
  currentDir: string,
  out: CandidateFile[],
): Promise<void> {
  const entries = await fs.readdir(currentDir, { withFileTypes: true });

  for (const entry of entries) {
    const absolutePath = path.join(currentDir, entry.name);

    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || IGNORED_DIRECTORIES.has(entry.name)) {
        continue;
      }
      await collectMarkdownCandidates(rootDir, absolutePath, out);
      continue;
    }

    if (!entry.isFile() || !isMarkdownFile(entry.name)) {
      continue;
    }

    const stat = await fs.stat(absolutePath);
    out.push({
      absolutePath,
      relativePath: normalizeRelativePath(path.relative(rootDir, absolutePath)),
      fileName: path.basename(entry.name, path.extname(entry.name)),
      mtimeMs: stat.mtimeMs,
    });
  }
}

async function buildDocFromCandidate(candidate: CandidateFile, index: number): Promise<MarkdownDoc> {
  const raw = await fs.readFile(candidate.absolutePath, 'utf8');
  const bodyText = stripFrontmatter(raw).trim();
  const title = extractTitle(bodyText, candidate.fileName);

  return {
    id: `doc_${index + 1}`,
    absolutePath: candidate.absolutePath,
    relativePath: candidate.relativePath,
    fileName: candidate.fileName,
    title,
    bodyText,
    snippet: makeSnippet(bodyText),
    embeddingInput: buildWeightedEmbeddingInput(title, bodyText),
    mtimeMs: candidate.mtimeMs,
    clusterKey: normalizeTitleForCluster(title),
    sourceCount: 1,
    sourcePaths: [candidate.relativePath],
    sourceTitles: [title],
  };
}

export async function scanMarkdownDocs(rootDir: string, maxFiles: number): Promise<MarkdownDoc[]> {
  const candidates: CandidateFile[] = [];
  await collectMarkdownCandidates(rootDir, rootDir, candidates);

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const selected = candidates.slice(0, maxFiles);

  const docs: MarkdownDoc[] = [];

  for (let index = 0; index < selected.length; index += 1) {
    const doc = await buildDocFromCandidate(selected[index], index);
    docs.push(doc);
  }

  return docs;
}

export async function loadMarkdownDocsByRelativePaths(
  rootDir: string,
  relativePaths: string[],
): Promise<MarkdownDoc[]> {
  const docs: MarkdownDoc[] = [];
  const uniquePaths = Array.from(new Set(relativePaths.map((value) => normalizeRelativePath(value)).filter(Boolean)));

  for (let index = 0; index < uniquePaths.length; index += 1) {
    const relativePath = uniquePaths[index];
    const absolutePath = path.resolve(rootDir, relativePath);
    if (!isInsideRoot(rootDir, absolutePath)) {
      continue;
    }

    if (!isMarkdownFile(absolutePath)) {
      continue;
    }

    try {
      const stat = await fs.stat(absolutePath);
      if (!stat.isFile()) {
        continue;
      }

      const candidate: CandidateFile = {
        absolutePath,
        relativePath,
        fileName: path.basename(absolutePath, path.extname(absolutePath)),
        mtimeMs: stat.mtimeMs,
      };
      const doc = await buildDocFromCandidate(candidate, docs.length);
      docs.push(doc);
    } catch {
      // Ignore missing or unreadable files in local cluster graph view.
    }
  }

  docs.sort((left, right) => right.mtimeMs - left.mtimeMs);
  docs.forEach((doc, idx) => {
    doc.id = `doc_${idx + 1}`;
  });

  return docs;
}

export function clusterMarkdownDocsByTitle(docs: MarkdownDoc[]): MarkdownDoc[] {
  const grouped = new Map<string, MarkdownDoc[]>();

  docs.forEach((doc) => {
    const key = doc.clusterKey || normalizeTitleForCluster(doc.title);
    if (!grouped.has(key)) {
      grouped.set(key, []);
    }
    grouped.get(key)?.push(doc);
  });

  const clusteredDocs: MarkdownDoc[] = [];
  let index = 1;

  grouped.forEach((groupDocs, clusterKey) => {
    const sorted = [...groupDocs].sort((a, b) => b.mtimeMs - a.mtimeMs);
    const representative = sorted[0];

    const canonicalTitle = chooseCanonicalTitle(sorted) || representative.title;
    const mergedBody = mergeBodiesForCluster(sorted) || representative.bodyText;
    const uniqueSourceTitles = Array.from(new Set(sorted.map((doc) => normalizeForDisplay(doc.title)).filter(Boolean)));

    clusteredDocs.push({
      id: `doc_${index}`,
      absolutePath: representative.absolutePath,
      relativePath: representative.relativePath,
      fileName: representative.fileName,
      title: canonicalTitle,
      bodyText: mergedBody,
      snippet: makeSnippet(mergedBody),
      embeddingInput: buildWeightedEmbeddingInput(canonicalTitle, mergedBody),
      mtimeMs: Math.max(...sorted.map((doc) => doc.mtimeMs)),
      clusterKey,
      sourceCount: sorted.length,
      sourcePaths: sorted.map((doc) => doc.relativePath),
      sourceTitles: uniqueSourceTitles,
    });

    index += 1;
  });

  clusteredDocs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  clusteredDocs.forEach((doc, idx) => {
    doc.id = `doc_${idx + 1}`;
  });

  return clusteredDocs;
}
