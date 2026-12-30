import type { IpcMainInvokeEvent, MenuItemConstructorOptions } from "electron";
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from "electron";
import isDev from "electron-is-dev";
import type { Chat, ConversationDetailsAction, ConversationListFilter } from "../../src/interfaces";
import { createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "path";
import * as os from "os";
import { pipeline } from "node:stream/promises";
import { debugLoggingEnabled } from "../constants";
import logger from "../utils/logger";
import { transcript, type ExportFormat } from "../utils/transcript";
import dbWorker from "../workers/database-worker";
import { fileTypeFromFile } from "file-type";
import { isContainedPath, isApplicationUrl, resolveAttachmentPath } from "../utils/routes";
import { parseBuffer as parseBinaryPlist } from "bplist-universal";
import { getConversationExportIds } from "../../src/utils/conversation-export";
import { copyExportAttachment, writeStagedExport } from "../utils/staged-export";

// Reserve room for IDs and inferred file extensions, including non-ASCII names.
const exportName = (requested: string, fallback: string) => {
  const leaf = path.posix
    .basename(requested.replaceAll("\\", "/"))
    .replace(/\p{Cc}/gu, "")
    .trim();
  const name = !leaf || leaf === "." || leaf === ".." ? fallback : leaf;
  return (
    Buffer.from(name)
      .subarray(0, 180)
      .toString()
      .replace(/\uFFFD$/, "") || "attachment"
  );
};

const isTrustedRenderer = (event: IpcMainInvokeEvent) => {
  const frame = event.senderFrame;
  return Boolean(frame && frame === event.sender.mainFrame && isApplicationUrl(frame.url, isDev));
};

export const handleIpcWithEvent = (
  event: string,
  handler: (ipcEvent: IpcMainInvokeEvent, ...args: any[]) => unknown,
) => {
  ipcMain.handle(event, async (ipcEvent, ...args) => {
    if (!isTrustedRenderer(ipcEvent)) {
      logger.warn(`Rejected IPC ${event} from untrusted renderer`);
      throw new Error("Untrusted IPC sender");
    }
    if (!debugLoggingEnabled) {
      return handler(ipcEvent, ...args);
    }
    const start = performance.now();
    try {
      return await handler(ipcEvent, ...args);
    } finally {
      logger.info(`IPC ${event} took ${(performance.now() - start).toFixed(2)}ms`);
    }
  });
};

export const handleIpc = (event: string, handler: (...args: any[]) => unknown) =>
  handleIpcWithEvent(event, (_event, ...args) => handler(...args));

handleIpc("openFileAtFolder", async (filePath: string) => {
  shell.showItemInFolder(await resolveAttachmentPath(filePath));
});

handleIpc("getPinnedConversationIdentifiers", async () => {
  const pinningPath = path.join(os.homedir(), "Library", "Preferences", "com.apple.messages.pinning.plist");
  try {
    const parsed = parseBinaryPlist(await readFile(pinningPath));
    const root = Array.isArray(parsed) ? parsed[0] : null;
    if (!root || typeof root !== "object") {
      return [];
    }
    const pinningData = (root as Record<string, unknown>).pD;
    if (!pinningData || typeof pinningData !== "object") {
      return [];
    }
    const identifiers = (pinningData as Record<string, unknown>).pP;
    if (!Array.isArray(identifiers)) {
      return [];
    }
    return identifiers.filter(
      (identifier): identifier is string => typeof identifier === "string" && identifier.length > 0,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      logger.warn(`Unable to read Messages pinned conversations: ${String(error)}`);
    }
    return [];
  }
});

handleIpc("showEmojiPanel", () => {
  app.showEmojiPanel();
});

handleIpc("showSettings", async () => {
  const { showSettingsWindow } = await import("../window/main-window");
  await showSettingsWindow();
});

handleIpc("setSetupWindowMode", async (active: unknown) => {
  if (typeof active !== "boolean") {
    throw new Error("Invalid setup window state");
  }
  const { setMainWindowSetupMode } = await import("../window/main-window");
  setMainWindowSetupMode(active);
});

const showRendererMenu = <T extends string>(
  event: IpcMainInvokeEvent,
  template: Array<MenuItemConstructorOptions & { value?: T }>,
) =>
  new Promise<T | null>((resolve) => {
    const menu = Menu.buildFromTemplate(
      template.map(({ value, ...item }) => ({
        ...item,
        click: value ? () => resolve(value) : item.click,
      })),
    );
    menu.popup({
      callback: () => resolve(null),
      window: BrowserWindow.fromWebContents(event.sender) || undefined,
    });
  });

const filters = new Set<ConversationListFilter>(["all", "deleted", "spam", "unknown", "unread"]);
handleIpcWithEvent("showConversationFilterMenu", (event, current: ConversationListFilter) => {
  if (!filters.has(current)) {
    throw new Error("Invalid conversation filter");
  }
  return showRendererMenu<ConversationListFilter | "manage">(event, [
    { checked: current === "all", label: "Messages", type: "checkbox", value: "all" },
    { checked: current === "unknown", label: "Unknown Senders", type: "checkbox", value: "unknown" },
    { checked: current === "spam", label: "Spam", type: "checkbox", value: "spam" },
    { checked: current === "deleted", enabled: false, label: "Recently Deleted", type: "checkbox", value: "deleted" },
    { label: "Filter By", enabled: false },
    { checked: current === "unread", label: "Unread", type: "checkbox", value: "unread" },
    { type: "separator" },
    { label: "Manage Filtering", value: "manage" },
  ]);
});

handleIpcWithEvent("showConversationDetailsEditMenu", (event, showTimes: unknown) => {
  if (typeof showTimes !== "boolean") {
    throw new Error("Invalid timestamp state");
  }
  return showRendererMenu<ConversationDetailsAction>(event, [
    { label: "Search Conversation…", value: "search" },
    { checked: showTimes, label: "Show Timestamps", type: "checkbox", value: "timestamps" },
    { type: "separator" },
    { label: "First Message", value: "first" },
    { label: "Latest Message", value: "latest" },
    { type: "separator" },
    { label: "Export Conversation…", value: "export" },
  ]);
});

handleIpcWithEvent("showMessageAppsMenu", (event) =>
  showRendererMenu(event, [
    { enabled: false, label: "Photos" },
    { enabled: false, label: "Stickers" },
    { enabled: false, label: "Polls" },
    { enabled: false, label: "Send Later" },
    { enabled: false, label: "Genmoji" },
    { enabled: false, label: "Image Playground" },
    { enabled: false, label: "#images" },
    { enabled: false, label: "Message Effects" },
  ]),
);

handleIpc(
  "export",
  async (opts: { chat: Chat; includeAttachments: boolean; fullExport: boolean; format: ExportFormat }) => {
    const { chat, fullExport, includeAttachments, format } = opts;

    if (
      !chat ||
      !Number.isFinite(chat.chat_id) ||
      !["txt", "json", "csv"].includes(format) ||
      typeof includeAttachments !== "boolean" ||
      typeof fullExport !== "boolean"
    ) {
      throw new Error("Invalid export request");
    }
    const chatIds = getConversationExportIds(chat);
    const handles = chat.handles || [];
    const contactsInChat = handles.flatMap((handle) => {
      const name = handle.contact?.parsedName;
      return name ? [name] : [];
    });

    const requestedName = chat.display_name || contactsInChat.join(", ") || chat.chat_identifier || "messages";
    const name = exportName(requestedName.replaceAll(/[/:]/g, "-"), "messages");

    const location = await dialog.showSaveDialog({
      defaultPath: `${name}.${format}`,
      filters: [
        { name: "Text", extensions: ["txt"] },
        { name: "JSON", extensions: ["json"] },
        { name: "CSV", extensions: ["csv"] },
      ].filter((l) => l.extensions.includes(format)),
    });
    if (location.canceled || !location.filePath) {
      return false;
    }

    const messages = await dbWorker.worker.getMessagesForChatId(chatIds, format === "json" && fullExport);
    await writeStagedExport(location.filePath, includeAttachments, async ({ filePath, attachmentsPath }) => {
      await pipeline(transcript(messages, handles, format, fullExport), createWriteStream(filePath));
      if (!attachmentsPath) {
        return;
      }
      let attachmentIndex = 0;
      for (const message of messages) {
        for (const file of [message, ...(message.attachmentMessages ?? [])]) {
          const index = attachmentIndex++;
          if (!file.filename) {
            continue;
          }
          let source: string;
          try {
            source = await resolveAttachmentPath(file.filename);
          } catch (error) {
            logger.warn(`Skipping unavailable attachment: ${String(error)}`);
            continue;
          }
          const basename = path.basename(source);
          let filename = exportName(file.transfer_name || basename, basename);
          if (filename.endsWith(".pluginPayloadAttachment")) {
            const extension =
              file.mime_type
                ?.split("/")
                .at(-1)
                ?.toLowerCase()
                .replace(/[^a-z0-9.+-]/g, "") || (await fileTypeFromFile(source))?.ext;
            if (extension) {
              filename = filename.replace(/\.pluginPayloadAttachment$/, `.${extension.slice(0, 20)}`);
            }
          }
          const destination = path.join(
            attachmentsPath,
            `${file.message_id}-${file.attachment_id ?? index}-${filename}`,
          );
          if (!isContainedPath(attachmentsPath, destination)) {
            throw new Error("Invalid attachment export name");
          }
          await copyExportAttachment(source, destination);
        }
      }
    });
    return true;
  },
);
