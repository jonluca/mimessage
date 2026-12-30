import type { InferResult } from "kysely";
import { sql } from "kysely";
import type { Database } from "better-sqlite3";
import type { DB as MessagesDatabase } from "../../_generated/types";
import type { Contact } from "electron-mac-contacts";
import { getTextFromBuffer, parseRichLinkMetadata, stripMessagePlaceholders } from "../utils/buffer";
import {
  addMissingMessageColumns,
  fromAppleDate,
  NULL_MESSAGE_DATE_SQL,
  toAppleDate,
  yearRange,
} from "./message-utils";
import { WRAPPED_MONTH_LABELS } from "../../src/utils/wrapped-chart-labels";
import { appMessagesDbCopy } from "../utils/constants";
import { getStatsForText } from "../semantic-search/semantic-search-stats";
import { isSignificantWord } from "../utils/text";
import { BaseDatabase } from "./base-database";
import logger from "../utils/logger";
import { MessageTextIndex } from "./text-index";
import type { FilteredMessageTextScope, TextSearchFilters } from "./text-index";

type JoinedMessageType = InferResult<ReturnType<SQLDatabase["getJoinedMessageQuery"]>>[number];
export type MessagePageBoundaryContext = Pick<
  JoinedMessageType,
  "date" | "handle_id" | "is_from_me" | "item_type" | "message_id" | "service"
>;
export interface MessagePageCursor {
  /** Exact Messages timestamp encoded as a decimal string to preserve its 64-bit value over IPC. */
  date: string;
  messageId: number;
}

export interface MessagePageOptions {
  anchorMessageId?: number;
  cursor?: MessagePageCursor | null;
  direction?: "newer" | "older";
  limit?: number;
  position?: "latest" | "oldest";
}

interface MessagePageKey {
  cursor_date: string;
  message_id: number;
}

const DEFAULT_MESSAGE_PAGE_SIZE = 100;
export const MAX_MESSAGE_PAGE_SIZE = 200;
const DEFAULT_THREAD_SEARCH_RESULT_LIMIT = 200;
export const MAX_THREAD_SEARCH_RESULT_LIMIT = 1_000;
const MAX_THREAD_SEARCH_QUERY_LENGTH = 1_000;
const MIN_SQLITE_INTEGER = -9_223_372_036_854_775_808n;
const MAX_SQLITE_INTEGER = 9_223_372_036_854_775_807n;
const MESSAGE_DATE = sql`COALESCE(message.date, ${sql.raw(NULL_MESSAGE_DATE_SQL)})`;
const TAPBACK_ADD_TYPE_MIN = 2_000;
const TAPBACK_ADD_TYPE_MAX = 2_005;
const TAPBACK_REMOVE_TYPE_MIN = 3_000;
const TAPBACK_REMOVE_TYPE_MAX = 3_005;
// Apple stores bare GUIDs and references to a part of a message. Keep the
// SQL identical in the index definition and the query, including type bounds.
const TAPBACK_TARGET_SQL = `CASE
  WHEN associated_message_guid LIKE 'bp:%' THEN SUBSTR(associated_message_guid, 4)
  WHEN associated_message_guid LIKE 'p:%/%'
    THEN SUBSTR(associated_message_guid, INSTR(associated_message_guid, '/') + 1)
  ELSE associated_message_guid END`;
const TAPBACK_TYPES_SQL = `(associated_message_type BETWEEN ${TAPBACK_ADD_TYPE_MIN} AND ${TAPBACK_ADD_TYPE_MAX}
  OR associated_message_type BETWEEN ${TAPBACK_REMOVE_TYPE_MIN} AND ${TAPBACK_REMOVE_TYPE_MAX})`;
const MAX_SEARCH_MESSAGES = 10_000;
// A single bound value also works for exports with more GUIDs than SQLite parameters.
const guidList = (guids: string[]) => sql<string>`(SELECT value FROM json_each(${JSON.stringify(guids)}))`;
const EXCLUDE_TAPBACKS = sql<boolean>`COALESCE(message.associated_message_type, 0) NOT BETWEEN ${TAPBACK_ADD_TYPE_MIN} AND ${TAPBACK_REMOVE_TYPE_MAX}`;
const LOCAL_SECONDS = sql`message.date / 1000000000 + 978307200`;
const WRAPPED_WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export interface MessageTapback {
  handle_id: number | null;
  is_from_me: boolean;
  reaction_guid: string;
  type: number;
}

export interface MessageReplyOrigin {
  attachmentLabel: string | null;
  guid: string;
  handle_id: number | null;
  is_from_me: boolean;
  message_id: number | null;
  text: string | null;
}

interface TransportMessage {
  attachmentMessages?: TransportMessage[];
  attributedBody?: unknown;
  payload_data?: unknown;
}

interface EnhancedMessage extends JoinedMessageType {
  attachmentMessages?: EnhancedMessage[];
  date_obj?: Date;
  date_obj_delivered?: Date;
  date_obj_read?: Date;
  link_metadata?: NonNullable<ReturnType<typeof parseRichLinkMetadata>>;
  reply_origin?: MessageReplyOrigin;
  tapbacks?: MessageTapback[];
}

export class SQLDatabase extends BaseDatabase<MessagesDatabase> {
  private textIndex: MessageTextIndex | undefined;
  private supportsTapbackAssociations = false;
  private hasTapbackIndex = false;
  private readonly matchingChatDates = new Map<number, boolean>();
  private staleChatDates?: Set<number>;

  constructor(name: string, path: string) {
    super(name, path, undefined, { fileMustExist: true });
  }

