import React, { useDeferredValue, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useChatList } from "../../hooks/dataHooks";
import type { Chat, ConversationListFilter } from "../../interfaces";
import { useMimessage } from "../../context";
import { SearchBar } from "./SearchBox";
import Fuse from "fuse.js";
import { ConversationFilterButton } from "./ImessageWrapped";
import { CHAT_HEIGHT, ChatEntry, isChatUnread, isSelectedChat } from "./ChatEntry";
import { Virtuoso } from "react-virtuoso";
import { YearSelector } from "../wrapped/YearSelector";
import { SidebarSearchResults } from "../global-search/GlobalSearch";
import { SystemSymbol } from "../SystemSymbol";
import { MessageAvatar } from "../message/Avatar";

const CONVERSATION_LIMIT = 4;
const CHAT_SEARCH_OPTIONS = {
  keys: [
    "display_name",
    "chat_identifier",
    "handles.contact.parsedName",
    "handles.contact.firstName",
    "handles.contact.emailAddresses",
    "handles.contact.phoneNumbers",
    "handles.contact.lastName",
  ],
  shouldSort: true,
  threshold: 0.2,
};

const renderChat = (_index: number, chat: Chat) => <ChatEntry chat={chat} />;
const computeChatKey = (_index: number, chat: Chat) => chat.chat_id ?? chat.chat_guid;

const VirtualizedList = React.memo(function VirtualizedList({
  chats,
  emptyLabel = "No Conversations",
}: {
  chats: Chat[];
  emptyLabel?: string;
}) {
  if (!chats.length) {
    return (
      <div className="conversation-list-empty">
        <span>{emptyLabel}</span>
      </div>
    );
  }
  return (
    <Virtuoso
      increaseViewportBy={{ top: 300, bottom: 600 }}
      className="conversation-list"
      computeItemKey={computeChatKey}
      style={{ height: "100%", minHeight: 0 }}
      data={chats}
      fixedItemHeight={CHAT_HEIGHT}
      itemContent={renderChat}
      overscan={100}
    />
  );
});

const WrappedBackButton = () => {
  const setIsInWrapped = useMimessage((state) => state.setIsInWrapped);
  return (
    <button
      type="button"
      className="toolbar-icon-button messages-filter-button"
      aria-label="Back to Messages"
      title="Back to Messages"
      onClick={() => setIsInWrapped(false)}
    >
      <SystemSymbol name="chevron-left" />
    </button>
  );
};

const NewMessageSidebarRow = () => {
  return (
    <button
      type="button"
      className="conversation-row new-message-conversation-row is-selected"
      aria-current="page"
      onClick={() => document.getElementById("new-message-recipient")?.focus()}
    >
      <span className="conversation-unread-indicator" aria-hidden="true" />
      <span className="conversation-avatar">
        <span className="new-message-avatar" aria-hidden="true">
          <SystemSymbol name="person-fill" />
        </span>
      </span>
      <span className="conversation-copy">
        <span className="conversation-title-line">
          <span className="conversation-name">New Message</span>
        </span>
      </span>
    </button>
  );
};

const deduplicateChats = (chats: Chat[]) => {
  const seenChatIds = new Set<number>();
  const deduplicated: Chat[] = [];
  for (const chat of chats) {
    if (chat.chat_id === null || seenChatIds.has(chat.chat_id)) {
      continue;
    }
    seenChatIds.add(chat.chat_id);
    for (const id of chat.sameParticipantChatIds || []) {
      seenChatIds.add(id);
    }
    deduplicated.push(chat);
  }
  return deduplicated;
};

const normalizeConversationIdentifier = (identifier: string) => identifier.trim().toLocaleLowerCase();

function findPinnedChats(chats: Chat[], identifiers: string[]) {
  if (!identifiers.length) {
    return [];
  }
  const normalized = identifiers.map(normalizeConversationIdentifier);
  const candidates = new Map(normalized.map((key) => [key, [] as Chat[]]));
  // Traverse the list once, preserving recency for repeated identifiers
  // (for example, when a participant is also in a group chat).
  for (const chat of chats) {
    const add = (value: string | null) => {
      if (value) {
        candidates.get(normalizeConversationIdentifier(value))?.push(chat);
      }
    };
    add(chat.chat_identifier);
    add(chat.chat_guid);
    for (const handle of chat.handles) {
      add(handle.id);
    }
  }
  const seen = new Set<Chat>();
  for (const key of normalized) {
    const chat = candidates.get(key)?.find((candidate) => !seen.has(candidate));
    if (chat) {
      seen.add(chat);
    }
  }
  return [...seen];
}

