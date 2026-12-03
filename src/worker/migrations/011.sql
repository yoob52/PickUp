CREATE INDEX IF NOT EXISTS ix_tasks_priority_eta ON tasks(priority, eta_at);

DROP TRIGGER IF EXISTS sync_content_update;
CREATE TRIGGER sync_content_update AFTER UPDATE OF title, note, priority, eta_at ON tasks
WHEN OLD.title IS NOT NEW.title
  OR OLD.note IS NOT NEW.note
  OR OLD.priority IS NOT NEW.priority
  OR OLD.eta_at IS NOT NEW.eta_at BEGIN
  INSERT OR IGNORE INTO sync_dirty VALUES ('task-content', NEW.id);
END;
