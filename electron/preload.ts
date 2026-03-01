import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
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

const graphAPI: GraphAPI = {
  chooseFolder: () => ipcRenderer.invoke('folder:choose'),
  buildGraph: (request) => ipcRenderer.invoke('graph:build', request),
  buildLocalGraph: (request) => ipcRenderer.invoke('graph:build-local', request),
  openMarkdownFile: (absolutePath) => ipcRenderer.invoke('file:open-markdown', absolutePath),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  onBuildProgress: (listener) => {
    const wrapped = (_event: IpcRendererEvent, payload: BuildProgressEvent): void => {
      listener(payload);
    };

    ipcRenderer.on('graph:progress', wrapped);

    return () => {
      ipcRenderer.removeListener('graph:progress', wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('graphAPI', graphAPI);
