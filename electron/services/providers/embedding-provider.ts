export interface EmbeddingInput {
  id: string;
  text: string;
}

export type EmbeddingProgressCallback = (current: number, total: number) => void;

export interface EmbeddingProvider {
  readonly providerName: string;
  readonly modelName: string;
  readonly requiresCorpusFingerprint: boolean;
  embedDocuments(inputs: EmbeddingInput[], onProgress?: EmbeddingProgressCallback): Promise<number[][]>;
}
