export type BuildStage = 'scanning files' | 'embedding' | 'building knn graph' | 'rendering';

export interface BuildProgressEvent {
  stage: BuildStage;
  message: string;
  current?: number;
  total?: number;
}

export interface BuildGraphRequest {
  rootDir: string;
  apiKey?: string;
  modelName?: string;
  threshold?: number;
  maxFiles?: number;
  knnK?: number;
}

export interface BuildLocalGraphRequest {
  rootDir: string;
  sourcePaths: string[];
  parentTitle?: string;
  apiKey?: string;
  modelName?: string;
  threshold?: number;
  knnK?: number;
}

export interface GraphNode {
  id: string;
  path: string;
  relativePath: string;
  title: string;
  label: string;
  snippet: string;
  mtimeMs: number;
  size: number;
  sourceCount: number;
  sourcePaths: string[];
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  similarity: number;
  kind: 'semantic';
}

export interface GraphStats {
  scannedFiles: number;
  groupedFiles: number;
  totalFiles: number;
  edgeCount: number;
  threshold: number;
  knnK: number;
  maxEdges: number;
  titleWeight: number;
  embeddingMode: string;
  modelName: string;
  selectionRule: string;
  cachePath: string;
  cacheHit: number;
  cacheMiss: number;
  warnings: string[];
}

export interface BuildGraphResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: GraphStats;
}

export interface LocalGraphStats {
  totalFiles: number;
  edgeCount: number;
  threshold: number;
  knnK: number;
  maxEdges: number;
  embeddingMode: string;
  modelName: string;
  cachePath: string;
  cacheHit: number;
  cacheMiss: number;
  warnings: string[];
}

export interface BuildLocalGraphResult {
  parentTitle: string;
  sourceCount: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: LocalGraphStats;
}

export interface StoredSettings {
  apiKey: string;
  modelName: string;
}

export interface MarkdownDoc {
  id: string;
  absolutePath: string;
  relativePath: string;
  fileName: string;
  title: string;
  bodyText: string;
  snippet: string;
  embeddingInput: string;
  mtimeMs: number;
  clusterKey: string;
  sourceCount: number;
  sourcePaths: string[];
  sourceTitles: string[];
}
