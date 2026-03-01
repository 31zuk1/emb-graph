import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { runGraphBuild, runLocalGraphBuild } from './services/pipeline';
import { readStoredSettings, writeStoredSettings } from './services/settings-store';
import type {
  BuildGraphRequest,
  BuildLocalGraphRequest,
  BuildProgressEvent,
  StoredSettings,
} from './types';

const DEV_SERVER_URL = 'http://localhost:5173';

function resolveRendererPath(): string {
  return path.join(__dirname, '..', '..', 'dist', 'index.html');
}

function createMainWindow(): BrowserWindow {
  const mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 720,
    backgroundColor: '#f3f7f4',
    title: 'Markdown Embedding Graph PoC',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  if (!app.isPackaged) {
    void mainWindow.loadURL(DEV_SERVER_URL);
  } else {
    void mainWindow.loadFile(resolveRendererPath());
  }

  return mainWindow;
}

function emitProgress(target: Electron.WebContents, progress: BuildProgressEvent): void {
  target.send('graph:progress', progress);
}

ipcMain.handle('folder:choose', async (): Promise<string | null> => {
  const result = await dialog.showOpenDialog({
    title: 'Choose Markdown Folder',
    properties: ['openDirectory'],
  });

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  return result.filePaths[0];
});

ipcMain.handle('settings:get', async (): Promise<StoredSettings> => {
  return readStoredSettings(app.getPath('userData'));
});

ipcMain.handle('settings:set', async (_event, patch: Partial<StoredSettings>): Promise<StoredSettings> => {
  return writeStoredSettings(app.getPath('userData'), patch);
});

ipcMain.handle('graph:build', async (event, request: BuildGraphRequest) => {
  return runGraphBuild(request, (progress) => {
    emitProgress(event.sender, progress);
  });
});

ipcMain.handle('graph:build-local', async (_event, request: BuildLocalGraphRequest) => {
  return runLocalGraphBuild(request);
});

ipcMain.handle('file:open-markdown', async (_event, absolutePath: string): Promise<void> => {
  if (!absolutePath) {
    return;
  }

  const result = await shell.openPath(absolutePath);
  if (result) {
    throw new Error(result);
  }
});

app.whenReady().then(() => {
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
