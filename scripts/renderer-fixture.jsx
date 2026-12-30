import "../src/styles/globals.css";
import "../src/styles/messages.css";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SendMessageBox } from "../src/components/chat/SendMessageBox";
import { getExternalHttpUrl, attachmentUrl } from "../src/utils/attachments";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ChatEntry } from "../src/components/chat-list/ChatEntry";
import { ChatList } from "../src/components/chat-list/ChatList";
import { useInitialize, permissionsReady } from "../src/hooks/dataHooks";
import { NativeModal } from "../src/components/NativeModal";
import { SemanticSearchInfo } from "../src/components/chat/OpenAiKey";
import { MessageBubble } from "../src/components/message/MessageBubble";
import { MessageAvatar } from "../src/components/message/Avatar";
import { useMimessage, updatePreferences, selectSearchResult } from "../src/context";
import { register } from "../src/config/registerEventHandlers";
import { SelectedChat } from "../src/components/chat/SelectedChat";
import { getTranscriptItemKey } from "../src/utils/message-pagination";

const check = (condition, message) => {
  if (!condition) {
    throw new Error(message);
  }
};
const rowsRead = new Set();
const messagesRead = new Set();
const chats = Array.from({ length: 20 }, (_, index) => ({
  chat_id: index + 1,
  chat_guid: "chat-" + index,
  handles: [],
  get name() {
    rowsRead.add(index + 1);
    return "Conversation " + (index + 1);
  },
  sameParticipantChatIds: index === 1 ? [2, 200] : [],
  latest_message_date: null,
  latest_message_is_from_me: 1,
  text: "A recent message",
}));
const messages = Array.from({ length: 20 }, (_, index) => ({
  message_id: index + 1,
  guid: "message-" + index,
  date: (index + 1) * 1000000000,
  date_obj: new Date(1700000000000 + index * 1000),
  item_type: 0,
  is_from_me: 1,
  service: "iMessage",
  attachment_id: null,
  is_delivered: 1,
  filename: null,
  mime_type: null,
  get text() {
    messagesRead.add(index + 1);
    return "Message " + (index + 1);
  },
}));
const handleMap = {};
let updateParent;
let updateShowTimes;
let updateLastBoundary;
const Rows = () => {
  // Home and the pinned-conversation strip also observe the selected chat.
  useMimessage((state) => state.chatId);
  const [, setVersion] = React.useState(0);
  const [showTimes, setShowTimes] = React.useState(false);
  const [atNewest, setAtNewest] = React.useState(true);
  updateParent = () => setVersion((value) => value + 1);
  updateShowTimes = setShowTimes;
  updateLastBoundary = setAtNewest;
  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <nav style={{ width: 320, flexShrink: 0, overflow: "auto" }}>
        {chats.map((chat) => (
          <ChatEntry key={chat.chat_id} chat={chat} />
        ))}
      </nav>
      <main style={{ flex: 1, overflow: "auto", padding: 20 }}>
        {messages.map((message, index) => (
          <MessageBubble
            key={message.message_id}
            message={message}
            handleMap={handleMap}
            previousMessage={messages[index - 1] || null}
            showAvatar={false}
            showTimes={showTimes}
            isLastInGroup={index === messages.length - 1}
            isLastInTranscript={atNewest && index === messages.length - 1}
          />
        ))}
      </main>
    </div>
  );
};
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const root = createRoot(document.getElementById("root"));
const flush = async (action) => {
  rowsRead.clear();
  messagesRead.clear();
  flushSync(action);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return { chatRows: rowsRead.size, messageRows: messagesRead.size };
};
async function waitFor(ready, description) {
  const end = performance.now() + 3000;
  while (!ready()) {
    check(performance.now() < end, "Timed out waiting for " + description);
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

function mockIpc(handlers) {
  const calls = [];
  globalThis.ipcRenderer.invoke = async (name, ...args) => {
    calls.push(name);
    check(Object.hasOwn(handlers, name), "Unexpected fixture IPC: " + name);
    return handlers[name](...args);
  };
  return calls;
}

const mount = (client, content) => root.render(<QueryClientProvider client={client}>{content}</QueryClientProvider>);
const unmount = async (client) => {
  await flush(() => root.render(null));
  client.clear();
};

async function checkRows(counts) {
  useMimessage.setState({ chatId: 1 });
  await flush(() => root.render(<Rows />));
  check(document.querySelectorAll("nav .conversation-row").length === 20, "all fixture chats mount");
  check(document.querySelectorAll("main .message-row").length === 20, "all fixture messages mount");
  counts.selection = await flush(() => useMimessage.getState().setChatId(2));
  check(
    document.querySelector("nav [aria-current=page] .conversation-name")?.textContent === "Conversation 2",
    "selection updates",
  );
  counts.aliasSelection = await flush(() => useMimessage.getState().setChatId(200));
  check(
    document.querySelector("nav [aria-current=page] .conversation-name")?.textContent === "Conversation 2",
    "merged conversation remains selected",
  );
  counts.parentUpdate = await flush(updateParent);
  counts.boundaryUpdate = await flush(() => updateLastBoundary(false));
  check(!document.querySelector(".message-delivery-status"), "older pages must not show Delivered");
  await flush(() => updateLastBoundary(true));
  check(
    document.querySelector(".message-delivery-status")?.textContent === "Delivered",
    "newest message receipt returns",
  );
  await flush(() => updateShowTimes(true));
  check(document.querySelectorAll(".message-inline-time").length === 20, "timestamps update every message");
  await flush(() => useMimessage.getState().setFilter("Message"));
  check(document.querySelectorAll("main mark").length === 20, "store updates still highlight memoized messages");
  await flush(() => document.querySelector("main .message-row").click());
  check(
    useMimessage.getState().messageIdToBringToFocus === 1 && useMimessage.getState().filter === null,
    "search-result click still opens its message",
  );
  await flush(() => {
    chats[0] = { ...chats[0], name: "Renamed contact" };
    updateParent();
  });
  check(
    document.querySelector("nav .conversation-name")?.textContent === "Renamed contact",
    "changed chat props refresh the row",
  );
}

function checkLinks(counts) {
  const assetPath = "~/Library/Messages/Attachments/a #1/行%3F?.jpg";
  check(
    new URL(attachmentUrl({ filename: assetPath })).searchParams.get("path") === assetPath,
    "media URL preserves the exact path",
  );
  const previousUrlParser = (value) => {
    if (!value) {
      return null;
    }
    try {
      const url = new URL(value.trim());
      return url.protocol === "http:" || url.protocol === "https:" ? url : null;
    } catch {
      return null;
    }
  };
  for (const value of [
    null,
    "",
    "ordinary message",
    "https://example.com/a",
    " HTTP://example.com ",
    "http:example.com",
    "ht" + String.fromCharCode(10) + "tps://example.com",
    "h" + String.fromCharCode(9) + "ttps://example.com",
    String.fromCharCode(1) + "https://example.com",
    "https://",
    "file:///tmp/a",
    "javascript:alert(1)",
  ]) {
    check(
      getExternalHttpUrl(value)?.href === previousUrlParser(value)?.href,
      "URL behavior remains consistent: " + value,
    );
  }
  const measureUrlParsing = (parse) => {
    const start = performance.now();
    for (let index = 0; index < 10000; index++) {
      parse("A normal message about tomorrow's plans " + index);
    }
    return Math.round((performance.now() - start) * 100) / 100;
  };
  counts.plainTextUrlParsingMs = {
    before: measureUrlParsing(previousUrlParser),
    after: measureUrlParsing(getExternalHttpUrl),
  };
}

async function checkComposer(counts) {
  const ipcCalls = mockIpc({
    getChatList: () => [
      { ...chats[0], handles: [{ ROWID: 1, handle_id: 1, id: "person@example.com" }] },
      {
        ...chats[1],
        handles: [
          { ROWID: 2, handle_id: 2, id: "first@example.com" },
          { ROWID: 3, handle_id: 3, id: "second@example.com" },
        ],
      },
    ],
    contacts: () => [],
    getMessagesPage: () => ({
      messages,
      hasOlder: false,
      hasNewer: false,
      oldestPredecessor: null,
      newestSuccessor: null,
    }),
  });
  const queryClient = newClient();
  await flush(() => {
    useMimessage.setState({ chatId: 1, openAiKey: null });
    mount(queryClient, <SendMessageBox />);
  });
  await waitFor(() => queryClient.getQueryData(["getChatList"]), "composer chats");
  counts.disabledComposerPageRequests = ipcCalls.filter((name) => name === "getMessagesPage").length;
  check(document.querySelector(".composer-key-setup"), "key setup remains available without loading AI history");
  if (!globalThis.fixtureBaseline) {
    check(counts.disabledComposerPageRequests === 0, "disabled AI must not request message history");
  }
  await flush(() => useMimessage.setState({ chatId: 2, openAiKey: "synthetic-fixture-key" }));
  counts.groupComposerPageRequests = ipcCalls.filter((name) => name === "getMessagesPage").length;
  if (!globalThis.fixtureBaseline) {
    check(counts.groupComposerPageRequests === 0, "group AI composer must not request history");
  }
  check(document.querySelector("textarea")?.disabled, "group composer remains disabled");
  await flush(() => useMimessage.setState({ chatId: 1 }));
  await waitFor(() => document.querySelector("textarea:enabled"), "enabled composer");
  check(ipcCalls.filter((name) => name === "getMessagesPage").length > 0, "enabling AI loads context");
  await flush(() => {
    const input = document.querySelector("textarea");
    input.value = "Unfinished composition";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
  });
  check(
    !useMimessage.getState().extendedConversations[1]?.length,
    "confirming IME composition must not submit the draft",
  );
  check(document.querySelector("textarea").value === "Unfinished composition", "IME confirmation preserves the draft");
  const submitPrompt = async (content) => {
    const input = document.querySelector("textarea");
    await flush(() => {
      input.value = content;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    check(typeof globalThis.fixtureAiResolve === "function", "synthetic completion is waiting");
  };
  await submitPrompt("Keep this user prompt");
  const pendingConversation = useMimessage.getState().extendedConversations[1];
  check(
    pendingConversation.length === 2 && pendingConversation[1].pending,
    "submission appends one prompt and one pending response",
  );
  await flush(() => globalThis.fixtureAiResolve({ role: "assistant", content: "A synthetic response" }));
  const completedConversation = useMimessage.getState().extendedConversations[1];
  check(
    completedConversation.length === 2 &&
      completedConversation[0].role === "user" &&
      completedConversation[0].content === "Keep this user prompt",
    "successful completion preserves user prompt",
  );
  check(
    completedConversation[1].role === "assistant" &&
      completedConversation[1].content === "A synthetic response" &&
      !completedConversation[1].pending,
    "successful completion replaces the assistant placeholder",
  );
  check(
    new Set(completedConversation.map(getTranscriptItemKey.bind(null, 0))).size === 2,
    "completed transcript keys remain distinct",
  );
  await submitPrompt("Keep the error prompt too");
  await flush(() => globalThis.fixtureAiReject(new Error("Synthetic completion failure")));
  const erroredConversation = useMimessage.getState().extendedConversations[1];
  check(
    erroredConversation.length === 4 &&
      erroredConversation[2].role === "user" &&
      erroredConversation[2].content === "Keep the error prompt too",
    "failed completion preserves its user prompt",
  );
  check(
    erroredConversation[3].role === "assistant" && erroredConversation[3].errored && !erroredConversation[3].pending,
    "failed completion replaces only its assistant placeholder",
  );
  counts.aiCompletionPromptsPreserved = 2;
  await unmount(queryClient);
}

async function checkThumbnails(counts) {
  let encodes = 0;
  const image = new Uint8Array([0]);
  image.toBase64 = () => {
    encodes++;
    return "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  };
  const contact = { contactThumbnailImage: image, parsedName: "Thumbnail" };
  for (const page of [1, 2]) {
    await flush(() =>
      root.render(messages.map((row) => <MessageAvatar key={page + "-" + row.message_id} contact={contact} />)),
    );
  }
  check(document.querySelectorAll(".native-avatar-image").length === messages.length, "each row renders the thumbnail");
  if (!globalThis.fixtureBaseline) {
    check(encodes === 1, "remounting rows should reuse the same encoded thumbnail");
  }
  counts.thumbnailEncodes = encodes;
}

async function checkSidebar(counts) {
  const compositionChats = [1, 2].map((id) => ({
    chat_id: id,
    chat_guid: "composition-chat-" + id,
    chat_identifier: "person-" + id,
    display_name: "Composition " + id,
    handles: [{ ROWID: id, handle_id: id, id: "person-" + id }],
    latest_message_date: 1000000000000,
    latest_message_is_from_me: 0,
    latest_message_is_read: 0,
    text: "Unread message",
  }));
  const searchResults = Array.from({ length: 205 }, (_, index) => ({
    ...messages[0],
    message_id: index + 1,
    guid: "search-" + index,
    chat_id: 1,
    text: "needle " + (index + 1) + " https://example.com/" + index + " https://maps.google.com/" + index,
    attachmentMessages: [
      {
        attachment_id: index * 2 + 1,
        filename: null,
        transfer_name: "needle-photo-" + index + ".png",
        mime_type: "image/png",
      },
      {
        attachment_id: index * 2 + 2,
        filename: null,
        transfer_name: "needle-document-" + index + ".pdf",
        mime_type: "application/pdf",
      },
    ],
  }));
  let failSearch = false;
  mockIpc({
    getChatList: () => compositionChats,
    contacts: () => [],
    getPinnedConversationIdentifiers: () => ["person-1"],
    showConversationFilterMenu: () => "unread",
    getEarliestMessageDate: () => new Date(2020, 0, 1),
    globalSearch: () => {
      if (failSearch) {
        throw new Error("Synthetic search error");
      }
      return searchResults;
    },
  });
  const client = newClient();
  await flush(() =>
    mount(
      client,
      <div style={{ height: "100vh", display: "flex" }}>
        <ChatList />
      </div>,
    ),
  );
  const rowCount = () => document.querySelectorAll(".conversation-row").length;
  await waitFor(
    () => document.querySelector(".pinned-conversation-name") && rowCount() === 1,
    "pinned and unpinned chats",
  );
  check(
    document.querySelector(".pinned-conversation-name")?.textContent === "Composition 1",
    "the first unread conversation is pinned",
  );
  await flush(() => document.querySelector('[aria-label="Filter conversations"]').click());
  await waitFor(() => rowCount() === 2, "unread pinned and unpinned chats");
  check(!document.querySelector(".pinned-conversation"), "Unread hides the pinned strip");
  await flush(() => useMimessage.getState().setIsInWrapped(true));
  await waitFor(() => rowCount() === 2, "Wrapped includes pinned conversations");
  check(!document.querySelector(".pinned-conversation"), "Wrapped hides the pinned strip");
  counts.pinnedConversationsRemainAvailable = true;

  const waitForMessages = () =>
    waitFor(() => document.querySelector(".sidebar-search-messages [data-search-result]"), "search results");
  await flush(() => useMimessage.setState({ isInWrapped: false, search: "needle", globalSearch: "needle" }));
  await waitForMessages();
  const sections = [
    ["messages", 3],
    ["photos", 9],
    ["links", 6],
    ["locations", 6],
    ["documents", 3],
  ];
  const sectionElement = (section) => document.querySelector(".sidebar-search-" + section);
  const sectionCount = (section) => sectionElement(section).querySelectorAll("[data-search-result]").length;
  const clickPageButton = (section, label) =>
    flush(() => {
      const button = [...sectionElement(section).querySelectorAll("button")].find(
        (candidate) => candidate.textContent.trim() === label,
      );
      check(button && !button.disabled, "the " + label + " page is available for " + section);
      button.click();
    });
  for (const [section, collapsedCount] of sections) {
    check(sectionCount(section) === collapsedCount, section + " starts with a compact preview");
    await clickPageButton(section, "Show More");
    check(sectionCount(section) === 100, section + " expands to a bounded first page");
    await clickPageButton(section, "Next");
    check(sectionCount(section) === 100, section + " has a bounded second page");
    await clickPageButton(section, "Next");
    check(sectionCount(section) === 5, section + " exposes results beyond 200");
    await flush(() => useMimessage.getState().setFilter("unrelated thread filter"));
    await flush(() => [...sectionElement(section).querySelectorAll("[data-search-result]")].at(-1).click());
    check(
      useMimessage.getState().messageIdToBringToFocus === 205,
      section + " final result opens its underlying message",
    );
    check(
      useMimessage.getState().filter === null,
      section + " result navigation reveals the transcript instead of a stale thread filter",
    );
    check(
      [...sectionElement(section).querySelectorAll("button")].find((button) => button.textContent.trim() === "Next")
        .disabled,
      section + " disables Next at the end",
    );
    await clickPageButton(section, "Previous");
    check(sectionCount(section) === 100, section + " can return to the previous page");
  }
  counts.searchSectionsReachAll205Results = sections.length;
  await flush(() => useMimessage.setState({ search: "needle 1", globalSearch: "needle 1" }));
  await waitForMessages();
  check(sectionCount("messages") === 3, "a changed query resets to the compact preview");
  await flush(() => useMimessage.setState({ search: "needle", globalSearch: "needle" }));
  await waitForMessages();
  for (const [section, collapsedCount] of sections) {
    check(sectionCount(section) === collapsedCount, "returning to a prior query resets " + section + " pagination");
  }
  failSearch = true;
  await flush(() => useMimessage.setState({ search: "retry", globalSearch: "retry" }));
  await waitFor(() => document.querySelector(".sidebar-search-error button"), "retry button");
  failSearch = false;
  await flush(() => document.querySelector(".sidebar-search-error button").click());
  await waitForMessages();
  check(sectionCount("messages") === 3, "failed searches can retry the same query");
  const aliases = Array.from({ length: 10 }, (_, index) => ({
    chat_id: index + 1,
    handles: [],
    name: "Match " + index,
    display_name: "Match " + index,
    sameParticipantChatIds: index < 5 ? [1, 2, 3, 4, 5] : [],
  }));
  await flush(() => {
    client.setQueryData(["getChatList"], (old) => ({ ...old, chats: aliases }));
    useMimessage.setState({ search: "Match", globalSearch: "Match" });
  });
  const suggestions = () => [...document.querySelectorAll(".sidebar-search-conversation-name")];
  await waitFor(() => suggestions().length === 4, "four distinct matching conversations");
  check(
    suggestions()
      .map((row) => row.textContent)
      .join(",") === "Match 0,Match 5,Match 6,Match 7",
    "aliases cannot displace distinct search suggestions",
  );
  await unmount(client);
}

async function checkPreferences(counts) {
  const listeners = new Map();
  const updates = [];
  globalThis.ipcRenderer.on = (channel, callback) => {
    check(!listeners.has(channel), "a single listener owns " + channel);
    listeners.set(channel, callback);
    return () => listeners.delete(channel);
  };
  mockIpc({
    getPreferences: () => ({ openAiKey: null, relation: "Friend", useSemanticSearch: false }),
    doesLocalDbCopyExist: () => false,
    updatePreferences(value) {
      if (value.openAiKey === "reject") {
        throw new Error("Secure storage unavailable");
      }
      updates.push(value);
    },
  });
  const unregister = register();
  await flush(() => {});
  listeners.get("preferencesChanged")({ openAiKey: "test-value", useSemanticSearch: true });
  check(
    updates.length === 0 && useMimessage.getState().useSemanticSearch,
    "reading and receiving preferences never rewrites storage",
  );
  const revision = useMimessage.getState().openAiKeyRevision;
  updatePreferences({ openAiKey: "test-value" });
  check(
    updates.length === 0 && useMimessage.getState().openAiKeyRevision === revision,
    "unchanged keys have stable query identity",
  );
  useMimessage.setState({ globalSearch: "previous query" });
  listeners.get("preferencesChanged")({ openAiKey: "replacement" });
  check(!useMimessage.getState().globalSearch, "replacing the key never automatically resubmits a paid query");
  updatePreferences({ openAiKey: null });
  check(updates.length === 1 && !useMimessage.getState().useSemanticSearch, "removing the key disables paid search");
  await flush(() => updatePreferences({ openAiKey: "reject" }));
  check(
    !useMimessage.getState().openAiKey && useMimessage.getState().notice,
    "failed preference writes are rolled back",
  );
  await flush(() => {
    updatePreferences({ openAiKey: "reject" });
    listeners.get("preferencesChanged")({ openAiKey: "newer" });
  });
  check(useMimessage.getState().openAiKey === "newer", "a failed write cannot replace a newer preference");
  await flush(() => root.render(<SemanticSearchInfo />));
  await flush(() => document.querySelector(".semantic-search-info-button").click());
  check(
    useMimessage.getState().notice?.includes("Import Messages") && !document.querySelector(".semantic-search-modal"),
    "index setup waits for the first import",
  );
  await flush(() => root.render(null));
  useMimessage.setState({ filter: "stale", messageIdToBringToFocus: 9, openAiKey: null, notice: null });
  listeners.get("composeNewMessage")();
  check(
    useMimessage.getState().isComposingNewMessage &&
      !useMimessage.getState().filter &&
      !useMimessage.getState().messageIdToBringToFocus,
    "compose resets thread selections",
  );
  unregister();
  check(!listeners.size, "unmount releases IPC handlers");
  counts.preferencesWriteOnce = true;
}

async function checkTranscript(counts) {
  const chatPages = [];
  const threadSearch = [];
  const transcript = Array.from({ length: 200 }, (_, index) => ({
    ...messages[index % messages.length],
    message_id: index + 1,
    guid: String(index + 1),
    text: "Transcript " + (index + 1),
    date: (index + 1) * 1e9,
  }));
  mockIpc({
    showConversationDetailsEditMenu: () => "search",
    searchMessagesForChatId(_ids, query, regex) {
      threadSearch.push({ query, regex });
      return regex ? [transcript[42]] : [];
    },
    getChatList() {
      return ["PERSON@example.com", "+16502530000"].map((id, index) => ({
        chat_id: index + 101,
        handles: [{ ROWID: index + 1, handle_id: index + 1, id }],
      }));
    },
    contacts() {
      return [
        {
          identifier: "fixture",
          firstName: "Shared",
          lastName: "Contact",
          emailAddresses: ["person@example.com"],
          phoneNumbers: ["+1 650 253 0000"],
          contactThumbnailImage: Uint8Array.fromBase64(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          ),
        },
      ];
    },
    getMessagesPage(value, options) {
      chatPages.push({ value, options });
      const offset =
        options.direction === "older" || options.position === "oldest" || options.anchorMessageId ? 0 : 100;
      const cursor = { date: "100000000000", messageId: 100 };
      return {
        messages: transcript.slice(offset, offset + 100),
        olderCursor: offset ? cursor : null,
        newerCursor: offset ? null : cursor,
        hasOlder: !!offset,
        hasNewer: !offset,
        oldestPredecessor: transcript[offset - 1] || null,
        newestSuccessor: transcript[offset + 100] || null,
      };
    },
  });
  const client = newClient();
  // In the app, the selected chat comes from the already-loaded conversation list.
  await flush(() => mount(client, <SendMessageBox />));
  await waitFor(() => client.getQueryData(["getChatList"]), "loaded aliases");
  const row = (id) => document.querySelector('[data-message-id="' + id + '"]');
  const scroller = () => document.querySelector(".message-transcript-list");
  // Slow frames let the initial "at top" notification arrive while Virtuoso
  // is measuring the last row, before it scrolls to the requested position.
  const frame = window.requestAnimationFrame.bind(window);
  try {
    window.requestAnimationFrame = (callback) => frame(() => frame(() => frame(callback)));
    await flush(() => {
      useMimessage.getState().setChatId(101);
      mount(
        client,
        <div style={{ height: "100vh", display: "flex" }}>
          <SelectedChat />
        </div>,
      );
    });
    await waitFor(() => chatPages.length > 1 || (row(200) && scroller()?.scrollTop > 0), "scroll to latest message");
  } finally {
    window.requestAnimationFrame = frame;
  }
  check(
    chatPages.length === 1 && String(chatPages[0].value) === "101,102",
    "aliases request one shared page " + JSON.stringify(chatPages),
  );
  check(row(200) && !row(1), "initial transcript opens at the latest message");
  await waitFor(() => document.querySelector(".native-avatar-image")?.complete, "contact thumbnail");
  check(
    document.querySelector(".thread-contact-name")?.textContent === "Shared Contact",
    "case-insensitive contact matching survives IPC",
  );
  check(
    document.querySelector(".native-avatar-image")?.naturalWidth === 1,
    "thumbnail bytes render without Node globals",
  );
  const loadedPages = () => client.getQueryData(["getMessagesPage", [101, 102], null]).pages;
  const latestPage = loadedPages()[0];
  await flush(() => {
    scroller().scrollTop = 0;
  });
  await waitFor(() => chatPages.length >= 2 && row(101) && !row(1), "prepend preserves the first visible message");
  check(loadedPages()[1] === latestPage, "prepending history keeps the existing page object");
  check(
    chatPages.length === 2 && chatPages[1].options.direction === "older",
    "scrolling to the top loads exactly one previous page",
  );
  await flush(() => selectSearchResult(101, 48));
  await waitFor(() => row(48) && !row(200), "an earlier search result opens in a separate anchored window");
  await flush(() => document.querySelector(".thread-contact").click());
  await flush(() => document.querySelector(".conversation-details-edit").click());
  const filter = document.querySelector(".thread-search-input");
  await flush(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(filter, "43$");
    filter.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await waitFor(() => threadSearch.length, "literal search");
  check(threadSearch[0]?.query === "43$" && !threadSearch[0].regex, "conversation search starts in literal mode");
  await flush(() => document.querySelector(".thread-search-wrap input[type=checkbox]").click());
  await waitFor(
    () => document.querySelector('[aria-label="Conversation search results"] [data-message-id="43"]'),
    "regex result",
  );
  check(threadSearch[1]?.regex && threadSearch[1].query === "43$", "regex search is available for the same query");
  await flush(() =>
    filter.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })),
  );
  check(!useMimessage.getState().filter && !filter.value, "Escape clears just the conversation filter");
  await unmount(client);
  counts.anchoredTranscript = true;
}

async function checkModal() {
  const permissions = { contactsSkipped: true, diskAccessStatus: "authorized", contactsStatus: "denied" };
  check(
    permissionsReady(permissions) && !permissionsReady({ ...permissions, contactsSkipped: false }),
    "skipping contacts allows setup without claiming access",
  );
  check(
    !permissionsReady({ ...permissions, diskAccessStatus: "denied" }),
    "skipping contacts never bypasses disk access",
  );

  let dismissed = false;
  const trigger = document.body.appendChild(document.createElement("button"));
  trigger.focus();
  await flush(() =>
    root.render(
      <NativeModal onClose={() => (dismissed = true)}>
        <dialog open>
          <button id="first">Cancel</button>
          <button autoFocus id="last">
            Save
          </button>
        </dialog>
      </NativeModal>,
    ),
  );
  const key = (key, options = {}) =>
    document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }),
    );
  check(document.activeElement.id === "last", "dialog honors autofocus");
  key("Tab");
  check(document.activeElement.id === "first", "Tab wraps in a dialog");
  key("Tab", { shiftKey: true });
  check(document.activeElement.id === "last", "Shift-Tab wraps in reverse");
  key("Escape", { isComposing: true });
  check(!dismissed, "a composing Escape keeps the modal open");
  key("Escape");
  await flush(() => root.render(null));
  check(dismissed && document.activeElement === trigger, "closing the modal returns focus to the trigger");
  trigger.remove();
}

async function checkStartup(counts) {
  const InitializeFixture = () => {
    useInitialize();
    return null;
  };
  const startupCalls = mockIpc({ initialize: () => true });
  for (let restart = 0; restart < 2; restart++) {
    const client = newClient();
    await flush(() => mount(client, <InitializeFixture />));
    await waitFor(() => client.getQueryData(["initialize"]), "startup");
    await unmount(client);
  }
  check(
    startupCalls.filter((name) => name === "initialize").length === 2,
    "each simulated restart initializes the existing snapshot",
  );
  check(!startupCalls.includes("copyLocalDb"), "startup never replaces an existing imported snapshot");
  counts.startupPreservesExistingSnapshot = true;
}

window.fixtureResult = (async () => {
  const counts = {};
  for (const test of [
    checkRows,
    checkLinks,
    checkComposer,
    checkThumbnails,
    checkSidebar,
    checkPreferences,
    checkTranscript,
    checkModal,
    checkStartup,
  ]) {
    useMimessage.setState(useMimessage.getInitialState());
    await test(counts);
  }
  useMimessage.getState().setChatId(1);
  await flush(() => root.render(<Rows />));
  window.fixtureCleanup = () => root.unmount();
  return counts;
})();
