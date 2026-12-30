import type { SQLDatabase } from "../../electron-src/data/database";

export type { MessagePageOptions, MessagePageBoundaryContext } from "../../electron-src/data/database";
export type { EmbeddingsCreationProgress } from "../../electron-src/semantic-search/semantic-search";
export type ConversationListFilter = "all" | "deleted" | "spam" | "unknown" | "unread";
export type ConversationDetailsAction = "export" | "first" | "latest" | "search" | "timestamps";

export type PermissionStatus = "authorized" | "denied" | "not determined" | "restricted" | "unknown";

export interface Permissions {
  contactsStatus: PermissionStatus;
  contactsSkipped: boolean;
  diskAccessStatus: PermissionStatus;
}

export type ChatList = NonNullable<Awaited<ReturnType<SQLDatabase["getChatList"]>>>;
export type WrappedStats = NonNullable<Awaited<ReturnType<SQLDatabase["calculateWrappedStats"]>>>;
export type WrappedChartStats = WrappedStats["chartStats"];
export type SlowWrappedStats = NonNullable<Awaited<ReturnType<SQLDatabase["calculateSlowWrappedStats"]>>>;
export type MessagesForChat = NonNullable<Awaited<ReturnType<SQLDatabase["getMessagesForChatId"]>>>;
export type MessagesPage = Awaited<ReturnType<SQLDatabase["getMessagesPage"]>>;
export type ThreadMessageSearch = Awaited<ReturnType<SQLDatabase["searchMessagesForChatId"]>>;
export type GlobalSearchResponse = NonNullable<Awaited<ReturnType<SQLDatabase["fullTextMessageSearchWithGuids"]>>>;
export type SemanticSearchStats = NonNullable<Awaited<ReturnType<SQLDatabase["calculateSemanticSearchStats"]>>> & {
  completedAlready?: number;
};
export type GlobalSearchResult = GlobalSearchResponse[number];
export type Message = MessagesForChat[number];
export type Chat = ChatList[number];
export type Handle = ChatList[number]["handles"][number];
