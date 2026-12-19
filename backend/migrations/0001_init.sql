-- Times are Unix seconds in UTC.
CREATE TABLE tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,              -- Telegram user id, also the chat id
    title TEXT NOT NULL,
    description TEXT,
    priority INTEGER NOT NULL DEFAULT 2,   -- 1 high, 2 medium, 3 low
    done INTEGER NOT NULL DEFAULT 0,
    due_at INTEGER,
    remind_before INTEGER,                 -- minutes before due_at, NULL = no reminder
    remind_at INTEGER,                     -- due_at - remind_before * 60
    reminded INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE INDEX idx_tasks_user ON tasks (user_id);
CREATE INDEX idx_tasks_reminders ON tasks (remind_at)
    WHERE done = 0 AND reminded = 0 AND remind_at IS NOT NULL;
