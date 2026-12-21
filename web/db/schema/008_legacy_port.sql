-- Severity and priority levels (Master > Severity & Priority). id = "<kind>:<code>", never reused for another level.
-- Bugs store the level name; sla_hours (priority only) suggests the due date.
CREATE TABLE IF NOT EXISTS bug_levels (
  id TEXT PRIMARY KEY, kind TEXT, name TEXT, sla_hours INTEGER, sort_order INTEGER,
  hlc TEXT, deleted_at TEXT, updated_by TEXT, server_seq INTEGER
);
CREATE INDEX IF NOT EXISTS bug_levels_seq ON bug_levels(server_seq);
-- JSON { from, to } when a test case's evidence changed.
ALTER TABLE activity_log ADD COLUMN evidence TEXT;
