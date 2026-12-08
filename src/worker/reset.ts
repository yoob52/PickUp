import type { SqliteDatabase } from "./sqlite";

export function resetLocalStore(db: SqliteDatabase): void {
  db.transaction(() => {
    db.exec(`
      UPDATE app_state SET
        revision = revision + 1,
        next_up_task_id = NULL, next_up_version = next_up_version + 1, next_up_hlc = '',
        draft_title = '', draft_note = '', draft_version = draft_version + 1,
        preferences_json = '{}', preferences_version = preferences_version + 1;
      DELETE FROM external_links;
      DELETE FROM breakpoints;
      DELETE FROM task_transitions;
      DELETE FROM tasks;
      DELETE FROM command_receipts;
      DELETE FROM sync_dirty;
      DELETE FROM sync_changes;
      DELETE FROM sync_uploads;
      DELETE FROM sync_outbox;
      DELETE FROM sync_config;
      DELETE FROM sync_destination;
      DELETE FROM account_signup;
      DELETE FROM notion_daily_exports;
      DELETE FROM integration_daily_exports;
      DELETE FROM notion_config;
      INSERT INTO notion_config(singleton) VALUES (1);
      DELETE FROM obsidian_config;
      INSERT INTO obsidian_config(singleton) VALUES (1);
      DELETE FROM ai_config;
      INSERT INTO ai_config(singleton) VALUES (1);
      UPDATE integration_settings SET enabled = 0, updated_at = 0;
      DELETE FROM sqlite_sequence;
    `);
    db.prepare("UPDATE sync_device SET id = ?, last_hlc = NULL").run(
      crypto.randomUUID(),
    );
  })();
}
