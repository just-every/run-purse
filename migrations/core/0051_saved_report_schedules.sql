CREATE TABLE p_saved_report_schedules (
    business TEXT NOT NULL,
    report_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    cadence TEXT NOT NULL CHECK(cadence IN ('off','weekly','monthly')),
    next_at INTEGER,
    CHECK((cadence='off') = (next_at IS NULL)),
    PRIMARY KEY(business, report_id)
);

CREATE INDEX p_saved_report_schedules_due ON p_saved_report_schedules(business, next_at);

CREATE TRIGGER p_saved_report_schedule_delete AFTER DELETE ON p_records
WHEN OLD.kind='savedReport'
BEGIN
    DELETE FROM p_saved_report_schedules WHERE business=OLD.business AND report_id=OLD.id;
END;

CREATE TRIGGER p_saved_report_schedule_actor_change AFTER UPDATE OF value ON p_records
WHEN OLD.kind='savedReport' AND json_extract(OLD.value,'$.actor') IS NOT json_extract(NEW.value,'$.actor')
BEGIN
    DELETE FROM p_saved_report_schedules WHERE business=OLD.business AND report_id=OLD.id;
END;
