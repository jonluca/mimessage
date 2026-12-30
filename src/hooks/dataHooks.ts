import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import type { Contact } from "electron-mac-contacts";
import parsePhoneNumber from "libphonenumber-js";
import { useMemo } from "react";
import { useMimessage, type AiMessage } from "../context";
import type {
  Chat,
  ChatList,
  EmbeddingsCreationProgress,
  GlobalSearchResponse,
  Handle,
  MessagePageOptions,
  MessagesPage,
  Permissions,
  SemanticSearchStats,
  SlowWrappedStats,
  ThreadMessageSearch,
  WrappedStats,
} from "../interfaces";
import { mergeMessagePages, type TranscriptItem } from "../utils/message-pagination";

const { ipcRenderer } = global;
const EMPTY_AI_MESSAGES: AiMessage[] = [];
const EMPTY_RESULTS: ChatListAggregate = [];
// A paused keystroke can produce 1,000 hydrated messages. Keep recent
// literal searches for backspacing without retaining each prefix for minutes.
const LITERAL_SEARCH_CACHE_MS = 30_000;

const phoneAliases = (value: string) => {
  const number = parsePhoneNumber(value);
  return number ? [number.number, number.nationalNumber, number.formatNational(), number.formatInternational()] : [];
};

export const participantKey = (handle: Handle) =>
  handle.contact ? `contact:${handle.contact.identifier}` : `handle:${handle.handle_id}`;

const indexChats = (chats: ChatList, contacts: Contact[]) => {
  const addresses = new Map<string, Contact>();
  for (const contact of contacts) {
    contact.parsedName = contact.nickname || `${contact.firstName || ""} ${contact.lastName || ""}`.trim();
    for (const email of contact.emailAddresses || []) {
      addresses.set(email.toLowerCase(), contact);
    }
    for (const phone of contact.phoneNumbers || []) {
      addresses.set(phone, contact);
      for (const alias of phoneAliases(phone)) {
        addresses.set(alias, contact);
      }
    }
  }

  const findContact = (value: string | null) => {
    if (!value || !addresses.size) {
      return null;
    }
    const match = addresses.get(value.toLowerCase());
    if (match || value.includes("@")) {
      return match || null;
    }
    for (const alias of phoneAliases(value)) {
      const contact = addresses.get(alias);
      if (contact) {
        return contact;
      }
    }
    return null;
  };

  const byId = new Map<number, Chat>();
  const handles: Record<number | string, Handle> = {
    0: {
      ROWID: 0,
      id: "You",
      handle_id: 0,
      contact: { parsedName: "You", identifier: "you" },
      uncanonicalized_id: null,
      chat_id: null,
      person_centric_id: null,
      service: "iMessage",
      country: null,
    },
  };
  const singles = new Map<string, Chat[]>();
  for (const chat of chats) {
    if (chat.chat_id !== null) {
      byId.set(chat.chat_id, chat);
    }
    for (const handle of chat.handles) {
      if (handle.ROWID === null) {
        continue;
      }
      const previous = handles[handle.ROWID];
      handle.contact = previous ? previous.contact : findContact(handle.id) || findContact(handle.uncanonicalized_id);
      handles[handle.ROWID] = handle;
    }
    chat.name =
      chat.display_name ||
      chat.handles
        .map((handle) => handle.contact?.parsedName || handle.id)
        .filter(Boolean)
        .join(", ") ||
      chat.chat_identifier ||
      "";
    if (chat.handles.length === 1 && chat.chat_id !== null) {
      const key = participantKey(chat.handles[0]);
      const group = singles.get(key);
      if (group) {
        group.push(chat);
      } else {
        singles.set(key, [chat]);
      }
    }
  }
  for (const group of singles.values()) {
    if (group.length < 2) {
      continue;
    }
    const ids = group.map((chat) => chat.chat_id!).sort((a, b) => a - b);
    for (const chat of group) {
      chat.sameParticipantChatIds = ids;
    }
  }
  return { chats, byId, handles };
};

const emptyChats = indexChats([], []);
// One query owns the IPC responses and their indexes. Consumers never rebuild
// maps or observe an intermediate set of chats without merged participants.
const useChatData = () =>
  useQuery({
    queryKey: ["getChatList"],
    queryFn: async () => {
      const [chats, contacts] = await Promise.all([
        ipcRenderer.invoke("getChatList"),
        ipcRenderer.invoke("contacts").catch(() => {
          useMimessage.setState({ notice: "Couldn’t load contacts. Showing phone numbers and email addresses." });
          return [];
        }),
      ]);
      return indexChats(chats, contacts);
    },
  }).data;

export const useChatList = () => useChatData()?.chats ?? emptyChats.chats;
export const useChatMap = () => useChatData()?.byId ?? emptyChats.byId;
export const useHandleMap = () => useChatData()?.handles ?? emptyChats.handles;
export const useChatById = (id: number | null) => {
  const chats = useChatMap();
  return id === null ? undefined : chats.get(id);
};

