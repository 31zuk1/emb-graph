import type {
  EmbeddingInput,
  EmbeddingProgressCallback,
  EmbeddingProvider,
} from './embedding-provider';

const VECTOR_DIMENSION = 768;

function tokenize(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[`*_#>[\]{}()]/g, ' ')
    .split(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
}

function hashToken(token: string): number {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function normalizeVector(vector: number[]): number[] {
  let norm = 0;
  for (let i = 0; i < vector.length; i += 1) {
    norm += vector[i] * vector[i];
  }

  const safeNorm = Math.sqrt(norm) || 1;
  return vector.map((value) => value / safeNorm);
}

export class LocalTfidfProvider implements EmbeddingProvider {
  readonly providerName = 'local-tfidf';

  readonly modelName: string;

  constructor(modelName = `tfidf-hash-${VECTOR_DIMENSION}`) {
    this.modelName = modelName;
  }

  get requiresCorpusFingerprint(): boolean {
    return true;
  }

  async embedDocuments(
    inputs: EmbeddingInput[],
    onProgress?: EmbeddingProgressCallback,
  ): Promise<number[][]> {
    const tokenizedDocs = inputs.map((input) => tokenize(input.text));
    const totalDocs = tokenizedDocs.length;

    const documentFrequency = new Map<string, number>();
    tokenizedDocs.forEach((tokens) => {
      const seen = new Set(tokens);
      seen.forEach((token) => {
        documentFrequency.set(token, (documentFrequency.get(token) || 0) + 1);
      });
    });

    const vectors: number[][] = new Array(totalDocs);

    tokenizedDocs.forEach((tokens, index) => {
      const termCounts = new Map<string, number>();
      tokens.forEach((token) => {
        termCounts.set(token, (termCounts.get(token) || 0) + 1);
      });

      const vector = new Array(VECTOR_DIMENSION).fill(0);
      termCounts.forEach((count, token) => {
        const df = documentFrequency.get(token) || 1;
        const tf = 1 + Math.log(count);
        const idf = Math.log((1 + totalDocs) / (1 + df)) + 1;
        const weight = tf * idf;

        const hash = hashToken(token);
        const slot = hash % VECTOR_DIMENSION;
        const sign = (hash & 1) === 0 ? 1 : -1;

        vector[slot] += sign * weight;
      });

      vectors[index] = normalizeVector(vector);
      if (onProgress) {
        onProgress(index + 1, totalDocs);
      }
    });

    return vectors;
  }
}
