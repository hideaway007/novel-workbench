/// <reference types="vite/client" />

interface WorkbenchDesktopBridge {
  isDesktop: boolean;
  platform: string;
  openDataFolder: () => Promise<string>;
  getVersion: () => Promise<string>;
}

interface Window {
  workbenchDesktop?: WorkbenchDesktopBridge;
}
