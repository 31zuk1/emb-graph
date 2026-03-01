import type { GraphEdge, GraphNode, MarkdownDoc } from '../types';

interface Neighbor {
  index: number;
  score: number;
}

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < len; i += 1) {
    const ai = a[i];
    const bi = b[i];
    dot += ai * bi;
    normA += ai * ai;
    normB += bi * bi;
  }

  if (normA === 0 || normB === 0) {
    return 0;
  }

  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function pushTopNeighbor(list: Neighbor[], candidate: Neighbor, k: number): void {
  list.push(candidate);
  list.sort((left, right) => right.score - left.score);

  if (list.length > k) {
    list.length = k;
  }
}

function makeEdgeKey(sourceIndex: number, targetIndex: number): string {
  return sourceIndex < targetIndex
    ? `${sourceIndex}__${targetIndex}`
    : `${targetIndex}__${sourceIndex}`;
}

function computeNodeSize(textLength: number): number {
  const scaled = 5 + Math.log10(Math.max(10, textLength)) * 3;
  return Math.min(14, Math.max(6, scaled));
}

function applyClusterSizeBoost(baseSize: number, sourceCount: number): number {
  if (sourceCount <= 1) {
    return baseSize;
  }

  const boost = Math.min(18, Math.log2(sourceCount) * 6);
  return Math.min(34, baseSize + boost);
}

export function buildNodesFromDocs(docs: MarkdownDoc[]): GraphNode[] {
  return docs.map((doc) => ({
    id: doc.id,
    path: doc.absolutePath,
    relativePath: doc.relativePath,
    title: doc.title,
    label: doc.title,
    snippet: doc.snippet,
    mtimeMs: doc.mtimeMs,
    size: applyClusterSizeBoost(computeNodeSize(doc.bodyText.length), doc.sourceCount),
    sourceCount: doc.sourceCount,
    sourcePaths: doc.sourcePaths,
  }));
}

export function buildKnnGraph(
  nodes: GraphNode[],
  vectors: number[][],
  threshold: number,
  k: number,
): { edges: GraphEdge[]; maxEdges: number } {
  const nodeCount = nodes.length;
  const neighbors: Neighbor[][] = Array.from({ length: nodeCount }, () => []);

  for (let i = 0; i < nodeCount; i += 1) {
    for (let j = i + 1; j < nodeCount; j += 1) {
      const similarity = cosineSimilarity(vectors[i], vectors[j]);
      if (!Number.isFinite(similarity)) {
        continue;
      }

      pushTopNeighbor(neighbors[i], { index: j, score: similarity }, k);
      pushTopNeighbor(neighbors[j], { index: i, score: similarity }, k);
    }
  }

  const edgeMap = new Map<string, GraphEdge>();

  neighbors.forEach((list, sourceIndex) => {
    list.forEach((candidate) => {
      if (candidate.score < threshold) {
        return;
      }

      const targetIndex = candidate.index;
      const edgeKey = makeEdgeKey(sourceIndex, targetIndex);

      const source = nodes[sourceIndex];
      const target = nodes[targetIndex];
      const nextEdge: GraphEdge = {
        id: `edge_${edgeKey}`,
        source: source.id,
        target: target.id,
        similarity: candidate.score,
        kind: 'semantic',
      };

      const prev = edgeMap.get(edgeKey);
      if (!prev || prev.similarity < nextEdge.similarity) {
        edgeMap.set(edgeKey, nextEdge);
      }
    });
  });

  const maxEdges = Math.max(5, nodeCount * 5);
  const edges = Array.from(edgeMap.values())
    .sort((left, right) => right.similarity - left.similarity)
    .slice(0, maxEdges);

  return { edges, maxEdges };
}
