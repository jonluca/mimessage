import { useMemo, useRef, useState } from "react";
import { useMimessage } from "../../context";
import { useChatList } from "../../hooks/dataHooks";
import type { Chat } from "../../interfaces";
import { MessageAvatar } from "../message/Avatar";
import { SystemSymbol } from "../SystemSymbol";

const chatSearchText = (chat: Chat) =>
  [
    chat.name,
    chat.chat_identifier,
    ...chat.handles.flatMap((handle) => [
      handle.id,
      handle.contact?.parsedName,
      ...(handle.contact?.emailAddresses || []),
      ...(handle.contact?.phoneNumbers || []),
    ]),
  ]
    .filter(Boolean)
    .join(" ")
    .toLocaleLowerCase();

export const NewMessage = () => {
  const chats = useChatList();
  const [recipient, setRecipient] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const setChatId = useMimessage((state) => state.setChatId);
  const normalizedRecipient = recipient.trim().toLocaleLowerCase();
  const suggestions = useMemo(() => {
    if (!normalizedRecipient) {
      return [];
    }
    const seen = new Set<number>();
    const matches: Chat[] = [];
    for (const chat of chats) {
      if (chat.chat_id === null || seen.has(chat.chat_id) || !chatSearchText(chat).includes(normalizedRecipient)) {
        continue;
      }
      matches.push(chat);
      if (matches.length === 8) {
        break;
      }
      seen.add(chat.chat_id);
      for (const id of chat.sameParticipantChatIds || []) {
        seen.add(id);
      }
    }
    return matches;
  }, [chats, normalizedRecipient]);

  return (
    <main className="conversation-pane new-message-pane" aria-label="New Message">
      <header className="new-message-recipient-header draggable">
        <label htmlFor="new-message-recipient">To:</label>
        <input
          ref={inputRef}
          autoFocus
          id="new-message-recipient"
          value={recipient}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setRecipient(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) {
              return;
            }
            if (event.key === "ArrowDown" && suggestions.length) {
              event.preventDefault();
              document.querySelector<HTMLElement>(".new-message-suggestion")?.focus();
            }
            if (event.key === "Enter" && suggestions[0]) {
              event.preventDefault();
              setChatId(suggestions[0].chat_id);
            }
          }}
        />
        <button
          type="button"
          className="new-message-add-contact"
          aria-label="Choose an existing conversation"
          title="Choose an existing conversation"
          onClick={() => inputRef.current?.focus()}
        >
          <SystemSymbol name="plus-circle-fill" />
        </button>
      </header>

      {normalizedRecipient && suggestions.length ? (
        <ul className="new-message-suggestions" aria-label="Recipient suggestions">
          {suggestions.map((chat) => {
            const singleContact = chat.handles.length === 1 ? chat.handles[0]?.contact : null;
            return (
              <li key={chat.chat_id}>
                <button type="button" className="new-message-suggestion" onClick={() => setChatId(chat.chat_id)}>
                  <MessageAvatar contact={singleContact} fallback={chat.name || "?"} size={30} />
                  <span>
                    <strong>{chat.name || "Unknown"}</strong>
                    <small>{chat.chat_identifier || chat.handles[0]?.id || "Existing conversation"}</small>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      <div className="new-message-blank" aria-hidden="true" />
      <footer className="message-composer new-message-composer" aria-label="Message composer">
        <button
          type="button"
          className="composer-add-button"
          aria-label="Apps"
          aria-haspopup="menu"
          onClick={() => void global.ipcRenderer.invoke("showMessageAppsMenu")}
        >
          <SystemSymbol name="plus" />
        </button>
        <div className="message-composer-field is-disabled">
          <textarea className="message-composer-input" disabled aria-label="Message" rows={1} placeholder="iMessage" />
          <span className="new-message-audio-icon" aria-hidden="true">
            <SystemSymbol name="waveform" />
          </span>
        </div>
        <button
          type="button"
          className="message-composer-emoji-icon"
          aria-label="Show emoji and symbols"
          onClick={() => void global.ipcRenderer.invoke("showEmojiPanel")}
        >
          <SystemSymbol name="face-smiling" />
        </button>
      </footer>
    </main>
  );
};
