import { app, BrowserWindow, ipcMain, shell } from 'electron';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
let mainWindow: BrowserWindow | null = null;
let embeddedServer: http.Server | null = null;
let resolvedDataDir = '';

async function startEmbeddedBackend(): Promise<{ url: string; dataDir: string }> {
  const userDataDir = path.join(app.getPath('userData'), 'library');
  process.env.WORKBENCH_DATA_DIR = userDataDir;
  process.env.WORKBENCH_RUNTIME = 'desktop';

  // 动态加载编译后的服务端启动模块（兼容 app.asar 与 dist/server）
  const serverEntry = path.resolve(THIS_DIR, '..', 'server', 'server', 'index.js');
  const mod = (await import(pathToFileURL(serverEntry).href)) as {
    startWorkbenchServer: (opts: {
      port: number;
      dataDir: string;
      runtime: 'desktop' | 'web';
    }) => Promise<{ server: http.Server; port: number; dataDir: string }>;
  };

  // 优先使用固定本地端口 34567（避免每次重开更换端口导致浏览器本地缓存重置），被占用时回退为系统空闲端口
  let started: { server: http.Server; port: number; dataDir: string };
  try {
    started = await mod.startWorkbenchServer({
      port: 34567,
      dataDir: userDataDir,
      runtime: 'desktop',
    });
  } catch {
    started = await mod.startWorkbenchServer({
      port: 0,
      dataDir: userDataDir,
      runtime: 'desktop',
    });
  }
  embeddedServer = started.server;
  return {
    url: `http://127.0.0.1:${started.port}`,
    dataDir: started.dataDir,
  };
}

function createWindow(url: string): void {
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1280,
    minHeight: 720,
    title: '叙事工坊',
    backgroundColor: '#FAF9F6',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 16, y: 15 } : undefined,
    webPreferences: {
      preload: path.join(THIS_DIR, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith('http://') || target.startsWith('https://')) {
      void shell.openExternal(target);
    }
    return { action: 'deny' };
  });

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow) return;
    mainWindow.show();
    mainWindow.focus();
    if (process.platform === 'darwin') {
      app.focus({ steal: true });
    }
  });

  void mainWindow.loadURL(url);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('workbench:open-data-folder', async () => {
  const dir = resolvedDataDir || path.join(app.getPath('userData'), 'library');
  const errMsg = await shell.openPath(dir);
  return errMsg;
});

ipcMain.handle('workbench:get-version', () => app.getVersion());

app.whenReady().then(async () => {
  const devUrl = process.env.WORKBENCH_DEV_URL;
  if (devUrl) {
    resolvedDataDir = process.env.WORKBENCH_DATA_DIR || path.resolve(process.cwd(), 'data');
    createWindow(devUrl);
  } else {
    const started = await startEmbeddedBackend();
    resolvedDataDir = started.dataDir;
    createWindow(started.url);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      const targetUrl = devUrl ?? (embeddedServer ? getServerUrl(embeddedServer) : '');
      if (targetUrl) createWindow(targetUrl);
    }
  });
});

function getServerUrl(server: http.Server): string {
  const addr = server.address();
  if (addr && typeof addr === 'object') {
    return `http://127.0.0.1:${addr.port}`;
  }
  return '';
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (embeddedServer) {
    embeddedServer.close();
    embeddedServer = null;
  }
});
