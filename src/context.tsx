import { create } from "zustand";
import type { Message } from "./interfaces";
import type { PreferencePatch, Preferences } from "./utils/preferences";

export interface AiMessage {
  content: string;
  date: Date;
  errored?: true;
  pending?: boolean;
  requestId?: string;
  role: "assistant" | "user";
}

export const WRAPPED_ALL_TIME_YEAR = 0;

interface AppContext extends Preferences {
  chatId: number | null;
  setChatId: (chatId: number | null) => void;
  isComposingNewMessage: boolean;
  highlightedMessage: Message | null;
  setHighlightedMessage: (message: Message | null) => void;
  notice: string | null;
  openAiKeyRevision: number;
  extendedConversations: Record<number, AiMessage[]>;
  updateConversation: (chatId: number, updater: (current: AiMessage[]) => AiMessage[]) => void;
  isInWrapped: boolean;
  setIsInWrapped: (isInWrapped: boolean) => void;
  wrappedYear: number;
  setWrappedYear: (year: number) => void;
  search: string | null;
  globalSearch: string | null;
  selectedSearchMessageId: number | null;
  messageIdToBringToFocus: number | null;
  setMessageIdToBringToFocus: (id: number | null) => void;
  filter: string | null;
  setFilter: (filter: string | null) => void;
  regexSearch: boolean;
}

const clearedThread = {
  filter: null,
  highlightedMessage: null,
  regexSearch: false,
  isComposingNewMessage: false,
};

const clearedSelection = {
  ...clearedThread,
  chatId: null,
  globalSearch: null,
  messageIdToBringToFocus: null,
  search: null,
  selectedSearchMessageId: null,
};

export const useMimessage = create<AppContext>((set) => ({
  ...clearedSelection,
  notice: null,
  useSemanticSearch: false,
  aiPersonaInstructions: "",
  relation: "Friend",
  openAiKey: null,
  openAiKeyRevision: 0,
  isInWrapped: false,
  wrappedYear: WRAPPED_ALL_TIME_YEAR,
  setHighlightedMessage: (highlightedMessage) => set({ highlightedMessage }),
  setChatId: (chatId) => set({ ...clearedSelection, chatId }),
  setIsInWrapped: (isInWrapped) => set(isInWrapped ? { ...clearedSelection, isInWrapped } : { isInWrapped }),
  setWrappedYear: (wrappedYear) => set({ wrappedYear }),
  setFilter: (filter) => set({ filter }),
  setMessageIdToBringToFocus: (messageIdToBringToFocus) => set({ messageIdToBringToFocus }),
  extendedConversations: {},
  updateConversation: (chatId, updater) =>
    set(({ extendedConversations }) => ({
      extendedConversations: {
        ...extendedConversations,
        [chatId]: updater(extendedConversations[chatId] || []),
      },
    })),
}));

export const composeNewMessage = () =>
  useMimessage.setState({
    ...clearedSelection,
    isInWrapped: false,
    isComposingNewMessage: true,
  });

export const selectSearchResult = (chatId: number, messageId: number | null = null) =>
  useMimessage.setState({
    ...clearedThread,
    chatId,
    selectedSearchMessageId: messageId,
    messageIdToBringToFocus: messageId,
  });

// Applying a saved or broadcast preference must never write it back to disk.
export const applyPreferences = (patch: PreferencePatch) =>
  useMimessage.setState((state) => {
    const keyChanged = patch.openAiKey !== undefined && patch.openAiKey !== state.openAiKey;
    const semantic = (patch.useSemanticSearch ?? state.useSemanticSearch) && patch.openAiKey !== null;
    return {
      ...patch,
      useSemanticSearch: semantic,
      openAiKeyRevision: state.openAiKeyRevision + Number(keyChanged),
      // A paid query always requires an explicit submit with the current key.
      ...(semantic && (keyChanged || !state.useSemanticSearch) ? { globalSearch: null } : {}),
    };
  });

export const updatePreferences = (patch: PreferencePatch) => {
  const before = useMimessage.getState();
  const keys = Object.keys(patch) as (keyof Preferences)[];
  if (keys.every((key) => patch[key] === before[key])) {
    return;
  }
  applyPreferences(patch);
  void global.ipcRenderer.invoke("updatePreferences", patch).catch(() => {
    // Roll back only fields that still hold this failed edit. A later change
    // or a broadcast from the other window must take precedence.
    const current = useMimessage.getState();
    const unchanged = keys.filter((key) => current[key] === patch[key]);
    if (unchanged.length) {
      const restore: PreferencePatch = Object.fromEntries(unchanged.map((key) => [key, before[key]]));
      if (patch.openAiKey === null && current.openAiKey === null) {
        restore.useSemanticSearch = before.useSemanticSearch;
      }
      applyPreferences(restore);
    }
    useMimessage.setState({ notice: "Couldn’t save your preferences. Check access to secure storage and try again." });
  });
};
