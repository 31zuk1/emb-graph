/// <reference types="vite/client" />

import type {
  BuildGraphRequest,
  BuildGraphResult,
  BuildLocalGraphRequest,
  BuildLocalGraphResult,
  BuildProgressEvent,
  StoredSettings,
} from './types';

interface GraphAPI {
  chooseFolder: () => Promise<string | null>;
  buildGraph: (request: BuildGraphRequest) => Promise<BuildGraphResult>;
  buildLocalGraph: (request: BuildLocalGraphRequest) => Promise<BuildLocalGraphResult>;
  openMarkdownFile: (absolutePath: string) => Promise<void>;
  getSettings: () => Promise<StoredSettings>;
  saveSettings: (patch: Partial<StoredSettings>) => Promise<StoredSettings>;
  onBuildProgress: (listener: (event: BuildProgressEvent) => void) => () => void;
}

declare global {
  interface Window {
    graphAPI?: GraphAPI;
  }
}

export {};
