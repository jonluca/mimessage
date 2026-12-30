import { dialog } from "electron";
import logger from "./logger";

export function showErrorAlert(title: string, body: string) {
  logger.warn(`${title}: ${body}`);
  dialog.showErrorBox(title, body);
}

export const installExtensions = async () => {
  // esbuild removes the development-only installer from production builds.
  if (process.env.NODE_ENV === "development") {
    try {
      const { installExtension, REACT_DEVELOPER_TOOLS } = await import("electron-extension-installer");
      await installExtension(REACT_DEVELOPER_TOOLS, { loadExtensionOptions: { allowFileAccess: true } });
    } catch (error) {
      logger.warn(`React DevTools installation failed: ${String(error)}`);
    }
  }
};