  protected override onInitialized(sqliteDb: Database): void {
    addMissingMessageColumns(sqliteDb);
    const columns = sqliteDb.prepare<[string], string>("SELECT lower(name) FROM pragma_table_info(?, 'main')").pluck();
    const messageColumns = new Set(columns.all("message"));
    this.supportsTapbackAssociations = messageColumns.has("associated_message_guid");
    const textIndex = new MessageTextIndex(sqliteDb);
    this.textIndex = textIndex;
    const ready = textIndex.start();
    // A previous launch may have built both lookups already. Use them while
    // the text index is being verified, including on the very first page.
    this.loadConversationIndexes(sqliteDb);
    void ready.then(
      () => {
        if (this.textIndex !== textIndex) {
          return;
        }
        try {
          if (this.supportsTapbackAssociations && messageColumns.has("associated_message_type")) {
            sqliteDb.exec(`CREATE INDEX IF NOT EXISTS main.mimessage_tapback_target
            ON message(${TAPBACK_TARGET_SQL}) WHERE ${TAPBACK_TYPES_SQL}`);
          }
          // Only store exceptions, so an ordinary immutable snapshot needs
          // no per-conversation scan before seeking via the join date.
          if (columns.all("chat_message_join").includes("message_date")) {
            sqliteDb.exec(`CREATE TABLE IF NOT EXISTS mimessage_stale_chat_dates AS
            SELECT DISTINCT j.chat_id
            FROM chat_message_join AS j CROSS JOIN message AS m ON m.ROWID = j.message_id
            WHERE j.message_date IS NULL OR j.message_date IS NOT m.date`);
          }
          this.loadConversationIndexes(sqliteDb);
        } catch (error) {
          logger.warn(`Using unindexed conversation lookups: ${String(error)}`);
        }
      },
      () => {
        // Text index failures are already logged and surfaced by search.
      },
    );
  }

  private loadConversationIndexes(db: Database) {
    const lookups = db
      .prepare<[], string>(`SELECT name FROM main.sqlite_schema
      WHERE name IN ('mimessage_tapback_target', 'mimessage_stale_chat_dates')`)
      .pluck()
      .all();
    this.hasTapbackIndex = lookups.includes("mimessage_tapback_target");
    if (lookups.includes("mimessage_stale_chat_dates")) {
      this.staleChatDates = new Set(
        db.prepare<[], number>("SELECT chat_id FROM mimessage_stale_chat_dates").pluck().all(),
      );
      this.matchingChatDates.clear();
    }
  }

  protected override async prepareForTermination(): Promise<void> {
    const textIndex = this.textIndex;
    this.textIndex = undefined;
    this.supportsTapbackAssociations = false;
    this.hasTapbackIndex = false;
    this.matchingChatDates.clear();
    this.staleChatDates = undefined;
    await textIndex?.stop();
  }

  waitForTextIndex = async (): Promise<void> => {
    await this.getCompleteTextIndex();
  };

  private getCompleteTextIndex = async (): Promise<MessageTextIndex> => {
    if (!this.textIndex) {
      await this.initialize();
    }
    const textIndex = this.textIndex;
    if (!textIndex) {
      throw new Error("Message text index was not started");
    }
    await textIndex.start();
    if (textIndex !== this.textIndex) {
      throw new Error("Messages database changed while loading the text index");
    }
    return textIndex;
  };

  private getChatsWithMessagesQuery = () => {
    const db = this.db;
    return db
      .selectFrom("chat as c")
      .select([
        "c.ROWID as chat_id",
        "c.guid as chat_guid",
        "c.is_blackholed",
        "c.is_filtered",
        "c.last_read_message_timestamp",
      ])
      .innerJoin("message as m", (join) =>
        join.on((eb) =>
          eb(
            "m.ROWID",
            "=",
            eb
              .selectFrom("chat_message_join as cmj")
              .select("cmj.message_id")
              .whereRef("cmj.chat_id", "=", "c.ROWID")
              .orderBy("cmj.message_date", "desc")
              .orderBy("cmj.message_id", "desc")
              .limit(1),
          ),
        ),
      )
      .select([
        "m.date as latest_message_date",
        "m.is_from_me as latest_message_is_from_me",
        "m.is_read as latest_message_is_read",
        "m.is_spam as latest_message_is_spam",
        "text",
        sql<Buffer | null>`CASE WHEN m.text IS NULL OR m.text = '' THEN m.attributedBody END`.as("attributedBody"),
        "chat_identifier",
        "display_name",
      ]);
  };

  getChatList = async () => {
    const db = this.db;
    const query = this.getChatsWithMessagesQuery().orderBy("m.date", "desc");
    const [chats, handles] = await Promise.all([
      query.execute(),
      db
        .selectFrom("handle")
        .innerJoin("chat_handle_join", "handle.ROWID", "chat_handle_join.handle_id")
        .selectAll()
        .select("handle.ROWID as ROWID")
        .execute(),
    ]);
    type Handles = Array<(typeof handles)[number] & { contact?: Contact | null }>;
    type EnhancedChat = (typeof chats)[number] & { handles: Handles; name: string; sameParticipantChatIds: number[] };
    const handlesByChatId = Map.groupBy(handles, (handle) => handle.chat_id);
    const enhancedChats = chats as EnhancedChat[];
    for (const chat of enhancedChats) {
      chat.handles = handlesByChatId.get(chat.chat_id) ?? [];
      if (!chat.text && chat.attributedBody) {
        chat.text = getTextFromBuffer(chat.attributedBody);
      }
    }
    return this.stripMessageTransportBlobs(enhancedChats);
  };

  getEarliestMessageDate = async () => {
    const { min_date } = await this.db
      .selectFrom("message")
      .select((e) => e.fn.min("date").as("min_date"))
      .executeTakeFirstOrThrow();
    return min_date == null ? new Date() : fromAppleDate(min_date);
  };

