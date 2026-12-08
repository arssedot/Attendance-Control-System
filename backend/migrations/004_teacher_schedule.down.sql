DELETE FROM schedule WHERE group_id IS NULL;
DROP INDEX schedule_unn_teacher_event_idx;
DROP INDEX schedule_unn_linked_teacher_event_idx;
ALTER TABLE schedule
    DROP CONSTRAINT schedule_teacher_feed_group_check,
    DROP COLUMN unn_group_names,
    DROP COLUMN teacher_managed,
    ALTER COLUMN group_id SET NOT NULL;
