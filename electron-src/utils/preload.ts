import { contextBridge, ipcRenderer } from "electron";

if (process.argv.includes("--mimessage-native-liquid-glass")) {
  const markNativeLiquidGlass = () => {
    if (!document.documentElement) {
      return false;
    }
    document.documentElement.classList.add("native-liquid-glass");
    return true;
  };
  if (!markNativeLiquidGlass()) {
    window.addEventListener("DOMContentLoaded", markNativeLiquidGlass, { once: true });
  }
}

const INVOKE_CHANNELS = new Set([
  "calculateSemanticSearchStatsEnhanced",
  "calculateSlowWrappedStats",
  "calculateWrappedStats",
  "getPreferences",
  "updatePreferences",
  "checkPermissions",
  "contacts",
  "copyLocalDb",
  "createEmbeddings",
  "doesLocalDbCopyExist",
  "export",
  "getChatList",
  "getEarliestMessageDate",
  "getEmbeddingsCompleted",
  "getPinnedConversationIdentifiers",
  "getMessagesPage",
  "globalSearch",
  "initialize",
  "openFileAtFolder",
  "openPrivacySettings",
  "requestPerms",
  "searchMessagesForChatId",
  "setSetupWindowMode",
  "skipContactsCheck",
  "showEmojiPanel",
  "showConversationDetailsEditMenu",
  "showConversationFilterMenu",
  "showMessageAppsMenu",
  "showSettings",
]);
interface RendererIpc {
  invoke: (channel: string, ...args: unknown[]) => Promise<any>;
  on: (channel: string, listener: (...args: unknown[]) => void) => () => void;
}

declare global {
  var ipcRenderer: RendererIpc;
}

const assertInvokeChannel = (channel: string) => {
  if (!INVOKE_CHANNELS.has(channel)) {
    throw new Error(`Unsupported IPC channel: ${channel}`);
  }
};

contextBridge.exposeInMainWorld("ipcRenderer", {
  invoke(channel: string, ...args: unknown[]) {
    assertInvokeChannel(channel);
    return ipcRenderer.invoke(channel, ...args);
  },
  on(channel: string, listener: (...args: unknown[]) => void) {
    if (channel !== "composeNewMessage" && channel !== "openWrapped" && channel !== "preferencesChanged") {
      throw new Error(`Unsupported IPC event: ${channel}`);
    }
    const handler = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => listener(...args);
    ipcRenderer.on(channel, handler);
    return () => {
      ipcRenderer.off(channel, handler);
    };
  },
} satisfies RendererIpc);
