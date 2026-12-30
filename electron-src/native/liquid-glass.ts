import { app } from "electron";
import { createRequire } from "node:module";
import path from "node:path";
import logger from "../utils/logger";

interface GlassBridge {
  support(): { supported: boolean; reason?: string };
  add(windowHandle: Buffer): { attached: boolean; reason?: string };
  remove(windowHandle: Buffer): void;
}

function loadBridge(): GlassBridge | undefined {
  if (process.platform !== "darwin") {
    return;
  }
  const directory = app.isPackaged
    ? path.join(process.resourcesPath, "native")
    : path.resolve(__dirname, "../../native/liquid-glass/prebuilds", `darwin-${process.arch}`);
  try {
    const bridge: GlassBridge = createRequire(__filename)(path.join(directory, "mimessage_liquid_glass.node"));
    if (bridge.support().supported) {
      return bridge;
    }
  } catch (error) {
    logger.warn(`Liquid Glass unavailable, using vibrancy instead (${String(error)})`);
  }
}

export const liquidGlass = loadBridge();
