import OpenAI from 'openai';
import type {
  EmbeddingInput,
  EmbeddingProgressCallback,
  EmbeddingProvider,
} from './embedding-provider';

const DEFAULT_BATCH_SIZE = 32;

function formatOpenAIError(error: unknown): string {
  if (typeof error !== 'object' || error === null) {
    return 'Unknown OpenAI error.';
  }

  const maybeError = error as {
    message?: string;
    status?: number;
    code?: string;
  };

  if (maybeError.status === 401) {
    return 'OpenAI API key is invalid (401).';
  }

  if (maybeError.status === 429) {
    return 'OpenAI API rate limit reached (429).';
  }

  if (maybeError.status === 403) {
    return 'OpenAI API access denied (403).';
  }

  return maybeError.message || 'OpenAI embedding request failed.';
}

export class OpenAIProvider implements EmbeddingProvider {
  readonly providerName = 'openai';

  readonly modelName: string;

  private readonly client: OpenAI;

  constructor(apiKey: string, modelName: string) {
    this.modelName = modelName;
    this.client = new OpenAI({ apiKey });
  }

  get requiresCorpusFingerprint(): boolean {
    return false;
  }

  async embedDocuments(
    inputs: EmbeddingInput[],
    onProgress?: EmbeddingProgressCallback,
  ): Promise<number[][]> {
    const vectors: number[][] = new Array(inputs.length);

    for (let start = 0; start < inputs.length; start += DEFAULT_BATCH_SIZE) {
      const batch = inputs.slice(start, start + DEFAULT_BATCH_SIZE);
      const payload = batch.map((item) => item.text);

      try {
        const response = await this.client.embeddings.create({
          model: this.modelName,
          input: payload,
        });

        response.data.forEach((entry, offset) => {
          vectors[start + offset] = entry.embedding;
        });
      } catch (error) {
        throw new Error(formatOpenAIError(error));
      }

      if (onProgress) {
        onProgress(Math.min(start + batch.length, inputs.length), inputs.length);
      }
    }

    return vectors;
  }
}