  private getJoinedMessageQuery = (includeRawMetadata = false) => {
    const db = this.db;
    // Keep megabyte-scale archives out of SQLite's DISTINCT/sort and the
    // native-to-JS copy unless we need to decode them or export the raw data.
    const body = includeRawMetadata
      ? sql<Buffer | null>`message.attributedBody`
      : sql<Buffer | null>`CASE
      WHEN message.text IS NULL OR trim(message.text, char(65532, 65533)) = '' OR attachment.filename IS NOT NULL
      THEN message.attributedBody END`;
    const payload = includeRawMetadata
      ? sql<Buffer | null>`message.payload_data`
      : sql<Buffer | null>`CASE
      WHEN message.balloon_bundle_id = 'com.apple.messages.URLBalloonProvider' THEN message.payload_data END`;
    return db
      .selectFrom("message")
      .innerJoin("chat_message_join", "chat_message_join.message_id", "message.ROWID")
      .leftJoin("message_attachment_join", "message_attachment_join.message_id", "message.ROWID")
      .leftJoin("attachment", "message_attachment_join.attachment_id", "attachment.ROWID")
      .select([
        "attachment_id",
        "balloon_bundle_id",
        "message.guid as guid",
        body.as("attributedBody"),
        "chat_message_join.chat_id as chat_id",
        "date",
        "date_delivered",
        "date_read",
        "group_action_type",
        "group_title",
        "mime_type",
        "other_handle",
        "message.handle_id as handle_id",
        "is_from_me",
        "is_delivered",
        "is_read",
        "item_type",
        "filename",
        "error",
        payload.as("payload_data"),
        "share_direction",
        "message.service as service",
        "text",
        "thread_originator_guid",
        "thread_originator_part",
        "transfer_name",
        "message.type",
      ])
      .select(sql<number>`message.ROWID`.as("message_id"));
  };

  /**
   * Select one chat association before joining attachments. A message can be
   * linked to more than one requested chat, which would otherwise multiply its
   * attachment rows.
   */
  private getJoinedMessageQueryForChatIds = (chatIds?: number[], includeRawMetadata = false) => {
    let query = this.getJoinedMessageQuery(includeRawMetadata).where(EXCLUDE_TAPBACKS).distinct();
    if (chatIds?.length === 1) {
      return query.where("chat_message_join.chat_id", "=", chatIds[0]);
    }
    if (chatIds?.length) {
      query = query.where("chat_message_join.chat_id", "in", chatIds);
    }
    return query.where((eb) => {
      let selectedChat = eb
        .selectFrom("chat_message_join as selected_cmj")
        .select((select) => select.fn.min("selected_cmj.chat_id").as("chat_id"))
        .whereRef("selected_cmj.message_id", "=", "message.ROWID");
      if (chatIds?.length) {
        selectedChat = selectedChat.where("selected_cmj.chat_id", "in", chatIds);
      }
      return eb("chat_message_join.chat_id", "=", selectedChat);
    });
  };

  private getMessagePageKeysQuery = (chatIds: number[]) => {
    return this.db
      .selectFrom("message")
      .innerJoin("chat_message_join as page_cmj", "page_cmj.message_id", "message.ROWID")
      .select([
        sql<number>`message.ROWID`.as("message_id"),
        sql<string>`CAST(${MESSAGE_DATE} AS TEXT)`.as("cursor_date"),
      ])
      .where("page_cmj.chat_id", "in", chatIds)
      .where(EXCLUDE_TAPBACKS)
      .distinct();
  };

  // A snapshot is immutable. Check each conversation once before using the
  // (chat_id, message_date, message_id) index for both ordering and seeks.
  // Some older exports have stale or missing join dates.
  private async canSeekByChatDate(chatId: number) {
    if (this.staleChatDates) {
      return !this.staleChatDates.has(chatId);
    }
    const cached = this.matchingChatDates.get(chatId);
    if (cached !== undefined) {
      return cached;
    }
    const mismatch = await this.db
      .selectFrom("chat_message_join as j")
      .innerJoin("message as m", "m.ROWID", "j.message_id")
      .select("j.message_id")
      .where("j.chat_id", "=", chatId)
      .where(sql<boolean>`(j.message_date IS NULL OR j.message_date IS NOT m.date)`)
      .limit(1)
      .executeTakeFirst();
    this.matchingChatDates.set(chatId, !mismatch);
    return !mismatch;
  }

  private getMessagePageKeys = async (
    chatIds: number[],
    cursor: MessagePageCursor | undefined,
    direction: "newer" | "older",
    limit: number,
  ): Promise<MessagePageKey[]> => {
    if (chatIds.length > 1) {
      // Read at most one page per alias so SQLite can seek in each chat's
      // index. A message shared by aliases counts once in the merged page.
      const pages = await Promise.all(chatIds.map((id) => this.getMessagePageKeys([id], cursor, direction, limit)));
      const unique = new Map<number, MessagePageKey>();
      for (const page of pages) {
        for (const key of page) {
          unique.set(key.message_id, key);
        }
      }
      const order = direction === "older" ? -1 : 1;
      return [...unique.values()]
        .sort((a, b) => order * (Number(BigInt(a.cursor_date) - BigInt(b.cursor_date)) || a.message_id - b.message_id))
        .slice(0, limit);
    }
    const indexed = await this.canSeekByChatDate(chatIds[0]);
    const date = indexed ? sql`page_cmj.message_date` : MESSAGE_DATE;
    const id = indexed ? sql`page_cmj.message_id` : sql`message.ROWID`;
    let query = this.getMessagePageKeysQuery(chatIds);
    if (cursor) {
      const comparison = direction === "older" ? "<" : ">";
      query = query.where(
        sql<boolean>`(${date}, ${id}) ${sql.raw(comparison)} (CAST(${cursor.date} AS INTEGER), ${cursor.messageId})`,
      );
    }
    const order = direction === "older" ? "desc" : "asc";
    return query.orderBy(date, order).orderBy(id, order).limit(limit).execute();
  };

  private normalizeChatIds = (chatId: number | number[]) => {
    const chatIds = Array.isArray(chatId) ? [...new Set(chatId)] : [chatId];
    if (chatIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
      throw new Error("Invalid chat ID");
    }
    return chatIds;
  };

