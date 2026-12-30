import ElectronStore from "electron-store";
import { BrowserWindow, safeStorage } from "electron";
import isDev from "electron-is-dev";
import type { PreferencePatch, Preferences } from "../src/utils/preferences";
import { handleIpc, handleIpcWithEvent } from "./ipc/ipc";
import { isApplicationUrl } from "./utils/routes";
import logger from "./utils/logger";
const store = new ElectronStore();
const SKIP_CONTACTS_PERMS_CHECK = "skipContactsPermsCheck";
export const shouldSkipContactsCheck = () => !!store.get(SKIP_CONTACTS_PERMS_CHECK);
export const setSkipContactsPermsCheck = () => store.set(SKIP_CONTACTS_PERMS_CHECK, true);
export const clearSkipContactsPermsCheck = () => store.delete(SKIP_CONTACTS_PERMS_CHECK);

const ENCRYPTED_VALUE_PREFIX = "safe-storage:v1:";

const encryptOpenAiKey = (value: string) => {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("Secure API key storage is unavailable");
  }
  return `${ENCRYPTED_VALUE_PREFIX}${safeStorage.encryptString(value).toString("base64")}`;
};

const readOpenAiKey = () => {
  const stored = store.get("openai-key");
  if (typeof stored !== "string" || !stored) {
    return null;
  }
  if (stored.startsWith(ENCRYPTED_VALUE_PREFIX)) {
    if (!safeStorage.isEncryptionAvailable()) {
      logger.warn("Secure API key storage is unavailable");
      return null;
    }
    try {
      return safeStorage.decryptString(Buffer.from(stored.slice(ENCRYPTED_VALUE_PREFIX.length), "base64"));
    } catch (error) {
      logger.error(`Unable to decrypt the saved OpenAI key: ${String(error)}`);
      return null;
    }
  }

  // Migrate keys saved by older releases from plaintext ElectronStore data.
  if (safeStorage.isEncryptionAvailable()) {
    store.set("openai-key", encryptOpenAiKey(stored));
  }
  return stored;
};

handleIpc("getPreferences", (): Preferences => {
  const openAiKey = readOpenAiKey()?.trim() || null;
  const relation = store.get("ai-relation");
  const instructions = store.get("ai-persona-instructions");
  return {
    openAiKey,
    useSemanticSearch: Boolean(openAiKey) && store.get("semanticSearch") === true,
    relation: typeof relation === "string" && relation ? relation : "Friend",
    aiPersonaInstructions: typeof instructions === "string" ? instructions : "",
  };
});

handleIpcWithEvent("updatePreferences", (event, patch: PreferencePatch) => {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new Error("Invalid preferences update");
  }

  // Validate the entire update before writing anything or notifying other windows.
  const values = store.store;
  for (const [key, value] of Object.entries(patch)) {
    if (key === "openAiKey" && (value === null || (typeof value === "string" && value.length <= 500))) {
      patch.openAiKey = value?.trim() || null;
      if (patch.openAiKey) {
        values["openai-key"] = encryptOpenAiKey(patch.openAiKey);
      }
    } else if (key === "relation" && typeof value === "string" && value.length <= 64) {
      values["ai-relation"] = value;
    } else if (key === "aiPersonaInstructions" && typeof value === "string" && value.length <= 2_000) {
      values["ai-persona-instructions"] = value;
    } else if (key === "useSemanticSearch" && typeof value === "boolean") {
      values.semanticSearch = value;
    } else {
      throw new Error("Invalid preference");
    }
  }
  if (patch.openAiKey === null) {
    patch.useSemanticSearch = false;
    values.semanticSearch = false;
    delete values["openai-key"];
  }
  store.store = values;

  for (const window of BrowserWindow.getAllWindows()) {
    if (
      !window.isDestroyed() &&
      window.webContents !== event.sender &&
      isApplicationUrl(window.webContents.getURL(), isDev)
    ) {
      window.webContents.send("preferencesChanged", patch);
    }
  }
});