export type MessageHistoryOrigin = number | "oldest" | null;
export type ChatListAggregate = TranscriptItem[];

export const useLocalMessagesForChatId = (id: number | null, origin: MessageHistoryOrigin = null) => {
  const aliases = useChatById(id)?.sameParticipantChatIds;
  const chatIds = aliases?.length ? aliases : id;
  const history = useInfiniteQuery<
    MessagesPage,
    Error,
    InfiniteData<MessagesPage, MessagePageOptions>,
    readonly unknown[],
    MessagePageOptions
  >({
    queryKey: ["getMessagesPage", chatIds, origin],
    queryFn: ({ pageParam }) => ipcRenderer.invoke("getMessagesPage", chatIds, pageParam),
    // Infinite queries retain existing page objects. Deep-comparing shifted
    // array positions on prepend would recopy every message we've scrolled past.
    structuralSharing: false,
    initialPageParam: typeof origin === "number" ? { anchorMessageId: origin } : { position: origin ?? "latest" },
    getPreviousPageParam: ({ olderCursor }) => (olderCursor ? { cursor: olderCursor, direction: "older" } : undefined),
    getNextPageParam: ({ newerCursor }) => (newerCursor ? { cursor: newerCursor, direction: "newer" } : undefined),
    enabled: id !== null,
  });
  return { history, chatIds };
};

export const useAiMessagesForChatId = (id: number | null) =>
  useMimessage((state) => (id === null ? EMPTY_AI_MESSAGES : (state.extendedConversations[id] ?? EMPTY_AI_MESSAGES)));

export const useMessagesForChatId = (id: number | null, origin: MessageHistoryOrigin = null) => {
  const aiMessages = useAiMessagesForChatId(id);
  const { history, chatIds } = useLocalMessagesForChatId(id, origin);
  const normalizedFilter = useMimessage((state) => state.filter?.trim() || "");
  const regexSearch = useMimessage((state) => state.regexSearch);
  const search = useQuery<ThreadMessageSearch>({
    queryKey: ["searchMessagesForChatId", chatIds, normalizedFilter, regexSearch],
    queryFn: () => ipcRenderer.invoke("searchMessagesForChatId", chatIds, normalizedFilter, regexSearch, 1_000),
    enabled: id !== null && Boolean(normalizedFilter),
    gcTime: LITERAL_SEARCH_CACHE_MS,
    retry: false,
  });
  const pages = history.data?.pages;
  const pageParams = history.data?.pageParams;
  const { messages, prependedMessageCount } = useMemo(() => mergeMessagePages(pages, pageParams), [pages, pageParams]);
  const visibleAiMessages = pages?.length && !history.hasNextPage ? aiMessages : EMPTY_AI_MESSAGES;
  const historyData = useMemo<ChatListAggregate>(
    () => (visibleAiMessages.length ? [...messages, { divider: true }, ...visibleAiMessages] : messages),
    [messages, visibleAiMessages],
  );

  return {
    visibleAiMessages,
    historyData,
    searchData: search.data ?? EMPTY_RESULTS,
    isSearching: Boolean(normalizedFilter),
    isHistoryLoading: history.isLoading,
    isSearchLoading: search.isLoading,
    isFetchingHistory: history.isFetching,
    isFetchingPreviousPage: history.isFetchingPreviousPage,
    isFetchingNextPage: history.isFetchingNextPage,
    fetchPreviousPage: history.fetchPreviousPage,
    fetchNextPage: history.fetchNextPage,
    hasPreviousPage: history.hasPreviousPage,
    hasNextPage: history.hasNextPage,
    newestSuccessor: pages?.at(-1)?.newestSuccessor ?? null,
    oldestPredecessor: pages?.[0]?.oldestPredecessor ?? null,
    prependedMessageCount,
    historyError: history.error,
    searchError: search.error,
  };
};

export const useDoesLocalDbExist = () =>
  useQuery<boolean>({
    queryKey: ["localDbExists"],
    queryFn: () => ipcRenderer.invoke("doesLocalDbCopyExist"),
  });

export const useGlobalSearch = (query: string, semantic: boolean) => {
  const key = useMimessage((state) => (semantic ? state.openAiKey : null));
  const revision = useMimessage((state) => semantic && state.openAiKeyRevision);
  return useQuery<GlobalSearchResponse>({
    // Never use the API key itself as a query-cache identifier.
    queryKey: ["globalSearch", query, revision],
    queryFn: () =>
      semantic
        ? ipcRenderer.invoke("globalSearch", query, [], [], null, null, key, true)
        : ipcRenderer.invoke("globalSearch", query),
    enabled: Boolean(query && (!semantic || key)),
    gcTime: semantic ? undefined : LITERAL_SEARCH_CACHE_MS,
    retry: false,
  });
};

export const useEarliestMessageDate = () =>
  useQuery<Date>({
    queryKey: ["getEarliestMessageDate"],
    queryFn: () => ipcRenderer.invoke("getEarliestMessageDate"),
  });

