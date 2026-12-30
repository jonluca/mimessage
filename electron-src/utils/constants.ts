import os from "node:os";
import path from "node:path";
import packageJson from "../../package.json";

export const appId = packageJson.build.appId;
const library = path.join(os.homedir(), "Library");
const dataDirectory = path.join(library, "Application Support", appId);
export const messagesDb = path.join(library, "Messages", "chat.db");
export const appMessagesDbCopy = path.join(dataDirectory, "db.sqlite");
export const embeddingsDbPath = path.join(dataDirectory, "embeddings.sqlite");
