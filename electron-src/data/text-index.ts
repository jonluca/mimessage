import type { Database } from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import logger from "../utils/logger";
import { getTextFromBuffer, stripMessagePlaceholders } from "../utils/buffer";
import { containsPattern, NULL_MESSAGE_DATE_SQL, yearRange } from "./message-utils";
import { searchRegexRowsInWorker } from "./regex-worker-search";

const INDEX_SCHEMA_VERSION = 3;
const DEFAULT_CHUNK_SIZE = 1_000;
const MAX_BUILD_ATTEMPTS = 3;
const MAX_CONCURRENT_REGEX_SEARCHES = 2;
const BUILD_RETRY_DELAY_MS = 500;
const ELIGIBLE_MESSAGE_SQL = "m.item_type NOT IN (1, 3, 4, 5, 6) AND m.associated_message_type = 0";

interface IndexState {
  schema_version: number;
  last_rowid: number;
  source_max_rowid: number;
  source_message_count: number;
  projected_message_count: number;
  source_fingerprint: string;
  complete: number;
}

interface SourceStats {
  max_rowid: number;
  message_count: number;
}

interface SourceMessage {
  rowId: number;
  guid: string | null;
  text: string | null;
  attributedBody: Buffer | null;
}

export interface MessageTextRecord {
  messageGuid: string;
  text: string;
}

export interface FilteredMessageTextScope {
  messageGuids: string[];
  texts: string[];
}

export interface MessageTextIndexStatus {
  schemaVersion: number;
  lastRowId: number;
  sourceMaxRowId: number;
  sourceMessageCount: number;
  projectedMessageCount: number;
  sourceFingerprint: string;
  complete: boolean;
}

export interface TextSearchFilters {
  chatIds?: number[];
  handleIds?: number[];
  startDate?: number;
  endDate?: number;
}

class TextIndexBuildCancelledError extends Error {}

const placeholders = (values: unknown[]) => values.map(() => "?").join(", ");
export const dropIndexTables = (database: Database) => {
  database.exec(`
    DROP TABLE IF EXISTS message_fts;
    DROP TABLE IF EXISTS mimessage_text_projection;
    DROP TABLE IF EXISTS mimessage_text_index_state;
  `);
};

export class MessageTextIndex {
  private buildPromise: Promise<void> | undefined;
  private cancelRequested = false;
  private readonly regexSearchControllers = new Set<AbortController>();

