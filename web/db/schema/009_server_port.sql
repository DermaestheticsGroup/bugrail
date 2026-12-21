-- Server-only. approval 0 turns test case review off for the workspace.
ALTER TABLE workspaces ADD COLUMN approval INTEGER;
-- When each user last opened the notification bell, so every device agrees.
CREATE TABLE IF NOT EXISTS notif_seen (user_id TEXT PRIMARY KEY, at TEXT);