type ChatStat = WrappedStats["chatInteractions"]["sent"][number];
const coalesceSameChats = (stats: ChatStat[], chats: Map<number, Chat>) => {
  const groups = new Map<string, ChatStat>();
  for (const { chat_id, message_count } of stats) {
    const chat = chat_id === null ? undefined : chats.get(chat_id);
    const key = chat?.handles.length ? chat.handles.map(participantKey).sort().join("\0") : `chat:${chat_id}`;
    const group = groups.get(key);
    if (group) {
      group.message_count += message_count;
    } else {
      groups.set(key, { chat_id, message_count });
    }
  }
  return [...groups.values()].sort((a, b) => b.message_count - a.message_count);
};

const useWrappedScope = () => {
  const year = useMimessage((state) => state.wrappedYear);
  const chatId = useMimessage((state) => state.chatId);
  const active = useMimessage((state) => state.isInWrapped);
  const data = useChatData();
  const aliases = chatId === null ? undefined : data?.byId.get(chatId)?.sameParticipantChatIds;
  const ids = chatId === null ? null : aliases?.length ? aliases : [chatId];
  return { year, ids, chats: data?.byId, enabled: active && Boolean(data) };
};

export const useWrappedStats = () => {
  const { year, ids, chats, enabled } = useWrappedScope();
  return useQuery<WrappedStats>({
    queryKey: ["calculateWrappedStats", year, ids],
    queryFn: async () => {
      const stats: WrappedStats = await ipcRenderer.invoke("calculateWrappedStats", year, ids);
      for (const interactions of [stats.chatInteractions, stats.lateNightInteractions]) {
        interactions.sent = coalesceSameChats(interactions.sent, chats!);
        interactions.received = coalesceSameChats(interactions.received, chats!);
      }
      return stats;
    },
    enabled,
  });
};

export const useSlowWrappedStats = () => {
  const { year, ids, enabled } = useWrappedScope();
  return useQuery<SlowWrappedStats>({
    queryKey: ["calculateSlowWrappedStats", year, ids],
    queryFn: () => ipcRenderer.invoke("calculateSlowWrappedStats", year, ids),
    enabled,
  });
};

export const permissionsReady = (data?: Permissions) =>
  data?.diskAccessStatus === "authorized" && (data.contactsSkipped || data.contactsStatus === "authorized");
export const useHasAllowedPermissions = () =>
  useQuery<Permissions>({
    queryKey: ["fullDiskAccessPerms"],
    queryFn: () => ipcRenderer.invoke("checkPermissions"),
    refetchInterval: (query) => (permissionsReady(query.state.data) ? false : 1000),
    refetchOnWindowFocus: (query) =>
      query.state.data?.contactsStatus === "authorized" && permissionsReady(query.state.data) ? false : "always",
  });

export const useSemanticSearchStats = (enabled: boolean) =>
  useQuery<SemanticSearchStats>({
    queryKey: ["calculateSemanticSearchStatsEnhanced"],
    queryFn: () => ipcRenderer.invoke("calculateSemanticSearchStatsEnhanced"),
    enabled,
  });

export const useEmbeddingsCreationProgress = (creating: boolean) =>
  useQuery<EmbeddingsCreationProgress>({
    queryKey: ["getEmbeddingsCompleted"],
    queryFn: () => ipcRenderer.invoke("getEmbeddingsCompleted"),
    refetchInterval: (query) => (creating || query.state.data?.status === "running" ? 1000 : false),
    refetchOnMount: "always",
  });

const useSetupAction = (action: string, invalidated: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await ipcRenderer.invoke(action);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [invalidated] }),
  });
};
export const useCopyDbMutation = () => useSetupAction("copyLocalDb", "localDbExists");
export const useSkipContactsCheck = () => useSetupAction("skipContactsCheck", "fullDiskAccessPerms");
export const useRequestAccessMutation = () => useSetupAction("requestPerms", "fullDiskAccessPerms");

// The worker shares an in-flight initialization and reuses an open connection.
export const useInitialize = (enabled = true) =>
  useQuery({
    queryKey: ["initialize"],
    queryFn: async () => {
      await ipcRenderer.invoke("initialize");
      return true;
    },
    retry: false,
    enabled,
  });

export const useCreateSemanticEmbeddings = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ openAiKey }: { openAiKey: string }) => ipcRenderer.invoke("createEmbeddings", { openAiKey }),
    onSuccess: async () => {
      await Promise.all(
        ["calculateSemanticSearchStatsEnhanced", "getEmbeddingsCompleted"].map((key) =>
          queryClient.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
  });
};

export const openFileAtLocation = async (path: string) => {
  try {
    await ipcRenderer.invoke("openFileAtFolder", path);
  } catch {
    useMimessage.setState({ notice: "Couldn’t locate this attachment. Open Messages to download it." });
  }
};
