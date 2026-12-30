import type { ModuleThread } from "electron-worker-threads";
import { spawn, Thread, Worker } from "electron-worker-threads";
import type { SQLDatabase } from "../data/database";
import { handleIpc } from "../ipc/ipc";
import db from "../data/database";
import { copyDbAtPath, localDbExists } from "../data/db-file-utils";
import isDev from "electron-is-dev";
import logger from "../utils/logger";
import type { EmbeddingsDatabase } from "../data/embeddings-database";
import { appMessagesDbCopy, messagesDb } from "../utils/constants";

const DATABASE_IPC_METHODS = [
  "initialize",
  "getChatList",
  "getEarliestMessageDate",
  "getMessagesPage",
  "searchMessagesForChatId",
  "calculateWrappedStats",
  "calculateSlowWrappedStats",
] as const satisfies ReadonlyArray<keyof ModuleThread<SQLDatabase>>;

class DbWorker {
  worker!: ModuleThread<SQLDatabase>;
  private embeddingsWorker?: Promise<ModuleThread<EmbeddingsDatabase>>;
  private readonly usesThreadWorkers = !isDev || !!process.env.DEV_WORKERS;
  private copyPromise?: Promise<void>;
  private copySource?: string;

  private spawnDatabaseWorker = () => spawn<SQLDatabase>(new Worker("workers/worker.js", { asar: true }));

  startWorker = async () => {
    this.worker = this.usesThreadWorkers ? await this.spawnDatabaseWorker() : db;
  };

  getEmbeddingsWorker = () => {
    // Ordinary browsing and text searches never use the vector database.
    // Share an in-flight start, and allow a retry if spawning fails.
    return (this.embeddingsWorker ??= this.startEmbeddingsWorker().catch((error) => {
      this.embeddingsWorker = undefined;
      throw error;
    }));
  };

  private async startEmbeddingsWorker(): Promise<ModuleThread<EmbeddingsDatabase>> {
    if (!this.usesThreadWorkers) {
      return (await import("../data/embeddings-database")).default;
    }
    return spawn<EmbeddingsDatabase>(new Worker("workers/embeddings-worker.js", { asar: true }));
  }

  stopWorker = async () => {
    await this.copyPromise?.catch(() => undefined);
    await Promise.allSettled([this.stop(this.worker), this.embeddingsWorker?.then((worker) => this.stop(worker))]);
    this.embeddingsWorker = undefined;
  };

  private async stop(worker: typeof this.worker | ModuleThread<EmbeddingsDatabase>) {
    if (!worker) {
      return;
    }
    try {
      await worker.terminate();
    } catch (error) {
      if (!this.usesThreadWorkers) {
        throw error;
      }
      logger.warn(`Database cleanup failed, forcing thread termination: ${String(error)}`);
    }
    // A replacement snapshot must never be installed while the old worker
    // can still access the file. Propagate any thread termination failure.
    if (this.usesThreadWorkers) {
      await Thread.terminate(worker);
    }
  }

  setupHandlers() {
    for (const method of DATABASE_IPC_METHODS) {
      handleIpc(method, async (...args: unknown[]) => {
        await this.copyPromise;
        const handler = this.worker[method] as (...handlerArgs: unknown[]) => unknown;
        return handler(...args);
      });
    }

    handleIpc("doesLocalDbCopyExist", () => !this.copyPromise && localDbExists());
    handleIpc("copyLocalDb", () => this.copyLocalDbFromPath());
  }

  private performLocalDbCopy = async (sourcePath: string) => {
    let stopped = false;
    try {
      await copyDbAtPath(sourcePath, appMessagesDbCopy, async () => {
        await this.stop(this.worker);
        stopped = true;
      });
    } finally {
      if (stopped) {
        // Reopen the previous copy after a failed rename, or the new one on
        // success. Keep the new worker reachable even if setup needs a retry.
        this.worker = this.usesThreadWorkers ? await this.spawnDatabaseWorker() : db;
        await this.worker.initialize();
      }
    }
  };

  copyLocalDbFromPath = (sourcePath = messagesDb) => {
    if (this.copyPromise && sourcePath !== this.copySource) {
      return Promise.reject(new Error("Another Messages library is already being imported"));
    }
    this.copySource = sourcePath;
    return (this.copyPromise ??= this.performLocalDbCopy(sourcePath).finally(() => {
      this.copyPromise = undefined;
      this.copySource = undefined;
    }));
  };
}
export default new DbWorker();