  private getBoundedLimit = (limit: number | undefined, fallback: number, maximum: number) => {
    if (limit === undefined) {
      return fallback;
    }
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error("Invalid result limit");
    }
    return Math.min(limit, maximum);
  };

  private validateMessagePageCursor = (cursor: MessagePageCursor | null | undefined) => {
    if (cursor == null) {
      return undefined;
    }
    if (
      typeof cursor !== "object" ||
      typeof cursor.date !== "string" ||
      !/^-?\d{1,20}$/.test(cursor.date) ||
      !Number.isSafeInteger(cursor.messageId) ||
      cursor.messageId <= 0
    ) {
      throw new Error("Invalid message page cursor");
    }
    const date = BigInt(cursor.date);
    if (date < MIN_SQLITE_INTEGER || date > MAX_SQLITE_INTEGER) {
      throw new Error("Invalid message page cursor");
    }
    return cursor;
  };

  private messagePageKeyToCursor = (key: MessagePageKey): MessagePageCursor => ({
    date: key.cursor_date,
    messageId: key.message_id,
  });

  private getMessagePageBoundaryContext = async (key?: MessagePageKey): Promise<MessagePageBoundaryContext | null> => {
    if (!key) {
      return null;
    }
    return this.db
      .selectFrom("message")
      .select(["date", "handle_id", "is_from_me", "item_type", "service"])
      .select(sql<number>`message.ROWID`.as("message_id"))
      .where("message.ROWID", "=", key.message_id)
      .executeTakeFirstOrThrow();
  };

  private orderJoinedMessagesChronologically = <T extends ReturnType<SQLDatabase["getJoinedMessageQueryForChatIds"]>>(
    query: T,
  ) => query.orderBy(MESSAGE_DATE, "asc").orderBy("message.ROWID", "asc").orderBy("attachment.ROWID", "asc");

  private stripMessageTransportBlobs = <T extends TransportMessage>(messages: T[]) => {
    const strip = (message: TransportMessage) => {
      delete message.attributedBody;
      delete message.payload_data;
      message.attachmentMessages?.forEach(strip);
    };
    messages.forEach(strip);
    return messages;
  };

  globalSearchTextBased = async (
    searchTerm: string,
    chatIds?: number[],
    handleIds?: number[],
    startDate?: Date | null,
    endDate?: Date | null,
  ) => {
    if (!searchTerm.trim()) {
      return [];
    }
    const textIndex = await this.getCompleteTextIndex();
    const filters = this.getTextSearchFilters(chatIds, handleIds, startDate, endDate);
    const limit = 1_000;
    const tokens = searchTerm.trim().split(/\s+/);
    // FTS discards punctuation. A prefix search for "C++" would also
    // return every word starting with "C". Keep literal queries intact.
    const ftsQuery = tokens.every((token) => /^[\p{L}\p{N}]+$/u.test(token))
      ? tokens.map((token) => `"${token}"*`).join(" ")
      : "";
    const guids = ftsQuery ? await textIndex.searchFts(ftsQuery, filters, limit) : [];
    if (guids.length < limit) {
      // Preserve mid-word matches such as "cat" in "concatenate".
      guids.push(...(await textIndex.searchSubstring(searchTerm, filters, limit)));
    }
    guids.push(...(await textIndex.searchFilenames(searchTerm, filters, limit)));
    return this.fullTextMessageSearchWithGuids(guids, searchTerm, chatIds, handleIds, startDate, endDate);
  };

  private getTextSearchFilters = (
    chatIds?: number[],
    handleIds?: number[],
    startDate?: Date | null,
    endDate?: Date | null,
  ): TextSearchFilters => {
    const filters: TextSearchFilters = { chatIds, handleIds };
    if (startDate) {
      filters.startDate = toAppleDate(startDate);
    }
    if (endDate) {
      const endDateExclusive = new Date(endDate);
      endDateExclusive.setDate(endDateExclusive.getDate() + 1);
      filters.endDate = toAppleDate(endDateExclusive);
    }
    return filters;
  };
  private getFilteredSearchQuery = ({ chatIds, handleIds, startDate, endDate }: TextSearchFilters) => {
    let query = this.getJoinedMessageQueryForChatIds(chatIds)
      .where("item_type", "not in", [1, 3, 4, 5, 6])
      .where("associated_message_type", "=", 0);
    if (handleIds?.length) {
      query = query.where("message.handle_id", "in", handleIds);
    }
    if (startDate !== undefined) {
      query = query.where("message.date", ">=", startDate);
    }
    if (endDate !== undefined) {
      query = query.where("message.date", "<", endDate);
    }
    return query;
  };

  fullTextMessageSearchWithGuids = async (
    messageGuids: string[],
    _searchTerm: string,
    chatIds?: number[],
    handleIds?: number[],
    startDate?: Date | null,
    endDate?: Date | null,
  ) => {
    if (!messageGuids.length) {
      return [];
    }
    // Cap messages before the attachment join so the last result keeps all its files.
    const guids = [...new Set(messageGuids)].slice(0, MAX_SEARCH_MESSAGES);
    const messages = await this.getFilteredSearchQuery(
      this.getTextSearchFilters(chatIds, handleIds, startDate, endDate),
    )
      .where("message.guid", "in", guidList(guids))
      .execute();
    const rank = new Map(guids.map((guid, index) => [guid, index]));
    messages.sort((a, b) => rank.get(a.guid)! - rank.get(b.guid)! || (a.attachment_id ?? 0) - (b.attachment_id ?? 0));
    return this.stripMessageTransportBlobs(await this.enhanceMessageResponses(messages));
  };

  private addTapbacksToMessages = async (messages: EnhancedMessage[]) => {
    if (!this.supportsTapbackAssociations || !messages.length) {
      return;
    }
    const chatIds = new Set<number>();
    const targetGuids: string[] = [];
    for (const { chat_id, guid } of messages) {
      if (guid && chat_id !== null) {
        chatIds.add(chat_id);
        targetGuids.push(guid);
      }
    }
    if (!targetGuids.length) {
      return;
    }
    // The expression and predicate must match the partial SQLite index.
    const normalizedTargetGuid = sql.raw<string>(TAPBACK_TARGET_SQL);
    const reactions = this.db.selectFrom("message as reaction");
    // With a bound chat ID, SQLite may estimate a tiny conversation and
    // scan all of its messages. Seek the page's targets before checking chat
    // membership whenever the snapshot has the target index.
    const scoped = this.hasTapbackIndex
      ? reactions
          .crossJoin("chat_message_join as reaction_cmj")
          .whereRef("reaction_cmj.message_id", "=", "reaction.ROWID")
      : reactions.innerJoin("chat_message_join as reaction_cmj", "reaction_cmj.message_id", "reaction.ROWID");
    const reactionRows = await scoped
      .select([
        normalizedTargetGuid.as("target_guid"),
        "reaction.associated_message_type",
        "reaction.handle_id",
        "reaction.is_from_me",
        "reaction.guid as reaction_guid",
      ])
      .where("reaction_cmj.chat_id", "in", [...chatIds])
      .where(sql.raw<boolean>(TAPBACK_TYPES_SQL))
      .where(normalizedTargetGuid, "in", guidList(targetGuids))
      .distinct()
      .orderBy(sql`COALESCE(reaction.date, ${sql.raw(NULL_MESSAGE_DATE_SQL)})`, "asc")
      .orderBy("reaction.ROWID", "asc")
      .execute();

    const tapbacksByTargetAndActor = new Map<string, Map<string, MessageTapback>>();
    for (const reaction of reactionRows) {
      const targetGuid = reaction.target_guid;
      const associatedType = reaction.associated_message_type!;
      const isFromMe = Boolean(reaction.is_from_me);
      const actorKey = isFromMe ? "me" : `handle:${reaction.handle_id ?? "unknown"}`;
      const actorTapbacks = tapbacksByTargetAndActor.get(targetGuid) ?? new Map<string, MessageTapback>();
      tapbacksByTargetAndActor.set(targetGuid, actorTapbacks);
      if (associatedType >= TAPBACK_REMOVE_TYPE_MIN) {
        if (actorTapbacks.get(actorKey)?.type === associatedType - 1_000) {
          actorTapbacks.delete(actorKey);
        }
        continue;
      }
      actorTapbacks.set(actorKey, {
        handle_id: reaction.handle_id,
        is_from_me: isFromMe,
        reaction_guid: reaction.reaction_guid,
        type: associatedType,
      });
    }

    for (const message of messages) {
      const reactions = tapbacksByTargetAndActor.get(message.guid);
      if (reactions) {
        message.tapbacks = [...reactions.values()].sort(
          (left, right) => left.type - right.type || Number(right.is_from_me) - Number(left.is_from_me),
        );
      }
    }
  };

  private addReplyOriginsToMessages = async (messages: EnhancedMessage[]) => {
    const originGuids = [
      ...new Set(messages.map((message) => message.thread_originator_guid).filter((guid) => guid != null)),
    ];
    if (!originGuids.length) {
      return;
    }
    const originsByGuid = new Map<string, MessageReplyOrigin>();
    const rows = await this.db
      .selectFrom("message as origin")
      .leftJoin("message_attachment_join as origin_maj", "origin_maj.message_id", "origin.ROWID")
      .leftJoin("attachment as origin_attachment", "origin_attachment.ROWID", "origin_maj.attachment_id")
      .select([
        "origin.attributedBody",
        "origin.guid",
        "origin.handle_id",
        "origin.is_from_me",
        "origin.text",
        "origin_attachment.filename",
        "origin_attachment.mime_type",
        "origin_attachment.transfer_name",
      ])
      .select(sql<number>`origin.ROWID`.as("message_id"))
      .where("origin.guid", "in", guidList(originGuids))
      .orderBy("origin_attachment.ROWID", "asc")
      .execute();
    for (const row of rows) {
      if (originsByGuid.has(row.guid)) {
        continue;
      }
      const text =
        stripMessagePlaceholders(row.text ?? "").trim() ||
        (row.attributedBody && getTextFromBuffer(row.attributedBody));
      const mimeType = row.mime_type?.toLocaleLowerCase() || "";
      const attachmentLabel =
        row.filename || row.transfer_name
          ? mimeType.startsWith("image/")
            ? "Photo"
            : mimeType.startsWith("video/")
              ? "Video"
              : mimeType.startsWith("audio/")
                ? "Audio"
                : row.transfer_name || row.filename?.split("/").at(-1) || "Attachment"
          : null;
      originsByGuid.set(row.guid, {
        attachmentLabel,
        guid: row.guid,
        handle_id: row.handle_id,
        is_from_me: Boolean(row.is_from_me),
        message_id: row.message_id,
        text,
      });
    }
    for (const message of messages) {
      const guid = message.thread_originator_guid;
      if (guid) {
        message.reply_origin = originsByGuid.get(guid) ?? {
          attachmentLabel: null,
          guid,
          handle_id: null,
          is_from_me: false,
          message_id: null,
          text: "Message",
        };
      }
    }
  };

  private enhanceMessageResponses = async (messages: EnhancedMessage[]) => {
    // SQLite returns one row per attachment. Map keeps the first result's
    // order (including search rank) and lets us decode each message once.
    const grouped = new Map<number, EnhancedMessage>();
    for (const message of messages) {
      const first = grouped.get(message.message_id);
      if (first) {
        message.text = first.text;
        message.date_obj = first.date_obj;
        message.date_obj_delivered = first.date_obj_delivered;
        message.date_obj_read = first.date_obj_read;
        message.link_metadata = first.link_metadata;
        (first.attachmentMessages ??= []).push(message);
        continue;
      }
      grouped.set(message.message_id, message);
      if (message.date != null) {
        message.date_obj = fromAppleDate(message.date);
      }
      if (message.date_delivered) {
        message.date_obj_delivered = fromAppleDate(message.date_delivered);
      }
      if (message.date_read) {
        message.date_obj_read = fromAppleDate(message.date_read);
      }
      if (message.text) {
        message.text = stripMessagePlaceholders(message.text);
      }
      if (message.attributedBody && (!message.text || message.filename)) {
        message.text = getTextFromBuffer(message.attributedBody) ?? message.text;
      }
      if (message.balloon_bundle_id === "com.apple.messages.URLBalloonProvider" && message.payload_data) {
        message.link_metadata = parseRichLinkMetadata(message.payload_data) ?? undefined;
      }
    }
    const result = [...grouped.values()];
    await Promise.all([this.addTapbacksToMessages(result), this.addReplyOriginsToMessages(result)]);
    return result;
  };

  getAllMessageTextRecords = async (limit: number, beforeRowId?: number) => {
    const textIndex = await this.getCompleteTextIndex();
    return textIndex.getTextRecords(limit, beforeRowId);
  };

  countAllMessageTextRecords = async (): Promise<number> => {
    const textIndex = await this.getCompleteTextIndex();
    return textIndex.countTextRecords();
  };

  getTextIndexSnapshotId = async (): Promise<string> => {
    const textIndex = await this.getCompleteTextIndex();
    const status = textIndex.getStatus();
    if (!status?.complete || !status.sourceFingerprint) {
      throw new Error("Message text index snapshot is not complete");
    }
    return status.sourceFingerprint;
  };

  getMessageTextScopeForFilters = async (
    chatIds?: number[],
    handleIds?: number[],
    startDate?: Date | null,
    endDate?: Date | null,
  ): Promise<FilteredMessageTextScope> => {
    const textIndex = await this.getCompleteTextIndex();
    return textIndex.getMessageTextScopeForFilters(this.getTextSearchFilters(chatIds, handleIds, startDate, endDate));
  };

  calculateSemanticSearchStats = async () => {
    const textIndex = await this.getCompleteTextIndex();
    return getStatsForText(await textIndex.getDistinctTextsForFilters({}));
  };
  getMessagesForChatId = async (chatId: number | number[], includeRawMetadata = true) => {
    const chatIds = this.normalizeChatIds(chatId);
    if (!chatIds.length) {
      return [];
    }
    const messages = await this.orderJoinedMessagesChronologically(
      this.getJoinedMessageQueryForChatIds(chatIds, includeRawMetadata),
    ).execute();
    const enhanced = await this.enhanceMessageResponses(messages);
    return includeRawMetadata ? enhanced : this.stripMessageTransportBlobs(enhanced);
  };

  getMessagesPage = async (chatId: number | number[], options: MessagePageOptions = {}) => {
    const chatIds = this.normalizeChatIds(chatId);
    const emptyPage = {
      messages: [] as EnhancedMessage[],
      oldestPredecessor: null as MessagePageBoundaryContext | null,
      newestSuccessor: null as MessagePageBoundaryContext | null,
      olderCursor: null as MessagePageCursor | null,
      newerCursor: null as MessagePageCursor | null,
      hasOlder: false,
      hasNewer: false,
      // Compatibility for the original one-direction page contract.
      hasMore: false,
    };
    if (!chatIds.length) {
      return emptyPage;
    }
    if (!options || typeof options !== "object" || Array.isArray(options)) {
      throw new Error("Invalid message page options");
    }

    const limit = this.getBoundedLimit(options.limit, DEFAULT_MESSAGE_PAGE_SIZE, MAX_MESSAGE_PAGE_SIZE);
    const cursor = this.validateMessagePageCursor(options.cursor);
    const anchorMessageId = options.anchorMessageId;
    if (anchorMessageId !== undefined && (!Number.isSafeInteger(anchorMessageId) || anchorMessageId <= 0)) {
      throw new Error("Invalid anchor message ID");
    }
    if (options.direction !== undefined && options.direction !== "newer" && options.direction !== "older") {
      throw new Error("Invalid message page direction");
    }
    if (options.position !== undefined && options.position !== "latest" && options.position !== "oldest") {
      throw new Error("Invalid message page position");
    }
    if (anchorMessageId !== undefined && (cursor || options.direction || options.position)) {
      throw new Error("An anchor message cannot be combined with a cursor, direction, or position");
    }
    if (cursor && options.position) {
      throw new Error("A message cursor cannot be combined with a position");
    }
    if (!cursor && options.direction) {
      throw new Error("A message page direction requires a cursor");
    }

    let keys: MessagePageKey[];
    let predecessor: MessagePageKey | undefined;
    let successor: MessagePageKey | undefined;
    if (anchorMessageId !== undefined) {
      const anchor = await this.getMessagePageKeysQuery(chatIds)
        .where("message.ROWID", "=", anchorMessageId)
        .executeTakeFirst();
      if (!anchor) {
        return emptyPage;
      }
      const center = this.messagePageKeyToCursor(anchor);
      const [older, newer] = await Promise.all([
        this.getMessagePageKeys(chatIds, center, "older", limit),
        this.getMessagePageKeys(chatIds, center, "newer", limit),
      ]);
      // Center the anchor, borrowing from either side at the transcript edges.
      const slots = limit - 1;
      const before = Math.min(older.length, Math.max(Math.floor(slots / 2), slots - newer.length));
      const after = slots - before;
      keys = [...older.slice(0, before).reverse(), anchor, ...newer.slice(0, after)];
      predecessor = older[before];
      successor = newer[after];
    } else {
      const direction = options.direction ?? (options.position === "oldest" ? "newer" : "older");
      keys = await this.getMessagePageKeys(chatIds, cursor, direction, limit + 1);
      if (!keys.length) {
        return emptyPage;
      }
      const extra = keys.length > limit ? keys.pop() : undefined;
      // The extra row is already the boundary on the requested side. A
      // cursor need not belong to this chat, so look up the opposite side.
      const older = direction === "older";
      const [opposite] = cursor
        ? await this.getMessagePageKeys(chatIds, this.messagePageKeyToCursor(keys[0]), older ? "newer" : "older", 1)
        : [];
      predecessor = older ? extra : opposite;
      successor = older ? opposite : extra;
      if (older) {
        keys.reverse();
      }
    }
    const [messageRows, oldestPredecessor, newestSuccessor] = await Promise.all([
      this.orderJoinedMessagesChronologically(
        this.getJoinedMessageQueryForChatIds(chatIds).where(
          "message.ROWID",
          "in",
          keys.map((key) => key.message_id),
        ),
      ).execute(),
      this.getMessagePageBoundaryContext(predecessor),
      this.getMessagePageBoundaryContext(successor),
    ]);
    const messages = this.stripMessageTransportBlobs(await this.enhanceMessageResponses(messageRows));
    const hasOlder = !!predecessor;
    const hasNewer = !!successor;
    return {
      messages,
      oldestPredecessor,
      newestSuccessor,
      olderCursor: hasOlder ? this.messagePageKeyToCursor(keys[0]) : null,
      newerCursor: hasNewer ? this.messagePageKeyToCursor(keys[keys.length - 1]) : null,
      hasOlder,
      hasNewer,
      hasMore: hasOlder,
    };
  };

  searchMessagesForChatId = async (chatId: number | number[], query: string, regex: boolean, limit?: number) => {
    const chatIds = this.normalizeChatIds(chatId);
    if (!chatIds.length) {
      return [];
    }
    if (typeof query !== "string" || query.length > MAX_THREAD_SEARCH_QUERY_LENGTH) {
      throw new Error("Invalid thread search query");
    }
    if (typeof regex !== "boolean") {
      throw new Error("Invalid thread search mode");
    }
    if (!query) {
      return [];
    }

    const boundedLimit = this.getBoundedLimit(
      limit,
      DEFAULT_THREAD_SEARCH_RESULT_LIMIT,
      MAX_THREAD_SEARCH_RESULT_LIMIT,
    );
    const textIndex = await this.getCompleteTextIndex();
    const filters: TextSearchFilters = { chatIds };
    const byChatDate = chatIds.length === 1 && (await this.canSeekByChatDate(chatIds[0]));
    const matchingGuids = regex
      ? await textIndex.searchRegex(query, filters, boundedLimit, byChatDate)
      : await textIndex.searchSubstring(query, filters, boundedLimit, byChatDate);
    if (!matchingGuids.length) {
      return [];
    }

    const messageRows = await this.orderJoinedMessagesChronologically(
      this.getJoinedMessageQueryForChatIds(chatIds).where("message.guid", "in", guidList(matchingGuids)),
    ).execute();
    return this.stripMessageTransportBlobs(await this.enhanceMessageResponses(messageRows));
  };

  private getMessageQueryByYear = (year: number, chatIds?: number[]) => {
    const db = this.db;

    // we want every query to have its associated handles/chats
    let query = db
      .selectFrom("message")
      .innerJoin("chat_message_join as cmj", "cmj.message_id", "message.ROWID")
      .innerJoin("chat as c", "c.ROWID", "cmj.chat_id");
    if (year !== 0) {
      const { startDate, endDate } = yearRange(year);
      query = query.where("message.date", ">=", startDate).where("message.date", "<", endDate);
    }
    if (chatIds && chatIds.length) {
      query = query.where("c.ROWID", "in", chatIds);
    }
    return query;
  };

  private countInteractions(year: number, chatIds?: number[]) {
    const query = this.getMessageQueryByYear(year, chatIds)
      .select([
        "c.ROWID as chat_id",
        "message.is_from_me",
        "message.handle_id",
        sql<number | null>`${LOCAL_SECONDS}`.as("seconds"),
      ])
      .where("message.is_from_me", "in", [0, 1])
      .compile();
    // Stream one narrow row per chat association, retaining only the bins.
    // The SQLite driver otherwise materializes the entire result or awaits
    // each individual row. A single local date supplies all calendar fields.
    const rows = this.sqlite
      .prepare<unknown[], InferResult<typeof query>[number]>(query.sql)
      .iterate(...query.parameters);
    const messageCount = { sent: 0, received: 0 };
    interface ChatCounts {
      message_count: number;
      late: number;
    }
    const chats = { sent: new Map<number, ChatCounts>(), received: new Map<number, ChatCounts>() };
    const handles = chatIds?.length
      ? { sent: new Map<number | null, number>(), received: new Map<number | null, number>() }
      : null;
    const calendarYears = new Map<number, number>();
    const byHour = Array<number>(24).fill(0);
    const byMonth = Array<number>(12).fill(0);
    const months = { received: Array<number>(12).fill(0), sent: Array<number>(12).fill(0) };
    const weekdays = { received: Array<number>(7).fill(0), sent: Array<number>(7).fill(0) };
    const date = new Date();
    for (const { chat_id, handle_id, is_from_me, seconds } of rows) {
      const origin = is_from_me ? "sent" : "received";
      messageCount[origin]++;
      let chat = chats[origin].get(chat_id!);
      if (!chat) {
        chat = { message_count: 0, late: 0 };
        chats[origin].set(chat_id!, chat);
      }
      chat.message_count++;
      if (handles) {
        const counts = handles[origin];
        counts.set(handle_id, (counts.get(handle_id) ?? 0) + 1);
      }
      if (seconds === null) {
        continue;
      }
      date.setTime(seconds * 1000);
      const month = date.getMonth();
      const hour = date.getHours();
      if (hour < 5) {
        chat.late++;
      }
      byMonth[month]++;
      byHour[hour]++;
      months[origin][month]++;
      weekdays[origin][date.getDay()]++;
      if (!year) {
        const calendarYear = date.getFullYear();
        calendarYears.set(calendarYear, (calendarYears.get(calendarYear) ?? 0) + 1);
      }
    }

    const rankedChats = (counts: Map<number, ChatCounts>) =>
      Array.from(counts, ([chat_id, stats]) => ({ chat_id, ...stats })).sort(
        (a, b) => b.message_count - a.message_count || a.chat_id - b.chat_id,
      );
    const ranked = { sent: rankedChats(chats.sent), received: rankedChats(chats.received) };
    const allChats = (counts: typeof ranked.sent) =>
      counts.map(({ chat_id, message_count }) => ({ chat_id, message_count }));
    const lateChats = (counts: typeof ranked.sent) =>
      counts
        .filter(({ late }) => late)
        .map(({ chat_id, late }) => ({ chat_id, message_count: late }))
        .sort((a, b) => b.message_count - a.message_count);
    const rankedHandles = (counts: Map<number | null, number>) =>
      Array.from(counts, ([handle_id, message_count]) => ({ handle_id, message_count })).sort(
        (a, b) => b.message_count - a.message_count || (a.handle_id ?? -Infinity) - (b.handle_id ?? -Infinity),
      );

    const named = <Key extends "month" | "weekday">(counts: number[], names: string[], key: Key) =>
      counts
        .map(
          (message_count, index) =>
            ({ [key]: names[index], message_count }) as Record<Key, string> & { message_count: number },
        )
        .filter(({ message_count }) => message_count > 0)
        .sort((a, b) => b.message_count - a.message_count);
    return {
      messageCount,
      chatInteractions: { sent: allChats(ranked.sent), received: allChats(ranked.received) },
      lateNightInteractions: { sent: lateChats(ranked.sent), received: lateChats(ranked.received) },
      handleInteractions: handles
        ? { sent: rankedHandles(handles.sent), received: rankedHandles(handles.received) }
        : null,
      byYear: Array.from(calendarYears, ([year, count]) => ({ year, count })).sort((a, b) => a.year - b.year),
      byMonth,
      byHour,
      monthlyInteractions: {
        received: named(months.received, WRAPPED_MONTH_LABELS, "month"),
        sent: named(months.sent, WRAPPED_MONTH_LABELS, "month"),
      },
      weekdayInteractions: {
        received: named(weekdays.received, WRAPPED_WEEKDAY_NAMES, "weekday"),
        sent: named(weekdays.sent, WRAPPED_WEEKDAY_NAMES, "weekday"),
      },
    };
  }

  private getMostPopularOpeners = async (year: number, chatIds?: number[]) => {
    // Fetch both directions together, retaining the indexed first-date lookup
    // and every opener when a chat's earliest message dates tie.
    const chats = await this.getMessageQueryByYear(year, chatIds)
      .where((eb) =>
        eb(
          "cmj.message_date",
          "=",
          eb
            .selectFrom("chat_message_join as cmj2")
            .select((select) => select.fn.min("cmj2.message_date").as("min_date"))
            .whereRef("cmj2.chat_id", "=", "c.ROWID"),
        ),
      )
      .select([
        "message.is_from_me",
        "text",
        sql<Buffer | null>`CASE WHEN message.text IS NULL OR message.text = '' THEN message.attributedBody END`.as(
          "attributedBody",
        ),
      ])
      .where("message.is_from_me", "in", [0, 1])
      .orderBy("message.date", "asc")
      .execute();
    const counts = { received: new Map<string, number>(), sent: new Map<string, number>() };
    for (const chat of chats) {
      const text = stripMessagePlaceholders(
        chat.text || (chat.attributedBody && getTextFromBuffer(chat.attributedBody)) || "",
      )
        .trim()
        .toLowerCase();
      if (text) {
        const group = chat.is_from_me ? counts.sent : counts.received;
        group.set(text, (group.get(text) ?? 0) + 1);
      }
    }
    const popular = (group: Map<string, number>) =>
      Array.from(group, ([text, count]) => ({ text, count }))
        .filter(({ count }) => count > 1)
        .sort((a, b) => b.count - a.count);
    return { received: popular(counts.received), sent: popular(counts.sent) };
  };

  calculateWrappedStats = async (year: number, chatIds?: number[]) => {
    const {
      messageCount,
      chatInteractions,
      lateNightInteractions,
      handleInteractions,
      monthlyInteractions,
      weekdayInteractions,
      ...chartStats
    } = this.countInteractions(year, chatIds);
    const mostPopularOpeners = await this.getMostPopularOpeners(year, chatIds);
    const byHandle: { handleId: number; count: number }[] = [];
    if (handleInteractions) {
      if (messageCount.sent) {
        byHandle.push({ handleId: 0, count: messageCount.sent });
      }
      for (const { handle_id, message_count } of handleInteractions.received) {
        if (handle_id && handle_id > 0) {
          byHandle.push({ handleId: handle_id, count: message_count });
        }
      }
      byHandle.sort((a, b) => b.count - a.count || a.handleId - b.handleId);
    }
    return {
      messageCount,
      chatInteractions,
      lateNightInteractions,
      handleInteractions,
      weekdayInteractions,
      monthlyInteractions,
      mostPopularOpeners,
      chartStats: { ...chartStats, byHandle },
    };
  };

  calculateSlowWrappedStats = async (year: number, chatIds?: number[]) => {
    const textIndex = await this.getCompleteTextIndex();
    const allText = await textIndex.getDistinctTextsForYearAndChats(year, chatIds);

    const counts = new Map<string, number>();
    for (const text of allText) {
      const normalized = text.toLowerCase().replace(/[\u2018-\u201f]/g, "");
      for (const word of normalized.split(/\s+/)) {
        if (isSignificantWord(word)) {
          counts.set(word, (counts.get(word) ?? 0) + 1);
        }
      }
    }
    const sorted = [...counts].sort((a, b) => b[1] - a[1]);
    const topOneHundred = sorted.slice(0, 100);
    const topEmojis = sorted.filter(([key]) => /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(key));
    return {
      topOneHundred,
      topEmojis,
    };
  };
}

export default new SQLDatabase("Messages DB", appMessagesDbCopy);
