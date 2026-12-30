import type { Chat, Message } from "../../src/interfaces";
import { decodeMessageBuffer } from "./buffer";

export type ExportFormat = "csv" | "json" | "txt";

function csvCell(value: string | Date | null | undefined) {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (!value) {
    return "";
  }
  // Spreadsheet programs can interpret message text and phone numbers as formulas.
  const text = /^[\s\p{Cc}]*[=+@-]/u.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

interface TranscriptMessage extends Pick<
  Message,
  "handle_id" | "is_from_me" | "text" | "date_obj" | "date_obj_read" | "date_obj_delivered"
> {
  attributedBody?: Uint8Array | null;
  payload_data?: Uint8Array | null;
  attachmentMessages?: TranscriptMessage[];
}

function withMetadata(message: TranscriptMessage): object {
  // Worker threads deliver Buffer values as Uint8Array. Only decode the two
  // binary fields and don't walk every byte of unrecognized payloads.
  return {
    ...message,
    attributedBody: message.attributedBody && decodeMessageBuffer(message.attributedBody),
    payload_data: message.payload_data && decodeMessageBuffer(message.payload_data),
    attachmentMessages: message.attachmentMessages?.map(withMetadata),
  };
}

export function* transcript(
  messages: TranscriptMessage[],
  handles: Chat["handles"],
  format: ExportFormat,
  fullExport: boolean,
) {
  const names = new Map(
    handles.map(({ ROWID, id, contact }) => {
      const name = contact?.parsedName;
      return [ROWID, name ? `${id} (${name})` : id];
    }),
  );
  if (format === "csv") {
    yield "text,date,date_read,date_delivered,from";
  } else if (format === "json") {
    yield "[";
  }
  for (const [index, message] of messages.entries()) {
    const from = message.is_from_me ? "Me" : (names.get(message.handle_id) ?? "Unknown");
    const { text, date_obj: date, date_obj_read: date_read, date_obj_delivered: date_delivered } = message;
    if (format === "txt") {
      yield `${from}${date ? ` on ${date}` : ""}: ${text ?? ""}\n\n`;
    } else if (format === "csv") {
      yield "\n" + [text, date, date_read, date_delivered, from].map(csvCell).join(",");
    } else {
      const row = fullExport ? withMetadata(message) : { text, date, date_read, date_delivered, from };
      const json = JSON.stringify(row, (_key, value) => (typeof value === "bigint" ? String(value) : value), 2);
      yield (index ? ",\n" : "\n") + json.replace(/^/gm, "  ");
    }
  }
  if (format === "json") {
    yield messages.length ? "\n]" : "]";
  }
}
