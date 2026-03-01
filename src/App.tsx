import { useEffect, useMemo, useRef, useState } from 'react';
import Graph from 'graphology';
import forceAtlas2 from 'graphology-layout-forceatlas2';
import Sigma from 'sigma';
import type {
  BuildGraphRequest,
  BuildGraphResult,
  BuildLocalGraphRequest,
  BuildLocalGraphResult,
  BuildProgressEvent,
  GraphNode,
  StoredSettings,
} from './types';

const DEFAULT_MODEL = 'text-embedding-3-small';
const DEFAULT_THRESHOLD_PERCENT = 20;
const DEFAULT_MAX_FILES = 160;
const DEFAULT_KNN_K = 8;

const graphAPI = window.graphAPI;

type UiStatus = 'idle' | 'building' | 'ready' | 'error';
type LayoutPreset = 'global' | 'local';

function toRatio(percent: number): number {
  return Math.max(0, Math.min(100, percent)) / 100;
}

function formatPercent(value: number): string {
  return `${Math.round(value)}%`;
}

function compactPath(pathValue: string): string {
  if (pathValue.length <= 56) {
    return pathValue;
  }

  return `…${pathValue.slice(pathValue.length - 56)}`;
}

function statusBadgeMeta(status: UiStatus): { label: string; className: string } {
  if (status === 'building') {
    return {
      label: 'Building...',
      className: 'border-amber-300 bg-amber-100 text-amber-900',
    };
  }

  if (status === 'ready') {
    return {
      label: 'Ready',
      className: 'border-emerald-300 bg-emerald-100 text-emerald-900',
    };
  }

  if (status === 'error') {
    return {
      label: 'Error',
      className: 'border-rose-300 bg-rose-100 text-rose-900',
    };
  }

  return {
    label: 'No graph yet',
    className: 'border-slate-300 bg-slate-100 text-slate-700',
  };
}

function nodeColorBySourceCount(sourceCount: number): string {
  const normalized = Math.min(1, Math.log2(sourceCount + 1) / 4);
  const r = Math.round(10 + normalized * 22);
  const g = Math.round(118 + normalized * 56);
  const b = Math.round(110 - normalized * 26);
  return `rgb(${r}, ${g}, ${b})`;
}

function makeEdgeVisualScale(
  edges: BuildGraphResult['edges'],
): (similarity: number) => { size: number; color: string } {
  if (edges.length === 0) {
    return () => ({
      size: 1,
      color: 'rgba(249, 115, 22, 0.3)',
    });
  }

  let minSimilarity = Number.POSITIVE_INFINITY;
  let maxSimilarity = Number.NEGATIVE_INFINITY;

  edges.forEach((edge) => {
    if (edge.similarity < minSimilarity) {
      minSimilarity = edge.similarity;
    }

    if (edge.similarity > maxSimilarity) {
      maxSimilarity = edge.similarity;
    }
  });

  const similarityRange = Math.max(1e-6, maxSimilarity - minSimilarity);

  return (similarity: number) => {
    const normalized = Math.min(1, Math.max(0, (similarity - minSimilarity) / similarityRange));
    const emphasized = Math.pow(normalized, 0.72);
    const size = 0.2 + Math.pow(emphasized, 1.3) * 6.3;
    const opacity = 0.08 + emphasized * 0.9;

    return {
      size,
      color: `rgba(249, 115, 22, ${opacity.toFixed(3)})`,
    };
  };
}

function forceAtlasSettings(preset: LayoutPreset, graph: Graph) {
  if (preset === 'local') {
    return {
      ...forceAtlas2.inferSettings(graph),
      gravity: 0.22,
      scalingRatio: 26,
      slowDown: 2.2,
    };
  }

  return {
    ...forceAtlas2.inferSettings(graph),
    gravity: 0.08,
    scalingRatio: 48,
    slowDown: 2.5,
  };
}

