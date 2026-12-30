import type { MenuItemConstructorOptions } from "electron";
import { app, dialog, Menu, shell } from "electron";
import { devToolsEnabled } from "../constants";
import { requestPermissions as promptForPermissions } from "../ipc/ipc-onboarding";
import { clearSkipContactsPermsCheck } from "../options";
import logger, { logPath } from "../utils/logger";
import dbWorker from "../workers/database-worker";
import { showApp, showSettingsWindow } from "./main-window";

export const getMenu = () => {
  const openSettings = async () => {
    try {
      await showSettingsWindow();
    } catch (error) {
      logger.error(`Unable to open Settings: ${String(error)}`);
    }
  };

  const requestPermissions = async () => {
    clearSkipContactsPermsCheck();
    await promptForPermissions();
  };

  const sendCommand = async (command: "composeNewMessage" | "openWrapped") => {
    try {
      const window = await showApp();
      if (!window.isDestroyed()) {
        window.webContents.send(command);
      }
    } catch (error) {
      logger.error(error);
    }
  };

  const reloadMessages = async (source?: string) => {
    try {
      await dbWorker.copyLocalDbFromPath(source);
      app.relaunch();
      app.quit();
    } catch (error) {
      logger.error(error);
      dialog.showErrorBox("Couldn’t load messages", error instanceof Error ? error.message : String(error));
    }
  };

  const menuTemplate: MenuItemConstructorOptions[] = [
    {
      label: "&File",
      submenu: [
        {
          label: "New Message",
          accelerator: "CmdOrCtrl+N",
          click: () => sendCommand("composeNewMessage"),
        },
        { type: "separator" },
        { label: "Show Mimessage", click: showApp },
        {
          label: "Load New Messages",
          click: () => reloadMessages(),
        },
        {
          label: "Load Custom chat.db…",
          click: async () => {
            const location = await dialog.showOpenDialog({
              filters: [{ name: "Messages Database", extensions: ["db"] }],
              properties: ["openFile", "showHiddenFiles", "treatPackageAsDirectory"],
            });
            if (location.canceled) {
              return;
            }
            await reloadMessages(location.filePaths[0]);
          },
        },
        {
          label: "iMessage Wrapped…",
          click: () => sendCommand("openWrapped"),
        },
        { type: "separator" },
        { role: "close" },
      ],
    },
    {
      label: "&Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut", registerAccelerator: false },
        { role: "copy", registerAccelerator: false },
        { role: "paste", registerAccelerator: false },
        { role: "pasteAndMatchStyle", registerAccelerator: false },
        { role: "delete" },
        { role: "selectAll" },
        { type: "separator" },
        {
          label: "Speech",
          submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }],
        },
      ],
    },
    {
      label: "&View",
      submenu: [
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        ...(devToolsEnabled
          ? ([
              { type: "separator" },
              { role: "reload" },
              { role: "forceReload" },
              { role: "toggleDevTools" },
            ] satisfies MenuItemConstructorOptions[])
          : []),
      ],
    },
    {
      label: "&Window",
      role: "window",
      submenu: [{ role: "close" }, { role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }],
    },
    {
      label: "&Help",
      role: "help",
      submenu: [
        {
          label: "Submit Feedback…",
          click: () => {
            void shell.openExternal("mailto:mimessage@jonlu.ca");
          },
        },
        {
          label: "View Mimessage Logs",
          click() {
            shell.showItemInFolder(logPath);
          },
        },
      ],
    },
  ];

  const preferenceItems: MenuItemConstructorOptions[] = [
    { label: "Settings…", accelerator: "CmdOrCtrl+,", click: openSettings },
    {
      label: "Re-Request App Permissions…",
      click: requestPermissions,
    },
  ];

  if (process.platform === "darwin") {
    menuTemplate.unshift({
      label: app.getName(),
      submenu: [
        { role: "about" },
        { type: "separator" },
        ...preferenceItems,
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  } else {
    menuTemplate.unshift({
      label: "&App",
      submenu: [...preferenceItems, { type: "separator" }, { role: "quit" }],
    });
  }

  return Menu.buildFromTemplate(menuTemplate);
};
