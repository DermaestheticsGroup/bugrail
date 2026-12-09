-- Expected scope per test file: the modules (features) that must have test cases, and the coverage areas each must test
-- (e.g. Promotion: validasi, kalkulasi harga, jurnal). Without it the go-live report only knows modules that already have tests.
CREATE TABLE IF NOT EXISTS scope_items (
  id TEXT PRIMARY KEY, file_id TEXT, module TEXT, areas TEXT,
  hlc TEXT, deleted_at TEXT, updated_by TEXT, server_seq INTEGER
);
CREATE INDEX IF NOT EXISTS scope_items_seq ON scope_items(server_seq);
CREATE INDEX IF NOT EXISTS scope_items_file ON scope_items(file_id);