function buildGraphInstance(
  payload: Pick<BuildGraphResult, 'nodes' | 'edges'>,
  preset: LayoutPreset,
): Graph {
  const graph = new Graph({ multi: false, type: 'undirected' });
  const total = payload.nodes.length;
  const edgeVisualScale = makeEdgeVisualScale(payload.edges);

  payload.nodes.forEach((node, index) => {
    const angle = total > 0 ? (index / total) * Math.PI * 2 : 0;

    graph.addNode(node.id, {
      ...node,
      x: Math.cos(angle),
      y: Math.sin(angle),
      size: node.size,
      label: node.sourceCount > 1 ? `${node.title} ×${node.sourceCount}` : node.title,
      color: nodeColorBySourceCount(node.sourceCount),
    });
  });

  payload.edges.forEach((edge) => {
    if (!graph.hasNode(edge.source) || !graph.hasNode(edge.target)) {
      return;
    }

    if (graph.hasEdge(edge.id)) {
      return;
    }

    const edgeStyle = edgeVisualScale(edge.similarity);

    graph.addUndirectedEdgeWithKey(edge.id, edge.source, edge.target, {
      ...edge,
      size: edgeStyle.size,
      color: edgeStyle.color,
    });
  });

  if (graph.order > 2) {
    forceAtlas2.assign(graph, {
      iterations: preset === 'global' ? 240 : 180,
      settings: forceAtlasSettings(preset, graph),
    });
  }

  return graph;
}

