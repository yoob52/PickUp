ALTER TABLE obsidian_config ADD COLUMN daily_file_mode TEXT NOT NULL DEFAULT 'perDate'
  CHECK(daily_file_mode IN ('perDate', 'fixed'));
ALTER TABLE obsidian_config ADD COLUMN daily_fixed_path TEXT NOT NULL DEFAULT '';
