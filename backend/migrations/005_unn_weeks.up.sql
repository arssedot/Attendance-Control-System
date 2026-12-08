CREATE TABLE unn_weeks (
    kind text NOT NULL CHECK (kind IN ('teacher', 'group')),
    unn_id bigint NOT NULL CHECK (unn_id > 0),
    week date NOT NULL CHECK (extract(isodow FROM week) = 1),
    requested_at timestamptz,
    synced_at timestamptz,
    failed_at timestamptz,
    available_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, unn_id, week)
);

CREATE INDEX unn_weeks_pending_idx ON unn_weeks (available_at, requested_at DESC)
    WHERE requested_at IS NOT NULL;
CREATE INDEX schedule_unn_teacher_feed_event_idx ON schedule (unn_event_id)
    WHERE group_id IS NULL AND NOT unn_cancelled;
