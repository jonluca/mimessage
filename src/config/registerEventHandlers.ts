import { applyPreferences, composeNewMessage, useMimessage } from "../context";
import type { PreferencePatch } from "../utils/preferences";

export const register = () => {
  let active = true;
  const unsubscribe = [
    global.ipcRenderer.on("composeNewMessage", composeNewMessage),
    global.ipcRenderer.on("openWrapped", () => useMimessage.getState().setIsInWrapped(true)),
    global.ipcRenderer.on("preferencesChanged", (patch) => applyPreferences(patch as PreferencePatch)),
  ];
  void global.ipcRenderer
    .invoke("getPreferences")
    .then((preferences) => {
      if (active) {
        applyPreferences(preferences);
      }
    })
    .catch(() => {
      if (active) {
        useMimessage.setState({ notice: "Couldn’t load your preferences." });
      }
    });
  return () => {
    active = false;
    unsubscribe.forEach((remove) => remove());
  };
};