  constructor(
    private readonly database: Database,
    private readonly chunkSize = DEFAULT_CHUNK_SIZE,
  ) {
    if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) {
      throw new RangeError("Message index chunk size must be a positive integer");
    }
  }

  start = (): Promise<void> => {
    if (!this.buildPromise) {
      this.cancelRequested = false;
      const buildPromise = this.buildWithRetries();
      this.buildPromise = buildPromise;
      void buildPromise.catch((error) => {
        if (this.buildPromise === buildPromise) {
          this.buildPromise = undefined;
        }
        if (!(error instanceof TextIndexBuildCancelledError)) {
          logger.error("Message text index build failed");
          logger.error(error instanceof Error ? error : String(error));
        }
      });
    }
    return this.buildPromise;
  };

  stop = async () => {
    this.cancelRequested = true;
    for (const controller of this.regexSearchControllers) {
      controller.abort();
    }
    this.regexSearchControllers.clear();
    const buildPromise = this.buildPromise;
    try {
      await buildPromise;
    } catch {
      // Build errors are surfaced to complete-corpus callers. Termination still
      // needs to close the database and worker deterministically.
    } finally {
      if (this.buildPromise === buildPromise) {
        this.buildPromise = undefined;
      }
    }
  };

  private readState() {
    return this.database.prepare<[], IndexState>("SELECT * FROM mimessage_text_index_state WHERE singleton = 1").get();
  }

  getStatus = (): MessageTextIndexStatus | null => {
    let state: IndexState | undefined;
    try {
      state = this.readState();
    } catch {
      return null;
    }
    if (!state) {
      return null;
    }
    return {
      schemaVersion: state.schema_version,
      lastRowId: state.last_rowid,
      sourceMaxRowId: state.source_max_rowid,
      sourceMessageCount: state.source_message_count,
      projectedMessageCount: state.projected_message_count,
      sourceFingerprint: state.source_fingerprint,
      complete: Boolean(state.complete),
    };
  };

  // Use the projection's primary key so each page resumes at its previous
  // boundary without scanning every preceding row again.
  getTextRecords = async (limit: number, beforeRowId?: number) => {
    await this.start();
    return this.database
      .prepare<number[], MessageTextRecord & { rowId: number }>(
        `SELECT p.message_rowid AS rowId, p.message_guid AS messageGuid, p.text
         FROM mimessage_text_projection AS p
         JOIN message AS m ON m.ROWID = p.message_rowid
         WHERE ${ELIGIBLE_MESSAGE_SQL} ${beforeRowId === undefined ? "" : "AND p.message_rowid < ?"}
         ORDER BY p.message_rowid DESC
         LIMIT ?`,
      )
      .all(...(beforeRowId === undefined ? [limit] : [beforeRowId, limit]));
  };

  countTextRecords = async (): Promise<number> => {
    await this.start();
    const row = this.database
      .prepare(
        `SELECT COUNT(*) AS count
         FROM mimessage_text_projection AS p
         JOIN message AS m ON m.ROWID = p.message_rowid
         WHERE ${ELIGIBLE_MESSAGE_SQL}`,
      )
      .get() as { count: number };
    return Number(row.count);
  };

  getDistinctTextsForFilters = async (filters: TextSearchFilters): Promise<string[]> => {
    await this.start();
    const filter = this.getFilterSql(filters);
    return this.database
      .prepare<number[], string>(
        `SELECT DISTINCT p.text
         FROM mimessage_text_projection AS p
         JOIN message AS m ON m.ROWID = p.message_rowid
         WHERE ${ELIGIBLE_MESSAGE_SQL}${filter.sql}`,
      )
      .pluck()
      .all(...filter.parameters);
  };

  getMessageTextScopeForFilters = async (filters: TextSearchFilters): Promise<FilteredMessageTextScope> => {
    await this.start();
    const filter = this.getFilterSql(filters);
    const rows = this.database
      .prepare(
        `SELECT p.message_guid AS messageGuid, p.text
         FROM mimessage_text_projection AS p
         JOIN message AS m ON m.ROWID = p.message_rowid
         WHERE ${ELIGIBLE_MESSAGE_SQL}${filter.sql}`,
      )
      .iterate(...filter.parameters) as Iterable<MessageTextRecord>;
    const messageGuids = new Set<string>();
    const texts = new Set<string>();
    for (const row of rows) {
      messageGuids.add(row.messageGuid);
      texts.add(row.text);
    }
    return { messageGuids: [...messageGuids], texts: [...texts] };
  };

  searchFts = async (query: string, filters: TextSearchFilters, limit: number): Promise<string[]> => {
    await this.start();
    if (!query.trim() || limit <= 0) {
      return [];
    }

    const filter = this.getFilterSql(filters);
    return this.database
      .prepare<(string | number)[], string>(
        `SELECT message_fts.message_id
         FROM message_fts
         JOIN message AS m ON m.ROWID = message_fts.rowid
         WHERE message_fts MATCH ? AND ${ELIGIBLE_MESSAGE_SQL}${filter.sql}
         ORDER BY rank
         LIMIT ?`,
      )
      .pluck()
      .all(query, ...filter.parameters, limit);
  };

  searchSubstring = async (query: string, filters: TextSearchFilters, limit: number): Promise<string[]> => {
    await this.start();
    if (!query || limit <= 0) {
      return [];
    }

    const filter = this.getFilterSql(filters);
    return this.database
      .prepare<(string | number)[], string>(
        `SELECT p.message_guid
         FROM mimessage_text_projection AS p
         JOIN message AS m ON m.ROWID = p.message_rowid
         WHERE p.text LIKE ? ESCAPE '\\' AND ${ELIGIBLE_MESSAGE_SQL}${filter.sql}
         ORDER BY COALESCE(m.date, ${NULL_MESSAGE_DATE_SQL}) DESC, m.ROWID DESC
         LIMIT ?`,
      )
      .pluck()
      .all(containsPattern(query), ...filter.parameters, limit);
  };

  searchFilenames = async (query: string, filters: TextSearchFilters, limit: number): Promise<string[]> => {
    await this.start();
    const filter = this.getFilterSql(filters);
    // Only inspect attachment rows here. Fetch the complete set of files
    // for a matching message once, when we hydrate the ranked results.
    return this.database
      .prepare<(string | number)[], string>(
        `SELECT DISTINCT m.guid
         FROM attachment AS a
         JOIN message_attachment_join AS maj ON maj.attachment_id = a.ROWID
         JOIN message AS m ON m.ROWID = maj.message_id
         WHERE a.filename LIKE ? ESCAPE '\\' AND ${ELIGIBLE_MESSAGE_SQL}${filter.sql}
         ORDER BY m.date DESC, m.ROWID DESC
         LIMIT ?`,
      )
      .pluck()
      .all(containsPattern(query), ...filter.parameters, limit);
  };

  searchRegex = async (query: string, filters: TextSearchFilters, limit: number): Promise<string[]> => {
    if (!query || limit <= 0) {
      return [];
    }

    await this.start();
    const filter = this.getFilterSql(filters);
    const rows = this.database
      .prepare(
        `SELECT p.message_guid AS messageGuid, p.text
         FROM mimessage_text_projection AS p
         JOIN message AS m ON m.ROWID = p.message_rowid
         WHERE ${ELIGIBLE_MESSAGE_SQL}${filter.sql}
         ORDER BY COALESCE(m.date, ${NULL_MESSAGE_DATE_SQL}) DESC, m.ROWID DESC`,
      )
      .iterate(...filter.parameters) as IterableIterator<MessageTextRecord>;
    while (this.regexSearchControllers.size >= MAX_CONCURRENT_REGEX_SEARCHES) {
      const oldestController = this.regexSearchControllers.values().next().value;
      if (!oldestController) {
        break;
      }
      this.regexSearchControllers.delete(oldestController);
      oldestController.abort();
    }
    const controller = new AbortController();
    this.regexSearchControllers.add(controller);
    try {
      return await searchRegexRowsInWorker(query, rows, limit, { signal: controller.signal });
    } finally {
      this.regexSearchControllers.delete(controller);
    }
  };

  getDistinctTextsForYearAndChats = async (year: number, chatIds?: number[]): Promise<string[]> => {
    return this.getDistinctTextsForFilters(year ? { chatIds, ...yearRange(year) } : { chatIds });
  };

  private buildWithRetries = async () => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_BUILD_ATTEMPTS; attempt += 1) {
      this.throwIfCancelled();
      try {
        await this.build();
        return;
      } catch (error) {
        if (error instanceof TextIndexBuildCancelledError) {
          throw error;
        }
        lastError = error;
        logger.error(`Message text index build attempt ${attempt}/${MAX_BUILD_ATTEMPTS} failed`);
        logger.error(error instanceof Error ? error : String(error));
        if (attempt < MAX_BUILD_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, BUILD_RETRY_DELAY_MS));
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Message text index failed to build");
  };

  private build = async () => {
    const state = this.initializeState();
    if (state.complete) {
      logger.info(`Message text index is ready through ROWID ${state.last_rowid}`);
      return;
    }

    logger.info(
      `Building message text index from ROWID ${state.last_rowid + 1} through ${state.source_max_rowid} in ${this.chunkSize}-row chunks`,
    );
    const selectBatch = this.database.prepare(
      `SELECT ROWID AS rowId, guid, text, attributedBody
       FROM message
       WHERE ROWID > ? AND ROWID <= ?
       ORDER BY ROWID
       LIMIT ?`,
    );
    // A partially built v2 projection still has a required hash column.
    // Finish it in place without invalidating the snapshot or its embeddings.
    const legacy = state.schema_version === 2;
    const insertProjection = this.database.prepare(
      legacy
        ? "INSERT INTO mimessage_text_projection(message_rowid, message_guid, text, text_hash) VALUES (?, ?, ?, ?)"
        : "INSERT INTO mimessage_text_projection(message_rowid, message_guid, text) VALUES (?, ?, ?)",
    );
    const insertFts = this.database.prepare("INSERT INTO message_fts(rowid, text, message_id) VALUES (?, ?, ?)");
    const updateProgress = this.database.prepare(
      `UPDATE mimessage_text_index_state
       SET last_rowid = ?, projected_message_count = ?
       WHERE singleton = 1`,
    );
    const commitBatch = this.database.transaction((rows: SourceMessage[], projectedCount: number) => {
      for (const { rowId, guid, text, attributedBody } of rows) {
        if (!guid) {
          continue;
        }
        const value =
          (text && stripMessagePlaceholders(text).trim()) || (attributedBody && getTextFromBuffer(attributedBody));
        if (!value) {
          continue;
        }
        if (legacy) {
          insertProjection.run(rowId, guid, value, createHash("sha256").update(value).digest("hex"));
        } else {
          insertProjection.run(rowId, guid, value);
        }
        insertFts.run(rowId, value, guid);
        projectedCount++;
      }
      updateProgress.run(rows[rows.length - 1].rowId, projectedCount);
      return projectedCount;
    });

    let lastRowId = state.last_rowid;
    let projectedMessageCount = state.projected_message_count;
    let rowsProcessed = 0;
    const startedAt = performance.now();
    while (lastRowId < state.source_max_rowid) {
      this.throwIfCancelled();
      const rows = selectBatch.all(lastRowId, state.source_max_rowid, this.chunkSize) as SourceMessage[];
      if (!rows.length) {
        break;
      }

      projectedMessageCount = commitBatch(rows, projectedMessageCount);
      lastRowId = rows[rows.length - 1].rowId;
      rowsProcessed += rows.length;
      if (rowsProcessed % 25_000 < this.chunkSize) {
        logger.info(`Message text index processed ${rowsProcessed} rows this run (through ROWID ${lastRowId})`);
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    this.throwIfCancelled();
    this.database
      .prepare("UPDATE mimessage_text_index_state SET last_rowid = ?, complete = 1 WHERE singleton = 1")
      .run(state.source_max_rowid);
    logger.info(`Message text index completed ${rowsProcessed} rows in ${Math.round(performance.now() - startedAt)}ms`);
  };

  private initializeState = (): IndexState => {
    const sourceStats = this.database
      .prepare(
        "SELECT (SELECT COALESCE(MAX(ROWID), 0) FROM message) AS max_rowid, COUNT(*) AS message_count FROM message",
      )
      .get() as SourceStats;
    const hasCurrentStateSchema = this.tableHasColumns("mimessage_text_index_state", [
      "singleton",
      "schema_version",
      "last_rowid",
      "source_max_rowid",
      "source_message_count",
      "projected_message_count",
      "source_fingerprint",
      "complete",
    ]);
    const hasCurrentProjectionSchema = this.tableHasColumns("mimessage_text_projection", [
      "message_rowid",
      "message_guid",
      "text",
    ]);
    const hasCurrentFtsSchema = this.tableHasColumns("message_fts", ["text", "message_id"]);
    if (!hasCurrentStateSchema || !hasCurrentProjectionSchema || !hasCurrentFtsSchema) {
      return this.resetIndex(sourceStats);
    }

    const state = this.readState();
    if (
      !state ||
      (state.schema_version !== INDEX_SCHEMA_VERSION && state.schema_version !== 2) ||
      (state.schema_version === 2 && !this.tableHasColumns("mimessage_text_projection", ["text_hash"])) ||
      !state.source_fingerprint ||
      state.source_max_rowid !== sourceStats.max_rowid ||
      state.source_message_count !== sourceStats.message_count ||
      state.last_rowid < 0 ||
      state.last_rowid > sourceStats.max_rowid ||
      (state.complete && state.last_rowid !== sourceStats.max_rowid)
    ) {
      return this.resetIndex(sourceStats);
    }

    // Scan FTS once, using integer primary key lookups on the projection.
    // Equal totals alone would miss a dropped row replaced by an unrelated one.
    const counts = this.database
      .prepare<[], { projected: number; indexed: number; matched: number; last: number }>(`
      SELECT (SELECT COUNT(*) FROM mimessage_text_projection) AS projected,
             (SELECT COALESCE(MAX(message_rowid), 0) FROM mimessage_text_projection) AS last,
             COUNT(*) AS indexed, COUNT(p.message_rowid) AS matched
      FROM message_fts AS f
      LEFT JOIN mimessage_text_projection AS p ON p.message_rowid = f.rowid
    `)
      .get()!;
    return counts.projected === state.projected_message_count &&
      counts.indexed === counts.projected &&
      counts.matched === counts.projected &&
      counts.last <= state.last_rowid
      ? state
      : this.resetIndex(sourceStats);
  };

  private resetIndex = (sourceStats: SourceStats): IndexState => {
    return this.database.transaction(() => {
      dropIndexTables(this.database);
      this.database.exec(`
        CREATE TABLE mimessage_text_index_state (
          singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
          schema_version INTEGER NOT NULL,
          last_rowid INTEGER NOT NULL,
          source_max_rowid INTEGER NOT NULL,
          source_message_count INTEGER NOT NULL,
          projected_message_count INTEGER NOT NULL,
          source_fingerprint TEXT NOT NULL,
          complete INTEGER NOT NULL CHECK(complete IN (0, 1))
        );
        CREATE TABLE mimessage_text_projection (
          message_rowid INTEGER PRIMARY KEY,
          message_guid TEXT NOT NULL,
          text TEXT NOT NULL
        );
        CREATE VIRTUAL TABLE message_fts USING fts5(text, message_id UNINDEXED);
      `);
      return this.database
        .prepare<[number, number, number, string, number], IndexState>(
          `INSERT INTO mimessage_text_index_state(
             singleton, schema_version, last_rowid, source_max_rowid, source_message_count,
             projected_message_count, source_fingerprint, complete
           ) VALUES (1, ?, 0, ?, ?, 0, ?, ?) RETURNING *`,
        )
        .get(
          INDEX_SCHEMA_VERSION,
          sourceStats.max_rowid,
          sourceStats.message_count,
          randomUUID(),
          Number(sourceStats.message_count === 0),
        )!;
    })();
  };

  private tableHasColumns = (tableName: string, requiredColumns: string[]) => {
    const columns = this.database
      .prepare<[string], string>("SELECT name FROM pragma_table_info(?)")
      .pluck()
      .all(tableName);
    return requiredColumns.every((column) => columns.includes(column));
  };

  private getFilterSql = (filters: TextSearchFilters) => {
    const clauses: string[] = [];
    const parameters: number[] = [];
    if (filters.chatIds?.length) {
      clauses.push(
        `m.ROWID IN (SELECT message_id FROM chat_message_join WHERE chat_id IN (${placeholders(filters.chatIds)}))`,
      );
      parameters.push(...filters.chatIds);
    }
    if (filters.handleIds?.length) {
      clauses.push(`m.handle_id IN (${placeholders(filters.handleIds)})`);
      parameters.push(...filters.handleIds);
    }
    if (filters.startDate !== undefined) {
      clauses.push("m.date >= ?");
      parameters.push(filters.startDate);
    }
    if (filters.endDate !== undefined) {
      clauses.push("m.date < ?");
      parameters.push(filters.endDate);
    }
    return {
      sql: clauses.length ? ` AND ${clauses.join(" AND ")}` : "",
      parameters,
    };
  };

  private throwIfCancelled = () => {
    if (this.cancelRequested) {
      throw new TextIndexBuildCancelledError("Message text index build was cancelled");
    }
  };
}
