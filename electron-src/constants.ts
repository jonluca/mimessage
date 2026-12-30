import path from "node:path";
import { app, nativeImage } from "electron";
import isDev from "electron-is-dev";

const resources = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, "../..");
export const mainAppIcon = nativeImage.createFromPath(path.join(resources, "assets", "icon.png"));
export const debugLoggingEnabled = isDev && process.env.DEBUG_LOGGING === "true";
export const devToolsEnabled = isDev || process.argv.includes("--devTools");
