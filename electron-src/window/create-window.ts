import { BrowserWindow, screen } from "electron";
import Store from "electron-store";
import { devToolsEnabled, mainAppIcon } from "../constants";
import { join } from "path";
import { liquidGlass as bridge } from "../native/liquid-glass";
import logger from "../utils/logger";

function savedBounds(store: Store, options: Electron.BrowserWindowConstructorOptions) {
  const saved = store.get("window-state") as Electron.Rectangle | undefined;
  if (!saved) {
    return;
  }
  const { x, y } = saved;
  const { width, height } = options.resizable === false ? options : saved;
  if (
    !width ||
    !height ||
    ![x, y, width, height].every(Number.isFinite) ||
    width < (options.minWidth ?? 1) ||
    height < (options.minHeight ?? 1)
  ) {
    return;
  }
  const visible = screen
    .getAllDisplays()
    .some(
      ({ bounds }) =>
        x >= bounds.x &&
        y >= bounds.y &&
        x + width <= bounds.x + bounds.width &&
        y + height <= bounds.y + bounds.height,
    );
  return visible ? { x, y, width, height } : undefined;
}

export default function createWindow(windowName: string, options: Electron.BrowserWindowConstructorOptions) {
  const store = new Store({ name: `window-state-${windowName}` });
  const configuredVibrancy = options.vibrancy ?? "sidebar";
  const fallbackVibrancy = configuredVibrancy === "appearance-based" ? "sidebar" : configuredVibrancy;
  const liquidGlass = bridge;
  const rendererArguments = options.webPreferences?.additionalArguments ?? [];
  const win = new BrowserWindow({
    icon: mainAppIcon,
    ...options,
    ...savedBounds(store, options),
    show: options.show ?? false,
    vibrancy: liquidGlass ? undefined : fallbackVibrancy,
    visualEffectState: "followWindow",
    frame: options.frame ?? false,
    transparent: options.transparent ?? true,
    backgroundColor: options.backgroundColor ?? "#00000000",
    hasShadow: true,
    titleBarStyle: options.titleBarStyle ?? "hiddenInset",
    trafficLightPosition: options.trafficLightPosition ?? { x: 20, y: 18 },
    title: options.title ?? "Mimessage",
    webPreferences: {
      ...options.webPreferences,
      allowRunningInsecureContent: false,
      contextIsolation: true,
      devTools: devToolsEnabled,
      nodeIntegration: false,
      additionalArguments: [...rendererArguments, ...(liquidGlass ? ["--mimessage-native-liquid-glass"] : [])],
      preload: join(__dirname, "utils/preload.js"),
      sandbox: true,
      webSecurity: true,
    },
  });

  if (liquidGlass) {
    const attach = (retry: boolean) => {
      if (win.isDestroyed()) {
        return;
      }
      const { attached, reason } = liquidGlass.add(win.getNativeWindowHandle());
      if (attached) {
        win.once("close", () => liquidGlass.remove(win.getNativeWindowHandle()));
      } else if (retry && reason === "window-not-ready") {
        win.once("ready-to-show", () => attach(false));
      } else {
        win.setVibrancy(fallbackVibrancy);
        // Preload adds the glass class on every navigation, including reloads.
        const clearGlass = () => {
          void win.webContents
            .executeJavaScript('document.documentElement.classList.remove("native-liquid-glass")')
            .catch((error) => logger.warn(`Unable to update native glass state: ${String(error)}`));
        };
        win.webContents.on("dom-ready", clearGlass);
        if (win.webContents.getURL()) {
          clearGlass();
        }
        logger.warn(`Using ${fallbackVibrancy} vibrancy for ${windowName} (${reason ?? "attach-failed"})`);
      }
    };
    attach(true);
  }

  win.once("close", () => {
    // A temporary onboarding sheet must not overwrite normal window bounds.
    if (options.resizable === false || win.isResizable()) {
      store.set("window-state", win.getNormalBounds());
    }
  });
  return win;
}
