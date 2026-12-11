CREATE TABLE telegram_accounts (
    telegram_id bigint PRIMARY KEY CHECK (telegram_id > 0),
    student_id uuid NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE
);
