import { app, Menu, nativeTheme, Notification, protocol, shell, systemPreferences } from "electron";

// Register IPC handlers before creating any windows.
import "./semantic-search/semantic-search";
import "./ipc/ipc";
import "./options";
import "./ipc/ipc-onboarding";
import isDev from "electron-is-dev";
import { installExtensions, showErrorAlert } from "./utils/util";
import { showApp } from "./window/main-window";
import registerContextMenu from "electron-context-menu";
import { getMenu } from "./window/menu";

import { mainAppIcon } from "./constants";
import logger, { logPath, logStream } from "./utils/logger";
import { setupRouteHandlers, isApplicationUrl } from "./utils/routes";
import { setTimeout as delay } from "node:timers/promises";
import { autoUpdater } from "electron-updater";
import dbWorker from "./workers/database-worker";

registerContextMenu({
  showSaveImageAs: true,
  showSaveVideo: true,
  showSaveImage: true,
  showSaveVideoAs: true,
  showCopyLink: true,
  showSaveLinkAs: true,
});

const MAX_ERROR_TRIES = 5;

const syncNativeThemeWithSystem = () => {
  if (process.platform !== "darwin") {
    nativeTheme.themeSource = "system";
    return;
  }
  // Chromium can report a stale light appearance on newer macOS builds even
  // while AppKit is dark. The system default and distributed notification are
  // the same sources native Messages follows, and setting themeSource also
  // updates renderer prefers-color-scheme queries.
  const interfaceStyle = systemPreferences.getUserDefault("AppleInterfaceStyle", "string");
  const themeSource = interfaceStyle === "Dark" ? "dark" : "light";
  if (nativeTheme.themeSource !== themeSource) {
    nativeTheme.themeSource = themeSource;
  }
  logger.info(`Using ${themeSource} macOS appearance (native dark: ${nativeTheme.shouldUseDarkColors})`);
};

syncNativeThemeWithSystem();

const openSafeExternalUrl = (rawUrl: string) => {
  const url = URL.parse(rawUrl);
  if (!url || !["http:", "https:", "mailto:"].includes(url.protocol)) {
    logger.warn("Blocked external URL with unsupported protocol");
    return;
  }
  void shell.openExternal(rawUrl).catch((error) => logger.error(`Unable to open external URL: ${String(error)}`));
};

const amMainInstance = app.requestSingleInstanceLock();
logger.info(`Starting logging to ${logPath}`);
if (!amMainInstance) {
  logStream.write("Not the main instance - quitting");
  app.quit();
} else {
  logStream.write(`--- Launching MiMessage v${app.getVersion()} ---\n`);
  autoUpdater.logger = logger;
  autoUpdater.setFeedURL({
    provider: "github",
    owner: "jonluca",
    repo: "mimessage",
  });
  autoUpdater.on("error", (error) => {
    logger.warn(`Automatic update failed: ${String(error)}`);
  });
  autoUpdater.on("update-downloaded", (info) => {
    if (Notification.isSupported()) {
      new Notification({
        title: "A Mimessage update is ready",
        body: `Version ${info.version} will be installed when you quit Mimessage.`,
      }).show();
    }
  });

  app.on("web-contents-created", (_event, contents) => {
    let errorTries = 0;
    contents.on("render-process-gone", (_event, details) => {
      if (details.reason === "clean-exit") {
        return;
      }
      logger.error(`UI crashed: ${details.reason}`);

      showErrorAlert("UI crashed", "The UI stopped unexpectedly.");

      setImmediate(() => {
        if (contents.isDestroyed()) {
          return;
        }
        if (errorTries < MAX_ERROR_TRIES) {
          logStream.write("Retrying UI");
          errorTries += 1;
          contents.reload();
        } else {
          logStream.write("Too many errors - quitting");
          showErrorAlert("Too many errors", "Too many errors - quitting");
          app.quit();
        }
      });
    });
    contents.setWindowOpenHandler(({ url }) => {
      openSafeExternalUrl(url);
      return { action: "deny" };
    });
    const guardNavigation = (details: Electron.Event & { url: string }) => {
      if (isApplicationUrl(details.url, isDev)) {
        return;
      }
      details.preventDefault();
      openSafeExternalUrl(details.url);
    };
    contents.on("will-frame-navigate", guardNavigation);
    contents.on("will-redirect", guardNavigation);
  });

  protocol.registerSchemesAsPrivileged([
    {
      scheme: "mimessage-app",
      privileges: {
        codeCache: true,
        secure: true,
        standard: true,
        supportFetchAPI: true,
      },
    },
    {
      scheme: "mimessage-asset",
      privileges: {
        corsEnabled: true,
        secure: true,
        standard: true,
        stream: true,
        supportFetchAPI: true,
      },
    },
  ]);
  const rendererReady = app.whenReady().then(async () => {
    if (isDev && !process.argv.includes("--noDevExtensions")) {
      await installExtensions();
    }
    if (isDev && process.platform === "darwin") {
      app.dock?.setIcon(mainAppIcon);
      app.setName("MiMessage Dev");
    }
    await setupRouteHandlers();
  });
  // Loading the worker's modules needs no window or database access.
  // Overlap it with Chromium startup, then register IPC before opening the UI.
  const appReady = Promise.all([rendererReady, dbWorker.startWorker()]).then(() => {
    syncNativeThemeWithSystem();
    if (process.platform === "darwin") {
      systemPreferences.subscribeNotification("AppleInterfaceThemeChangedNotification", syncNativeThemeWithSystem);
    }
    dbWorker.setupHandlers();
  });

  const showMainWindow = () => {
    void appReady.then(showApp).catch((error) => {
      logger.error(error);
      showErrorAlert("Window creation error", "Unable to open the main window.");
    });
  };
  void appReady
    .then(async () => {
      try {
        Menu.setApplicationMenu(getMenu());
      } catch (error) {
        logger.error(error);
        showErrorAlert("Error", "Unable to set the application menu.");
      }
      showMainWindow();
      if (app.isPackaged) {
        try {
          const update = await autoUpdater.checkForUpdates();
          await update?.downloadPromise;
        } catch (error) {
          logger.warn(`Unable to check for or download an automatic update: ${String(error)}`);
        }
      }
    })
    .catch((error) => {
      logger.error(error);
      showErrorAlert("Mimessage couldn’t start", "Unable to prepare the application. Check the log for details.");
      app.quit();
    });

  // Dock activation can arrive before IPC and the custom protocols are ready.
  app.on("second-instance", showMainWindow);
  app.on("activate", showMainWindow);

  app.on("window-all-closed", () => {
    // Native macOS apps remain available in the Dock after their last window
    // closes. The activate handler above recreates a window on the next click.
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  let shutdownComplete = false;
  let shutdownPromise: Promise<void> | undefined;
  app.on("before-quit", (event) => {
    if (shutdownComplete) {
      return;
    }
    event.preventDefault();
    shutdownPromise ??= (async () => {
      logStream.write("Quitting");
      try {
        await Promise.race([dbWorker.stopWorker(), delay(5_000, undefined, { ref: false })]);
      } catch (error) {
        logger.error(error);
      } finally {
        await new Promise<void>((resolve) => logStream.end(resolve));
        shutdownComplete = true;
        app.quit();
      }
    })();
  });
}
