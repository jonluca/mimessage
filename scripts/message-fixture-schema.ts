export const chatSchema = `
    CREATE TABLE chat (
      guid TEXT, chat_identifier TEXT, display_name TEXT,
      is_blackholed INTEGER DEFAULT 0, is_filtered INTEGER DEFAULT 0,
      last_read_message_timestamp INTEGER
    );
    CREATE TABLE handle (id TEXT);
    CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
`;

// Deliberately omit optional fields to cover imports from older systems.
export const messageSchema = `
    CREATE TABLE message (
      guid TEXT NOT NULL,
      attributedBody BLOB,
      balloon_bundle_id TEXT,
      date INTEGER,
      date_delivered INTEGER,
      date_read INTEGER,
      group_action_type INTEGER DEFAULT 0,
      group_title TEXT,
      other_handle INTEGER DEFAULT 0,
      handle_id INTEGER,
      is_from_me INTEGER DEFAULT 0,
      is_delivered INTEGER DEFAULT 0,
      is_read INTEGER DEFAULT 1,
      item_type INTEGER DEFAULT 0,
      error INTEGER DEFAULT 0,
      payload_data BLOB,
      share_direction INTEGER,
      service TEXT,
      text TEXT,
      thread_originator_guid TEXT,
      thread_originator_part TEXT,
      type INTEGER DEFAULT 0,
      associated_message_type INTEGER DEFAULT 0
    );
    CREATE TABLE chat_message_join (
      chat_id INTEGER NOT NULL,
      message_id INTEGER NOT NULL,
      message_date INTEGER,
      PRIMARY KEY (chat_id, message_id)
    );
    CREATE TABLE message_attachment_join (
      message_id INTEGER NOT NULL,
      attachment_id INTEGER NOT NULL,
      PRIMARY KEY (message_id, attachment_id)
    );
    CREATE TABLE attachment (
      mime_type TEXT,
      filename TEXT,
      transfer_name TEXT
    );
`;
