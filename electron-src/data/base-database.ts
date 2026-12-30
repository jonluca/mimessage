import { setTimeout as delay } from "node:timers/promises";
import SqliteDb, { type Database } from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";
import logger from "../utils/logger";

interface BaseDatabaseOptions {
  fileMustExist?: boolean;
  maxInitializationAttempts?: number;
  retryDelayMs?: number;
}

const debugLoggingEnabled = process.env.DEBUG_LOGGING === "true";

export class BaseDatabase<T> {
  dbWriter?: Kysely<T>;
  private nativeDb?: Database;
  private initializationPromise?: Promise<void>;
  private terminationPromise?: Promise<void>;

  constructor(
    readonly name: string,
    readonly path: string,
    private readonly postSetup?: (db: Database, ks: Kysely<T>) => Promise<void> | void,
    private readonly options: BaseDatabaseOptions = {},
  ) {}

  terminate = (): Promise<void> => {
    this.terminationPromise ??= this.close().finally(() => {
      this.terminationPromise = undefined;
    });
    return this.terminationPromise;
  };

  private async close() {
    await this.initializationPromise?.catch(() => undefined);
    const db = this.dbWriter;
    const nativeDb = this.nativeDb;
    this.dbWriter = this.nativeDb = undefined;
    try {
      await this.prepareForTermination();
    } finally {
      try {
        await db?.destroy();
      } finally {
        // Kysely only initializes its driver after the first query. Indexing
        // through the native handle alone leaves it open after destroy().
        if (nativeDb?.open) {
          nativeDb.close();
        }
      }
    }
  }

  initialize = (): Promise<void> => {
    if (this.terminationPromise) {
      return this.terminationPromise.then(this.initialize);
    }
    if (this.dbWriter) {
      return Promise.resolve();
    }
    this.initializationPromise ??= this.initializeWithRetries().finally(() => {
      this.initializationPromise = undefined;
    });
    return this.initializationPromise;
  };

  private async initializeWithRetries() {
    const { maxInitializationAttempts = 3, retryDelayMs = 750 } = this.options;
    for (let attempt = 1; attempt <= maxInitializationAttempts; attempt++) {
      if (this.terminationPromise) {
        break;
      }
      let sqliteDb: Database | undefined;
      try {
        sqliteDb = new SqliteDb(this.path, { fileMustExist: this.options.fileMustExist ?? false });
        const db = new Kysely<T>({
          dialect: new SqliteDialect({ database: sqliteDb }),
          log: (event) => {
            if (event.level === "error") {
              logger.error(event.error);
            } else if (debugLoggingEnabled) {
              // Bound parameters can contain entire private conversations.
              logger.debug(`[Query - ${event.queryDurationMillis.toFixed(2)}ms] ${event.query.sql}`);
            }
          },
        });
        await this.postSetup?.(sqliteDb, db);
        if (this.terminationPromise) {
          sqliteDb.close();
          break;
        }
        this.onInitialized(sqliteDb);
        this.nativeDb = sqliteDb;
        this.dbWriter = db;
        logger.info(`${this.name} initialized`);
        return;
      } catch (error) {
        if (sqliteDb?.open) {
          sqliteDb.close();
        }
        logger.error(`${this.name} initialization attempt ${attempt}/${maxInitializationAttempts} failed`);
        logger.error(error);
        if (attempt === maxInitializationAttempts) {
          const detail = error instanceof Error ? `: ${error.message}` : "";
          throw new Error(`${this.name} failed to initialize after ${attempt} attempts${detail}`, { cause: error });
        }
        await delay(retryDelayMs);
      }
    }
    throw new Error(`${this.name} initialization was cancelled`);
  }

  protected onInitialized(_sqliteDb: Database): void {}

  protected async prepareForTermination(): Promise<void> {}

  protected get sqlite(): Database {
    if (!this.nativeDb) {
      throw new Error(`${this.name} not initialized!`);
    }
    return this.nativeDb;
  }

  get db() {
    if (!this.dbWriter) {
      throw new Error(`${this.name} not initialized!`);
    }
    return this.dbWriter;
  }
}
