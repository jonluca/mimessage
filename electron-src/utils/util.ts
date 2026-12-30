import { dialog } from "electron";
import { installExtension, REACT_DEVELOPER_TOOLS } from "electron-extension-installer";
import logger from "./logger";

export function showErrorAlert(title: string, body: string) {
  logger.warn(`${title}: ${body}`);
  dialog.showErrorBox(title, body);
}

export const installExtensions = () =>
  installExtension(REACT_DEVELOPER_TOOLS, { loadExtensionOptions: { allowFileAccess: true } }).catch((error) =>
    logger.warn(`React DevTools installation failed: ${String(error)}`),
  );
