import { createWriteStream, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { threadId } from "node:worker_threads";
import winston from "winston";
import { appId } from "./constants";

const { combine, timestamp, printf, colorize, errors, splat } = winston.format;
const print = printf((info) => `[${info.timestamp}] [${info.level}] - ${info.stack ?? info.message}`);
const logDir = path.join(os.homedir(), "Library", "Logs", appId);
mkdirSync(logDir, { recursive: true });

const prefix = process.env.NODE_ENV === "production" ? "" : "dev-";
const worker = threadId ? `worker-${threadId}-` : "";
export const logPath = path.join(logDir, `${prefix}${worker}run-${new Date().toISOString()}.log`);
export const logStream = createWriteStream(logPath);
logStream.on("error", (error) => console.error("Unable to write the Mimessage log", error));

export default winston.createLogger({
  level: "debug",
  format: combine(errors({ stack: true }), splat(), timestamp({ format: "YYYY-MM-DD HH:mm:ss" })),
  transports: [
    new winston.transports.Console({ format: combine(colorize(), print) }),
    new winston.transports.Stream({ stream: logStream, format: print }),
  ],
});
