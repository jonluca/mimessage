import type { AiMessage } from "../context";
import type { Message, MessagePageOptions, MessagesPage } from "../interfaces";

export interface DividerMessage {
  divider: true;
}

export type TranscriptItem = Message | DividerMessage | AiMessage;

export const MESSAGE_VIRTUAL_INDEX_BASE = 1_000_000;

export const getLocalMessageIndex = (virtualIndex: number, firstItemIndex: number) => virtualIndex - firstItemIndex;

const getStoredMessageKey = (message: Message) => message.message_id ?? message.guid;

export const mergeMessagePages = (pages: MessagesPage[] = [], pageParams: MessagePageOptions[] = []) => {
  const initialPage = pageParams.findIndex((param) => !param.direction);
  const first = pages[initialPage]?.messages[0];
  const initialKey = first && getStoredMessageKey(first);
  const seen = new Set<number | string>();
  const messages: Message[] = [];
  let prependedMessageCount = 0;
  for (const [index, page] of pages.entries()) {
    if (!first && index === initialPage) {
      prependedMessageCount = messages.length;
    }
    for (const message of page.messages) {
      const key = getStoredMessageKey(message);
      if (key === null || seen.has(key)) {
        continue;
      }
      if (key === initialKey) {
        prependedMessageCount = messages.length;
      }
      seen.add(key);
      messages.push(message);
    }
  }
  return { messages, prependedMessageCount };
};

export const getTranscriptItemKey = (index: number, item: TranscriptItem) => {
  if ("divider" in item) {
    return "ai-conversation-divider";
  }
  if ("role" in item) {
    const identity = item.requestId || item.date.getTime();
    return `ai:${identity}:${item.role}:${item.requestId ? "" : index}`;
  }
  return `message:${item.message_id ?? item.guid ?? index}`;
};
