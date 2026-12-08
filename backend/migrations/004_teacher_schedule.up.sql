ALTER TABLE schedule
    ALTER COLUMN group_id DROP NOT NULL,
    ADD COLUMN unn_group_names text,
    ADD COLUMN teacher_managed boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT schedule_teacher_feed_group_check
        CHECK (group_id IS NOT NULL OR (teacher_id IS NOT NULL AND unn_event_id IS NOT NULL));

CREATE UNIQUE INDEX schedule_unn_teacher_event_idx ON schedule (teacher_id, unn_event_id) WHERE group_id IS NULL;
CREATE INDEX schedule_unn_linked_teacher_event_idx ON schedule (teacher_id, unn_event_id)
    WHERE group_id IS NOT NULL AND unn_event_id IS NOT NULL AND NOT unn_cancelled;
