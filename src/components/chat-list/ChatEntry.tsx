import type { Chat } from "../../interfaces";
import { useMimessage } from "../../context";
import { MessageAvatar } from "../message/Avatar";
import React from "react";
import { fromAppleDate } from "../../../electron-src/data/message-utils";
import dayjs from "dayjs";

export const CHAT_HEIGHT = 82;

export const isChatUnread = (chat: Chat) => {
  const latestMessageDate = chat.latest_message_date;
  const lastReadMessageDate = chat.last_read_message_timestamp ?? 0;
  const latestMessageIsRead = chat.latest_message_is_read;
  return (
    chat.latest_message_is_from_me === 0 &&
    (latestMessageIsRead === 0 ||
      (latestMessageIsRead === null &&
        typeof latestMessageDate === "number" &&
        Number.isFinite(latestMessageDate) &&
        latestMessageDate > lastReadMessageDate))
  );
};

const conversationTimeFormatter = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const conversationWeekdayFormatter = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const conversationDateFormatter = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "numeric",
  year: "2-digit",
});

const formatConversationDate = (timestamp: number) => {
  const date = fromAppleDate(timestamp);
  if (!Number.isFinite(date.getTime())) {
    return "";
  }
  const now = dayjs();
  const target = dayjs(date);
  if (target.isSame(now, "day")) {
    return conversationTimeFormatter.format(date);
  }
  if (target.isSame(now.subtract(1, "day"), "day")) {
    return "Yesterday";
  }
  if (now.diff(target, "day") < 7) {
    return conversationWeekdayFormatter.format(date);
  }
  return conversationDateFormatter.format(date);
};

export const isSelectedChat = (chat: Chat, id: number | null) =>
  id !== null && (id === chat.chat_id || Boolean(chat.sameParticipantChatIds?.includes(id)));

export const ChatEntry = React.memo(function ChatEntry({ chat }: { chat: Chat }) {
  const isSelected = useMimessage((state) => isSelectedChat(chat, state.chatId));
  const isInWrapped = useMimessage((state) => state.isInWrapped);
  const { name, text, handles, latest_message_date: date } = chat;

  return (
    <button
      type="button"
      className={`conversation-row${isSelected ? " is-selected" : ""}${isChatUnread(chat) ? " is-unread" : ""}`}
      style={{ width: "calc(100% - 16px)", height: CHAT_HEIGHT }}
      aria-current={isSelected ? "page" : undefined}
      onClick={() => {
        if (!isSelected) {
          useMimessage.getState().setChatId(chat.chat_id);
        }
      }}
    >
      <span className="conversation-unread-indicator" aria-hidden="true" />
      <span className="conversation-avatar">
        <MessageAvatar contact={handles.length === 1 ? handles[0].contact : null} fallback={name} size={52} />
      </span>
      <span className="conversation-copy">
        <span className="conversation-title-line">
          <span className="conversation-name">{name}</span>
          {date != null ? <span className="conversation-date">{formatConversationDate(date)}</span> : null}
          {isInWrapped && (
            <span className="conversation-wrapped-mark" aria-label="Included in Wrapped">
              ✦
            </span>
          )}
        </span>
        {text && <span className="conversation-preview">{text}</span>}
      </span>
    </button>
  );
});
