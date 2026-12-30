import type { Database } from "better-sqlite3";

const APPLE_EPOCH_MS = 978_307_200_000;
export const toAppleDate = (date: Date) => (date.getTime() - APPLE_EPOCH_MS) * 1_000_000;
export const fromAppleDate = (nanos: number) => new Date(nanos / 1_000_000 + APPLE_EPOCH_MS);
export const NULL_MESSAGE_DATE_SQL = "-9223372036854775808";

export const yearRange = (year: number) => ({
  startDate: toAppleDate(new Date(year, 0, 1)),
  endDate: toAppleDate(new Date(year + 1, 0, 1)),
});

export const containsPattern = (value: string) => `%${value.replace(/[\\%_]/g, "\\$&")}%`;

// Older backups lack some reply, attachment and filtering metadata. Supply
// defaults on this connection only, leaving the snapshot itself unchanged.
export function addMissingMessageColumns(db: Database) {
  const optional = {
    chat: ["is_blackholed", "is_filtered", "last_read_message_timestamp"],
    message: [
      "associated_message_type",
      "balloon_bundle_id",
      "date_delivered",
      "date_read",
      "error",
      "group_action_type",
      "group_title",
      "handle_id",
      "is_delivered",
      "is_read",
      "is_spam",
      "item_type",
      "other_handle",
      "payload_data",
      "service",
      "share_direction",
      "thread_originator_guid",
      "thread_originator_part",
      "type",
    ],
    attachment: ["mime_type", "transfer_name"],
  };
  const names = db.prepare<[string], string>("SELECT lower(name) FROM pragma_table_info(?)").pluck();
  for (const [table, columns] of Object.entries(optional)) {
    const present = new Set(names.all(table));
    const defaults = columns
      .filter((name) => !present.has(name))
      .map((name) => `${name === "item_type" || name === "associated_message_type" ? "0" : "NULL"} AS ${name}`);
    if (present.size && defaults.length) {
      db.exec(`CREATE TEMP VIEW ${table} AS SELECT ROWID, *, ${defaults.join(", ")} FROM main.${table}`);
    }
  }
}