export function App() {
  const isElectronContext = Boolean(graphAPI);
  const graphContainerRef = useRef<HTMLDivElement | null>(null);
  const sigmaRef = useRef<Sigma | null>(null);

  const localGraphContainerRef = useRef<HTMLDivElement | null>(null);
  const localSigmaRef = useRef<Sigma | null>(null);

  const [folderPath, setFolderPath] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [modelName, setModelName] = useState(DEFAULT_MODEL);
  const [thresholdPercent, setThresholdPercent] = useState(DEFAULT_THRESHOLD_PERCENT);
  const [maxFiles, setMaxFiles] = useState(DEFAULT_MAX_FILES);

  const [status, setStatus] = useState<UiStatus>('idle');
  const [errorMessage, setErrorMessage] = useState('');
  const [progress, setProgress] = useState<BuildProgressEvent | null>(null);

  const [graphData, setGraphData] = useState<BuildGraphResult | null>(null);
  const [hoveredNode, setHoveredNode] = useState<GraphNode | null>(null);
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);
  const [mousePos, setMousePos] = useState({ x: 12, y: 12 });

  const [localGraphOpen, setLocalGraphOpen] = useState(false);
  const [localGraphLoading, setLocalGraphLoading] = useState(false);
  const [localGraphError, setLocalGraphError] = useState('');
  const [localGraphData, setLocalGraphData] = useState<BuildLocalGraphResult | null>(null);

  const statusMeta = statusBadgeMeta(status);
  const detailNode = selectedNode || hoveredNode;

  const nodeById = useMemo(() => {
    const map = new Map<string, GraphNode>();
    graphData?.nodes.forEach((node) => {
      map.set(node.id, node);
    });
    return map;
  }, [graphData]);

  useEffect(() => {
    if (!graphAPI) {
      return;
    }

    graphAPI
      .getSettings()
      .then((settings: StoredSettings) => {
        setApiKey(settings.apiKey || '');
        setModelName(settings.modelName || DEFAULT_MODEL);
      })
      .catch(() => {
        // Ignore settings read failures for PoC.
      });
  }, []);

  useEffect(() => {
    if (!graphAPI) {
      return;
    }

    const timer = window.setTimeout(() => {
      void graphAPI.saveSettings({ apiKey, modelName });
    }, 350);

    return () => {
      window.clearTimeout(timer);
    };
  }, [apiKey, modelName]);

  useEffect(() => {
    if (!graphAPI) {
      return;
    }

    const unsubscribe = graphAPI.onBuildProgress((event) => {
      setProgress(event);
    });

    return unsubscribe;
  }, []);

  useEffect(() => {
    const element = graphContainerRef.current;
    if (!element) {
      return;
    }

    const handleMouseMove = (event: MouseEvent): void => {
      const rect = element.getBoundingClientRect();
      setMousePos({
        x: event.clientX - rect.left + 14,
        y: event.clientY - rect.top + 14,
      });
    };

    element.addEventListener('mousemove', handleMouseMove);
    return () => {
      element.removeEventListener('mousemove', handleMouseMove);
    };
  }, []);

  useEffect(() => {
    const container = graphContainerRef.current;
    if (!container) {
      return;
    }

    if (sigmaRef.current) {
      sigmaRef.current.kill();
      sigmaRef.current = null;
    }

    if (!graphData || graphData.nodes.length === 0) {
      return;
    }

    const graph = buildGraphInstance(graphData, 'global');

    const renderer = new Sigma(graph, container, {
      minCameraRatio: 0.02,
      maxCameraRatio: 12,
      labelRenderedSizeThreshold: 16,
      renderEdgeLabels: false,
      zIndex: true,
    });

    renderer.on('enterNode', ({ node }) => {
      setHoveredNode(nodeById.get(node) || null);
    });

    renderer.on('leaveNode', () => {
      setHoveredNode(null);
    });

    renderer.on('clickNode', ({ node }) => {
      setSelectedNode(nodeById.get(node) || null);
    });

    renderer.on('clickStage', () => {
      setSelectedNode(null);
    });

    renderer.on('doubleClickNode', (payload) => {
      payload.preventSigmaDefault();
      const target = nodeById.get(payload.node);
      if (target && graphAPI) {
        void graphAPI.openMarkdownFile(target.path);
      }
    });

    sigmaRef.current = renderer;

    return () => {
      renderer.kill();
      sigmaRef.current = null;
    };
  }, [graphData, nodeById]);

  useEffect(() => {
    const container = localGraphContainerRef.current;
    if (!container || !localGraphOpen) {
      return;
    }

    if (localSigmaRef.current) {
      localSigmaRef.current.kill();
      localSigmaRef.current = null;
    }

    if (!localGraphData || localGraphData.nodes.length === 0) {
      return;
    }

    const graph = buildGraphInstance(localGraphData, 'local');

    const renderer = new Sigma(graph, container, {
      minCameraRatio: 0.02,
      maxCameraRatio: 15,
      labelRenderedSizeThreshold: 8,
      renderEdgeLabels: false,
      zIndex: true,
    });

    localSigmaRef.current = renderer;

    return () => {
      renderer.kill();
      localSigmaRef.current = null;
    };
  }, [localGraphData, localGraphOpen]);

  async function chooseFolder(): Promise<void> {
    setErrorMessage('');

    if (!graphAPI) {
      setErrorMessage('Electron context is not available. Start with npm run dev.');
      return;
    }

    const selected = await graphAPI.chooseFolder();
    if (selected) {
      setFolderPath(selected);
    }
  }

  async function buildGraph(): Promise<void> {
    setErrorMessage('');
    setSelectedNode(null);
    setHoveredNode(null);

    if (!graphAPI) {
      setStatus('error');
      setErrorMessage('Electron context is not available. Start with npm run dev.');
      return;
    }

    if (!folderPath) {
      setStatus('error');
      setErrorMessage('Markdown folder is required.');
      return;
    }

    setStatus('building');
    setProgress({
      stage: 'scanning files',
      message: 'Waiting for build pipeline...',
    });

    try {
      const payload: BuildGraphRequest = {
        rootDir: folderPath,
        apiKey: apiKey.trim(),
        modelName: modelName.trim() || DEFAULT_MODEL,
        threshold: toRatio(thresholdPercent),
        maxFiles,
        knnK: DEFAULT_KNN_K,
      };

      const result = await graphAPI.buildGraph(payload);
      setGraphData(result);
      setStatus('ready');
      setProgress({
        stage: 'rendering',
        message: 'Graph rendered.',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Graph build failed.';
      setStatus('error');
      setErrorMessage(message);
      setGraphData(null);
    }
  }

  async function showLocalGraph(node: GraphNode): Promise<void> {
    if (!graphAPI) {
      setErrorMessage('Electron context is not available. Start with npm run dev.');
      return;
    }

    if (!folderPath) {
      setErrorMessage('Markdown folder is required.');
      return;
    }

    const sourcePaths = node.sourcePaths.length > 0 ? node.sourcePaths : [node.relativePath];

    setLocalGraphOpen(true);
    setLocalGraphLoading(true);
    setLocalGraphError('');
    setLocalGraphData(null);

    try {
      const payload: BuildLocalGraphRequest = {
        rootDir: folderPath,
        sourcePaths,
        parentTitle: node.title,
        apiKey: apiKey.trim(),
        modelName: modelName.trim() || DEFAULT_MODEL,
        threshold: toRatio(thresholdPercent),
        knnK: DEFAULT_KNN_K,
      };

      const result = await graphAPI.buildLocalGraph(payload);
      setLocalGraphData(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Local graph build failed.';
      setLocalGraphError(message);
      setLocalGraphData(null);
    } finally {
      setLocalGraphLoading(false);
    }
  }

  function closeLocalGraph(): void {
    setLocalGraphOpen(false);
    setLocalGraphError('');
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-emerald-50 via-slate-50 to-amber-50 p-4 text-slate-900 md:p-6">
      <div className="mx-auto flex h-[calc(100vh-2rem)] max-w-[1600px] flex-col gap-4 md:h-[calc(100vh-3rem)]">
        <header className="rounded-2xl border border-slate-200 bg-white/85 px-5 py-4 shadow-sm backdrop-blur">
          <p className="text-xs font-semibold uppercase tracking-[0.12em] text-emerald-700">Desktop PoC</p>
          <h1 className="mt-1 text-2xl font-semibold md:text-3xl">Markdown Embedding Graph</h1>
          <p className="mt-2 text-sm text-slate-600">
            .md files are selected by <span className="font-medium">newest modified first</span> when Max Files is exceeded.
          </p>
        </header>

        <main className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[360px_1fr]">
          <aside className="min-h-0 overflow-auto rounded-2xl border border-slate-200 bg-white/85 p-4 shadow-sm backdrop-blur">
            <div className="space-y-4">
              <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
                <label className="text-sm font-medium text-slate-700">Markdown Folder</label>
                <button
                  type="button"
                  onClick={chooseFolder}
                  disabled={!isElectronContext}
                  className="w-full rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-900 transition hover:bg-emerald-100"
                >
                  Choose Folder
                </button>
                <p className="break-all font-mono text-xs text-slate-500">
                  {folderPath ? compactPath(folderPath) : 'Not selected'}
                </p>
              </section>

              <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
                <label className="text-sm font-medium text-slate-700" htmlFor="api-key">
                  OpenAI API Key (optional)
                </label>
                <input
                  id="api-key"
                  type="password"
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  placeholder="sk-..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none ring-emerald-200 transition focus:ring"
                />

                <label className="text-sm font-medium text-slate-700" htmlFor="model-name">
                  Embedding Model
                </label>
                <input
                  id="model-name"
                  type="text"
                  value={modelName}
                  onChange={(event) => setModelName(event.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none ring-emerald-200 transition focus:ring"
                />
              </section>

              <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
                <div className="flex items-center justify-between text-sm font-medium text-slate-700">
                  <label htmlFor="threshold">Similarity Threshold</label>
                  <span>{formatPercent(thresholdPercent)}</span>
                </div>
                <input
                  id="threshold"
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={thresholdPercent}
                  onChange={(event) => setThresholdPercent(Number(event.target.value))}
                  className="w-full"
                />

                <label className="text-sm font-medium text-slate-700" htmlFor="max-files">
                  Max Files
                </label>
                <input
                  id="max-files"
                  type="number"
                  min={2}
                  max={500}
                  value={maxFiles}
                  onChange={(event) => setMaxFiles(Number(event.target.value) || DEFAULT_MAX_FILES)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none ring-emerald-200 transition focus:ring"
                />
              </section>

              <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
                <button
                  type="button"
                  disabled={!isElectronContext || status === 'building'}
                  onClick={buildGraph}
                  className="w-full rounded-lg border border-emerald-700 bg-emerald-700 px-3 py-2 text-sm font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-70"
                >
                  {status === 'building' ? 'Building...' : 'Build Graph'}
                </button>

                {progress ? (
                  <p className="text-xs text-slate-600">
                    {progress.stage}
                    {typeof progress.current === 'number' && typeof progress.total === 'number'
                      ? ` (${progress.current}/${progress.total})`
                      : ''}
                    : {` ${progress.message}`}
                  </p>
                ) : null}

                {errorMessage ? <p className="text-sm text-rose-700">{errorMessage}</p> : null}
              </section>

              {graphData ? (
                <section className="space-y-1 rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-700">
                  <p>Files: {graphData.stats.totalFiles}</p>
                  <p>Scanned: {graphData.stats.scannedFiles}</p>
                  <p>Grouped: {graphData.stats.groupedFiles}</p>
                  <p>Edges: {graphData.stats.edgeCount}</p>
                  <p>Provider: {graphData.stats.embeddingMode}</p>
                  <p>Model: {graphData.stats.modelName}</p>
                  <p>Title weight: x{graphData.stats.titleWeight}</p>
                  <p>k-NN: {graphData.stats.knnK}</p>
                  <p>
                    Cache: {graphData.stats.cacheHit} hit / {graphData.stats.cacheMiss} miss
                  </p>
                  {graphData.stats.warnings.map((warning) => (
                    <p key={warning} className="text-amber-700">
                      {warning}
                    </p>
                  ))}
                </section>
              ) : null}

              {selectedNode ? (
                <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-sm">
                  <p className="font-mono text-xs text-slate-600">{selectedNode.relativePath}</p>
                  <p className="font-medium text-slate-900">{selectedNode.title}</p>
                  {selectedNode.sourceCount > 1 ? (
                    <p className="text-slate-600">Merged cluster: {selectedNode.sourceCount} files</p>
                  ) : null}
                  <p className="text-slate-700">{selectedNode.snippet || 'No snippet available.'}</p>
                  <button
                    type="button"
                    onClick={() => graphAPI?.openMarkdownFile(selectedNode.path)}
                    className="w-full rounded-lg border border-slate-300 bg-slate-100 px-3 py-2 text-sm font-medium transition hover:bg-slate-200"
                  >
                    Open Markdown
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void showLocalGraph(selectedNode);
                    }}
                    className="w-full rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-900 transition hover:bg-emerald-100"
                  >
                    ローカルグラフを表示
                  </button>
                </section>
              ) : null}
            </div>
          </aside>

          <section className="relative min-h-0 rounded-2xl border border-slate-200 bg-white/90 shadow-sm">
            <div className="absolute right-3 top-3 z-20">
              <span
                className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${statusMeta.className}`}
              >
                {statusMeta.label}
              </span>
            </div>

            <div ref={graphContainerRef} className="h-full min-h-[400px] w-full rounded-2xl" />

            {!isElectronContext ? (
              <div className="pointer-events-none absolute inset-x-4 bottom-4 z-20 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                Browser preview mode: desktop features are unavailable. Open the Electron window started by{' '}
                <span className="font-semibold">npm run dev</span>.
              </div>
            ) : null}

            {!graphData?.nodes.length ? (
              <div className="pointer-events-none absolute inset-0 grid place-content-center text-center text-slate-500">
                <p className="text-base font-medium">Pick a folder and build graph.</p>
                <p className="mt-1 text-sm">Hover node for tooltip. Double-click node to open markdown.</p>
              </div>
            ) : null}

            {detailNode ? (
              <div
                className="absolute z-30 max-w-xs rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs shadow-lg"
                style={{ left: mousePos.x, top: mousePos.y }}
              >
                <p className="font-semibold text-slate-900">{detailNode.title}</p>
                <p className="mt-1 font-mono text-[11px] text-slate-500">{detailNode.relativePath}</p>
                {detailNode.sourceCount > 1 ? (
                  <p className="mt-1 text-[11px] text-slate-600">Merged cluster: {detailNode.sourceCount} files</p>
                ) : null}
                <p className="mt-1 text-slate-700">{detailNode.snippet || 'No snippet available.'}</p>

                <div className="mt-2 border-t border-slate-200 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      void showLocalGraph(detailNode);
                    }}
                    className="w-full rounded-md border border-emerald-300 bg-emerald-50 px-2 py-1.5 text-xs font-medium text-emerald-900 transition hover:bg-emerald-100"
                  >
                    ローカルグラフを表示
                  </button>
                </div>
              </div>
            ) : null}

            {localGraphOpen ? (
              <div className="absolute inset-4 z-40 flex flex-col rounded-xl border border-slate-300 bg-white shadow-2xl">
                <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">
                      ローカルグラフ: {localGraphData?.parentTitle || selectedNode?.title || hoveredNode?.title || '-'}
                    </p>
                    <p className="text-xs text-slate-500">
                      {localGraphData
                        ? `${localGraphData.sourceCount} files / ${localGraphData.stats.edgeCount} edges`
                        : 'Preparing local graph...'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={closeLocalGraph}
                    className="rounded-lg border border-slate-300 bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-200"
                  >
                    Close
                  </button>
                </div>

                <div className="relative flex-1 p-3">
                  {localGraphLoading ? (
                    <div className="grid h-full place-content-center text-sm text-slate-600">Building local graph...</div>
                  ) : null}

                  {!localGraphLoading && localGraphError ? (
                    <div className="grid h-full place-content-center text-sm text-rose-700">{localGraphError}</div>
                  ) : null}

                  {!localGraphLoading && !localGraphError ? (
                    <div ref={localGraphContainerRef} className="h-full w-full rounded-lg border border-slate-200 bg-slate-50" />
                  ) : null}
                </div>
              </div>
            ) : null}
          </section>
        </main>
      </div>
    </div>
  );
}