export const ChatList = React.memo(function ChatList() {
  const data = useChatList();
  const search = useMimessage((state) => state.search);
  const chatId = useMimessage((state) => state.chatId);
  const setChatId = useMimessage((state) => state.setChatId);
  const isInWrapped = useMimessage((state) => state.isInWrapped);
  const isComposingNewMessage = useMimessage((state) => state.isComposingNewMessage);
  const [conversationFilter, setConversationFilter] = useState<ConversationListFilter>("all");
  const { data: pinnedIdentifiers } = useQuery<string[]>({
    queryKey: ["pinnedConversations"],
    queryFn: () => global.ipcRenderer.invoke("getPinnedConversationIdentifiers"),
  });
  const searching = Boolean(search && !isInWrapped);
  const allChats = useMemo(() => deduplicateChats(data), [data]);
  const hasUnread = useMemo(() => allChats.some(isChatUnread), [allChats]);
  const searchConversations = useMemo(() => {
    // Build on first use and keep the index across successive searches.
    let fuse: Fuse<Chat> | undefined;
    // Allow enough extra hits for every duplicate, so aliases cannot crowd
    // out distinct conversations from the four visible suggestions.
    const limit = CONVERSATION_LIMIT + data.length - allChats.length;
    return (query: string) => {
      fuse ??= new Fuse(data, CHAT_SEARCH_OPTIONS);
      const hits = fuse.search(query, { limit });
      return deduplicateChats(hits.map((hit) => hit.item)).slice(0, CONVERSATION_LIMIT);
    };
  }, [data, allChats.length]);
  const deferredSearch = useDeferredValue(search);
  const matchingConversations = useMemo(
    () => (deferredSearch ? searchConversations(deferredSearch) : []),
    [searchConversations, deferredSearch],
  );
  const filteredChats = useMemo(() => {
    if (conversationFilter === "unread") {
      return allChats.filter(isChatUnread);
    }
    if (conversationFilter === "unknown") {
      return allChats.filter((chat) => chat.is_filtered === 1);
    }
    if (conversationFilter === "spam") {
      return allChats.filter((chat) => chat.is_blackholed === 1 || chat.latest_message_is_spam === 1);
    }
    if (conversationFilter === "deleted") {
      return [];
    }
    return allChats;
  }, [allChats, conversationFilter]);
  const pinnedChats = useMemo(() => findPinnedChats(allChats, pinnedIdentifiers ?? []), [allChats, pinnedIdentifiers]);
  const pinnedChatIds = useMemo(
    () => new Set(pinnedChats.flatMap((chat) => (chat.chat_id === null ? [] : [chat.chat_id]))),
    [pinnedChats],
  );
  const showPinnedChats = !isComposingNewMessage && !isInWrapped && conversationFilter === "all";
  const visibleChats = useMemo(() => {
    const chats = isInWrapped ? allChats : filteredChats;
    return showPinnedChats ? chats.filter((chat) => !pinnedChatIds.has(chat.chat_id ?? -1)) : chats;
  }, [allChats, filteredChats, isInWrapped, pinnedChatIds, showPinnedChats]);

  const selectConversationFilter = (nextFilter: ConversationListFilter) => {
    if (nextFilter === conversationFilter) {
      return;
    }
    setConversationFilter(nextFilter);
    setChatId(null);
  };

  return (
    <aside className="messages-sidebar">
      <header className="messages-sidebar-toolbar draggable">
        <div className="messages-sidebar-toolbar-spacer" />
        <div className="messages-sidebar-toolbar-actions">
          {isInWrapped ? (
            <WrappedBackButton />
          ) : (
            <ConversationFilterButton
              hasUnread={hasUnread}
              value={conversationFilter}
              onChange={selectConversationFilter}
            />
          )}
        </div>
      </header>
      {!isInWrapped && <SearchBar />}
      {isInWrapped && <YearSelector />}
      <div style={{ position: "relative", display: "flex", flex: "1 1 auto", minHeight: 0 }}>
        <nav
          className="recent-conversations"
          aria-hidden={searching || undefined}
          aria-label="Conversations"
          style={{
            position: "absolute",
            inset: 0,
            visibility: searching ? "hidden" : "visible",
            pointerEvents: searching ? "none" : "auto",
          }}
        >
          {isComposingNewMessage && !isInWrapped ? <NewMessageSidebarRow /> : null}
          {showPinnedChats && pinnedChats.length ? (
            <section className="pinned-conversations" aria-label="Pinned conversations">
              <div className="pinned-conversations-strip">
                {pinnedChats.map((chat) => {
                  const isSelected = isSelectedChat(chat, chatId);
                  const contact = chat.handles.length === 1 ? chat.handles[0]?.contact : null;
                  return (
                    <button
                      type="button"
                      className={`pinned-conversation${isSelected ? " is-selected" : ""}${isChatUnread(chat) ? " is-unread" : ""}`}
                      key={chat.chat_id}
                      aria-current={isSelected ? "page" : undefined}
                      onClick={() => setChatId(chat.chat_id)}
                    >
                      {chat.text ? <span className="pinned-conversation-preview">{chat.text}</span> : null}
                      <span className="pinned-conversation-avatar">
                        <MessageAvatar contact={contact} fallback={chat.name} size={48} />
                        <span className="pinned-conversation-unread-indicator" aria-hidden="true" />
                      </span>
                      <span className="pinned-conversation-name">{chat.name}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          ) : null}
          <VirtualizedList
            chats={visibleChats}
            emptyLabel={
              conversationFilter === "spam"
                ? "No Spam"
                : conversationFilter === "deleted"
                  ? "No Recently Deleted Messages"
                  : "No Conversations"
            }
          />
        </nav>
        {searching ? (
          <div style={{ position: "absolute", inset: 0, display: "flex" }}>
            <SidebarSearchResults conversations={deferredSearch === search ? matchingConversations : []} />
          </div>
        ) : null}
      </div>
    </aside>
  );
});
