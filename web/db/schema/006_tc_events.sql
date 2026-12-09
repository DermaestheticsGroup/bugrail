-- Test case runs and review decisions, insert-only: state, court and metrics are derived from these rows, never stored.
-- server_at is stamped by the server on accept, so metrics use one clock even when a device clock is off.
CREATE TABLE IF NOT EXISTS tc_events (
  id TEXT PRIMARY KEY, testcase_id TEXT, kind TEXT, at TEXT, server_at TEXT, email TEXT, status TEXT,
  evidence TEXT, decision TEXT, reason TEXT, note TEXT, server_seq INTEGER
);
CREATE INDEX IF NOT EXISTS tc_events_seq ON tc_events(server_seq);
CREATE INDEX IF NOT EXISTS tc_events_tc ON tc_events(testcase_id);
