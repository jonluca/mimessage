import { app, screen, type BrowserWindow } from "electron";
import isDev from "electron-is-dev";
import { devToolsEnabled } from "../constants";
import logger, { logStream } from "../utils/logger";
import prepareNext from "../utils/next-helper";
import { devOrigin, rendererOrigin } from "../utils/routes";
import createWindow from "./create-window";

let setupNextPromise: Promise<void> | undefined;
let mainWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let mainWindowBoundsBeforeSetup: Electron.Rectangle | null = null;

async function loadWindow(window: BrowserWindow, page: "index" | "settings") {
  window.webContents.on("console-message", (details) => {
    logStream.write(`${details.level.toUpperCase()}: ${details.message}\n`);
  });
  window.once("ready-to-show", () => {
    window.show();
    window.focus();
  });
  try {
    if (isDev) {
      setupNextPromise ??= prepareNext().catch((error) => {
        setupNextPromise = undefined;
        throw error;
      });
      await setupNextPromise;
    }
    if (!window.isDestroyed()) {
      const url = isDev ? `${devOrigin}/${page === "index" ? "" : page}` : `${rendererOrigin}/${page}.html`;
      await window.loadURL(url);
    }
  } catch (error) {
    if (!window.isDestroyed()) {
      window.destroy();
      throw error;
    }
  }
  return window;
}

function focusWindow(window: BrowserWindow) {
  if (window.isMinimized()) {
    window.restore();
  }
  window.show();
  window.focus();
  return window;
}

export async function showApp() {
  if (process.platform === "darwin") {
    await app.dock?.show();
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    return focusWindow(mainWindow);
  }
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const window = createWindow("main", {
    minWidth: 660,
    minHeight: 640,
    width: Math.min(width, Math.max(930, Math.round(width / 2))),
    height,
  });
  mainWindow = window;
  window.once("closed", () => {
    if (mainWindow === window) {
      mainWindow = null;
      mainWindowBoundsBeforeSetup = null;
    }
  });
  await loadWindow(window, "index");
  if (devToolsEnabled && !window.isDestroyed()) {
    try {
      window.webContents.openDevTools({ mode: "undocked" });
    } catch (error) {
      logger.warn(`Error opening DevTools: ${String(error)}`);
    }
  }
  return window;
}

export const setMainWindowSetupMode = (active: boolean) => {
  const window = mainWindow;
  if (!window || window.isDestroyed() || active === !!mainWindowBoundsBeforeSetup) {
    return;
  }
  if (active) {
    mainWindowBoundsBeforeSetup = window.getBounds();
    window.setResizable(false);
    window.setMinimumSize(600, 400);
    window.setSize(600, 400, true);
    window.center();
  } else if (mainWindowBoundsBeforeSetup) {
    window.setResizable(true);
    window.setMinimumSize(660, 640);
    window.setBounds(mainWindowBoundsBeforeSetup, true);
    mainWindowBoundsBeforeSetup = null;
  }
};

export const showSettingsWindow = async () => {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    return focusWindow(settingsWindow);
  }
  const window = createWindow("settings", {
    title: "General",
    width: 600,
    height: 699,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    vibrancy: "under-window",
    trafficLightPosition: { x: 10, y: 9 },
  });
  settingsWindow = window;
  window.once("closed", () => {
    if (settingsWindow === window) {
      settingsWindow = null;
    }
  });
  return loadWindow(window, "settings");
};
