import argparse
import logging
import os
from collections import defaultdict
from datetime import date, datetime, time, timedelta
from time import monotonic, sleep
from uuid import UUID, uuid4

import psycopg
from psycopg.rows import dict_row

from .config import MOSCOW
from .unn_source import Lesson, SourceError, UnnSchedule, external_id, monday, normalized
from .unn_weeks import claim_week, finish_week, request_week

LOG = logging.getLogger("attendance.unn")
NETWORK_ERRORS = (OSError, SourceError, UnicodeError)
REQUEST_PAUSE = 0.3


def building_key(name: str) -> str:
    return normalized(name).casefold()


def save_english(conn: psycopg.Connection, lessons: list[Lesson]):
    translations = {(kind, original): value for lesson in lessons for kind, original, value in lesson.english}
    with conn.cursor() as cursor:
        cursor.executemany(
            """
            INSERT INTO unn_english_text (kind, original, translation) VALUES (%s, %s, %s)
            ON CONFLICT (kind, original) DO UPDATE SET translation = excluded.translation
            WHERE unn_english_text.translation IS DISTINCT FROM excluded.translation
            """,
            [(kind, original, translations[kind, original]) for kind, original in sorted(translations)],
        )


def reconcile(
    conn: psycopg.Connection, group: dict, week: date, lessons: list[Lesson],
    teacher_events: dict[int, set[int]],
) -> tuple[int, int]:
    """Atomically reconcile one valid response, keeping established attendance sessions attached."""
    with conn.transaction():
        bound = conn.execute(
            "SELECT unn_id, unn_code FROM groups WHERE id = %s FOR UPDATE",
            (group["id"],),
        ).fetchone()
        if bound != {key: group[key] for key in ("unn_id", "unn_code")}:
            raise SourceError("Group binding changed during sync")
        save_english(conn, lessons)

        owners: dict[int, list[UUID]] = defaultdict(list)
        for row in conn.execute("SELECT id, unn_id FROM users WHERE unn_id IS NOT NULL FOR SHARE"):
            for event_id in teacher_events.get(row["unn_id"], ()):
                owners[event_id].append(row["id"])
        buildings = {
            row["unn_name"]: row["id"]
            for row in conn.execute("SELECT id, unn_name FROM buildings WHERE unn_name IS NOT NULL")
        }
        start = datetime.combine(week, time.min, MOSCOW)
        end = start + timedelta(days=7)
        active_ids = {lesson.id for lesson in lessons}
        rows = conn.execute(
            """
            SELECT id, unn_event_id, teacher_managed FROM schedule
            WHERE group_id = %s AND unn_event_id IS NOT NULL
              AND ((starts_at >= %s AND starts_at < %s) OR unn_event_id = ANY(%s))
            ORDER BY unn_event_id FOR UPDATE
            """,
            (group["id"], start, end, list(active_ids)),
        ).fetchall()
        protected = {row["id"] for row in rows if row["teacher_managed"]} | {
            row["schedule_id"] for row in conn.execute(
                "SELECT schedule_id FROM sessions WHERE schedule_id = ANY(%s)",
                ([row["id"] for row in rows],),
            )
        }
        existing = {row["unn_event_id"]: row["id"] for row in rows}
        changed = 0
        for lesson in lessons:
            if existing.get(lesson.id) in protected:
                continue
            teachers = owners[lesson.id]
            teacher = teachers[0] if len(teachers) == 1 else None
            changed += conn.execute(
                """
                INSERT INTO schedule
                    (id, group_id, unn_event_id, teacher_id, building_id, subject, room, starts_at, ends_at,
                     unn_teacher_name, unn_building_name)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (group_id, unn_event_id) DO UPDATE SET
                    teacher_id = excluded.teacher_id, building_id = excluded.building_id,
                    subject = excluded.subject, room = excluded.room, starts_at = excluded.starts_at,
                    ends_at = excluded.ends_at, unn_teacher_name = excluded.unn_teacher_name,
                    unn_building_name = excluded.unn_building_name, unn_cancelled = false
                WHERE (schedule.teacher_id, schedule.building_id, schedule.subject, schedule.room,
                       schedule.starts_at, schedule.ends_at, schedule.unn_teacher_name,
                       schedule.unn_building_name, schedule.unn_cancelled) IS DISTINCT FROM
                      (excluded.teacher_id, excluded.building_id, excluded.subject, excluded.room,
                       excluded.starts_at, excluded.ends_at, excluded.unn_teacher_name,
                       excluded.unn_building_name, false)
                """,
                (
                    uuid4(), group["id"], lesson.id, teacher, buildings.get(building_key(lesson.building)),
                    lesson.subject, lesson.room, lesson.starts_at, lesson.ends_at, lesson.teacher, lesson.building,
                ),
            ).rowcount
        missing = [row["id"] for row in rows if row["unn_event_id"] not in active_ids and row["id"] not in protected]
        cancelled = conn.execute(
            "UPDATE schedule SET unn_cancelled = true WHERE id = ANY(%s) AND NOT unn_cancelled", (missing,),
        ).rowcount
        return changed, cancelled


def bound_groups(conn: psycopg.Connection) -> list[dict]:
    return conn.execute(
        "SELECT id, unn_id, unn_code FROM groups WHERE unn_id IS NOT NULL ORDER BY unn_id",
    ).fetchall()


def reconcile_teacher(conn: psycopg.Connection, teacher: dict, week: date, lessons: list[Lesson]):
    begin = datetime.combine(week, time.min, MOSCOW)
    with conn.transaction():
        if not conn.execute(
            "SELECT id FROM users WHERE id = %s AND unn_id = %s FOR SHARE",
            (teacher["id"], teacher["unn_id"]),
        ).fetchone():
            raise SourceError("Teacher binding changed during sync")
        save_english(conn, lessons)
        for lesson in lessons:
            conn.execute(
                """
                INSERT INTO schedule
                    (id, teacher_id, unn_event_id, subject, room, starts_at, ends_at,
                     unn_teacher_name, unn_building_name, unn_group_names)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (teacher_id, unn_event_id) WHERE group_id IS NULL DO UPDATE SET
                    subject = excluded.subject, room = excluded.room, starts_at = excluded.starts_at,
                    ends_at = excluded.ends_at, unn_teacher_name = excluded.unn_teacher_name,
                    unn_building_name = excluded.unn_building_name, unn_group_names = excluded.unn_group_names,
                    unn_cancelled = false
                WHERE NOT schedule.teacher_managed
                """,
                (uuid4(), teacher["id"], lesson.id, lesson.subject, lesson.room, lesson.starts_at,
                 lesson.ends_at, lesson.teacher, lesson.building, ", ".join(lesson.groups)),
            )
        conn.execute(
            """
            UPDATE schedule SET unn_cancelled = true
            WHERE teacher_id = %s AND group_id IS NULL AND starts_at >= %s AND starts_at < %s
              AND NOT unn_cancelled AND NOT teacher_managed AND NOT (unn_event_id = ANY(%s))
            """,
            (teacher["id"], begin, begin + timedelta(days=7), [lesson.id for lesson in lessons]),
        )


def cached_teacher_events(conn: psycopg.Connection, event_ids: list[int]) -> dict[int, set[int]]:
    events: dict[int, set[int]] = defaultdict(set)
    for row in conn.execute(
        """
        SELECT u.unn_id, s.unn_event_id FROM schedule s JOIN users u ON u.id = s.teacher_id
        WHERE s.group_id IS NULL AND s.unn_event_id = ANY(%s) AND NOT s.unn_cancelled AND u.unn_id IS NOT NULL
        """,
        (event_ids,),
    ):
        events[row["unn_id"]].add(row["unn_event_id"])
    return events


def refresh_group_owners(conn: psycopg.Connection, event_ids: list[int]):
    owners: dict[int, list[UUID]] = defaultdict(list)
    with conn.transaction():
        rows = conn.execute(
            """
            SELECT s.unn_event_id, s.teacher_id FROM schedule s JOIN users u ON s.teacher_id = u.id
            WHERE s.group_id IS NULL AND s.unn_event_id = ANY(%s) AND NOT s.unn_cancelled AND u.unn_id IS NOT NULL
            """,
            (event_ids,),
        )
        for row in rows:
            owners[row["unn_event_id"]].append(row["teacher_id"])
        linked = conn.execute(
            """
            SELECT id, unn_event_id FROM schedule
            WHERE group_id IS NOT NULL AND unn_event_id = ANY(%s) AND NOT unn_cancelled AND NOT teacher_managed
            ORDER BY group_id, unn_event_id FOR UPDATE
            """,
            (event_ids,),
        ).fetchall()
        for row in linked:
            matches = owners[row["unn_event_id"]]
            teacher_id = matches[0] if len(matches) == 1 else None
            conn.execute(
                """
                UPDATE schedule s SET teacher_id = %s
                WHERE id = %s AND teacher_id IS DISTINCT FROM %s
                  AND NOT EXISTS (SELECT 1 FROM sessions WHERE schedule_id = s.id)
                """,
                (teacher_id, row["id"], teacher_id),
            )


def import_requested_week(conn: psycopg.Connection, source: UnnSchedule, job: dict):
    kind, identifier, week = job["kind"], job["unn_id"], job["week"]
    query = "SELECT id, unn_id FROM users WHERE unn_id = %s" if kind == "teacher" else (
        "SELECT id, unn_id, unn_code FROM groups WHERE unn_id = %s"
    )
    target = conn.execute(query, (identifier,)).fetchone()
    if not target:
        finish_week(conn, kind, identifier, week, False)
        return
    try:
        if kind == "teacher":
            lessons = source.teacher_lessons(week, identifier)
            begin = datetime.combine(week, time.min, MOSCOW)
            with conn.transaction():
                previous = conn.execute(
                    """
                    SELECT unn_event_id FROM schedule
                    WHERE teacher_id = %s AND group_id IS NULL AND starts_at >= %s AND starts_at < %s
                      AND NOT unn_cancelled
                    """,
                    (target["id"], begin, begin + timedelta(days=7)),
                ).fetchall()
                reconcile_teacher(conn, target, week, lessons)
                refresh_group_owners(conn, list({item.id for item in lessons} | {r["unn_event_id"] for r in previous}))
                memberships = {code for lesson in lessons for code in lesson.groups}
                for group in conn.execute("SELECT unn_id FROM groups WHERE unn_code = ANY(%s)", (list(memberships),)):
                    request_week(conn, "group", group["unn_id"], week)
                finish_week(conn, kind, identifier, week, True)
        else:
            lessons = source.group_week(week, identifier, target["unn_code"])
            with conn.transaction():
                reconcile(conn, target, week, lessons, cached_teacher_events(conn, [item.id for item in lessons]))
                finish_week(conn, kind, identifier, week, True)
        LOG.info("UNN %s=%s week=%s lessons=%s", kind, identifier, week, len(lessons))
    except (*NETWORK_ERRORS, psycopg.Error) as error:
        finish_week(conn, kind, identifier, week, False)
        LOG.warning(
            "UNN %s=%s week=%s error=%s", kind, identifier, week,
            error if isinstance(error, SourceError) else type(error).__name__,
        )


def enqueue_current_weeks(conn: psycopg.Connection):
    week = monday(datetime.now(MOSCOW).date())
    conn.execute(
        """
        INSERT INTO unn_weeks (kind, unn_id, week, requested_at)
        SELECT bindings.kind, bindings.unn_id, weeks.week, now()
        FROM (
            SELECT 'teacher' AS kind, unn_id FROM users WHERE unn_id IS NOT NULL
            UNION ALL
            SELECT 'group', unn_id FROM groups WHERE unn_id IS NOT NULL
        ) bindings CROSS JOIN (VALUES (%s), (%s)) AS weeks(week)
        ON CONFLICT (kind, unn_id, week) DO UPDATE SET requested_at = now(), available_at = now(), failed_at = NULL
        WHERE unn_weeks.requested_at IS NULL AND unn_weeks.available_at <= now()
        """,
        (week, week + timedelta(days=7)),
    )


def sync(conn: psycopg.Connection, source: UnnSchedule, first_week: date, weeks: int) -> bool:
    groups = bound_groups(conn)
    teachers = conn.execute("SELECT id, unn_id FROM users WHERE unn_id IS NOT NULL ORDER BY unn_id").fetchall()
    complete = True
    for offset in range(weeks):
        week = first_week + timedelta(weeks=offset)
        teacher_events = {}
        for teacher in teachers:
            try:
                identifier = teacher["unn_id"]
                lessons = source.teacher_lessons(week, identifier)
                reconcile_teacher(conn, teacher, week, lessons)
                finish_week(conn, "teacher", identifier, week, True)
                teacher_events[identifier] = {lesson.id for lesson in lessons}
                LOG.info("UNN teacher=%s week=%s lessons=%d", identifier, week, len(lessons))
            except (*NETWORK_ERRORS, psycopg.Error) as error:
                LOG.warning(
                    "UNN teacher=%s week=%s error=%s", identifier, week,
                    error if isinstance(error, SourceError) else type(error).__name__,
                )
                complete = False
            finally:
                sleep(REQUEST_PAUSE)
        if len(teacher_events) != len(teachers):
            continue

        for group in groups:
            try:
                lessons = source.group_week(week, group["unn_id"], group["unn_code"])
                changed, cancelled = reconcile(conn, group, week, lessons, teacher_events)
                finish_week(conn, "group", group["unn_id"], week, True)
                LOG.info(
                    "UNN group=%s week=%s lessons=%d updated=%d cancelled=%d",
                    group["unn_code"], week, len(lessons), changed, cancelled,
                )
            except (*NETWORK_ERRORS, psycopg.Error) as error:
                LOG.warning(
                    "UNN sync failed group=%s week=%s error=%s", group["unn_code"], week,
                    error if isinstance(error, SourceError) else type(error).__name__,
                )
                complete = False
            finally:
                sleep(REQUEST_PAUSE)
    return complete


def bind_group(conn: psycopg.Connection, unn_id: int, code: str, local_name: str | None):
    name = normalized(local_name) if local_name else code
    if not name:
        raise SourceError("Local group name is empty")
    result = conn.execute(
        """
        INSERT INTO groups (id, name, unn_id, unn_code) VALUES (%s, %s, %s, %s)
        ON CONFLICT (name) DO UPDATE SET unn_id = excluded.unn_id, unn_code = excluded.unn_code
        WHERE groups.unn_id IS NULL OR groups.unn_id = excluded.unn_id
        """,
        (uuid4(), name, unn_id, code),
    )
    if not result.rowcount:
        raise SourceError("Local group is already linked to a different UNN group")


def configure(conn: psycopg.Connection, args, source: UnnSchedule, today: date):
    if args.command == "bind-group":
        code = source.catalog("group", today).get(args.identifier)
        if not code:
            raise SourceError("UNN group not found")
        bind_group(conn, args.identifier, code, args.local_name)
    elif args.command == "bind-teacher":
        if args.identifier not in source.catalog("teacher", today):
            raise SourceError("UNN teacher not found")
        updated = conn.execute(
            "UPDATE users SET unn_id = %s WHERE login = %s AND role = 'ROLE_TEACHER'",
            (args.identifier, args.login.lower()),
        )
        if not updated.rowcount:
            raise SourceError("Local teacher account not found")
    elif args.command == "bind-building":
        source_name = building_key(args.source_name)
        if not source_name:
            raise SourceError("Source building name is empty")
        updated = conn.execute(
            "UPDATE buildings SET unn_name = %s WHERE name = %s",
            (source_name, args.local_name),
        )
        if not updated.rowcount:
            raise SourceError("Local building not found")


def main():
    parser = argparse.ArgumentParser(description="Synchronize the official UNN schedule")
    commands = parser.add_subparsers(dest="command", required=True)
    catalog = commands.add_parser("catalog")
    catalog.add_argument("kind", choices=("group", "teacher"))
    catalog.add_argument("search")
    group = commands.add_parser("bind-group")
    group.add_argument("identifier", type=external_id)
    group.add_argument("--local-name")
    teacher = commands.add_parser("bind-teacher")
    teacher.add_argument("login")
    teacher.add_argument("identifier", type=external_id)
    building = commands.add_parser("bind-building")
    building.add_argument("local_name")
    building.add_argument("source_name")
    once = commands.add_parser("sync")
    once.add_argument("--date", type=date.fromisoformat)
    once.add_argument("--weeks", type=int, default=2, metavar="1–52")
    worker = commands.add_parser("worker")
    worker.add_argument("--interval", type=int, default=1800)
    args = parser.parse_args()
    if args.command == "sync" and not 1 <= args.weeks <= 52:
        parser.error("--weeks must be between 1 and 52")

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    source = UnnSchedule()
    today = datetime.now(MOSCOW).date()
    try:
        if args.command == "catalog":
            for identifier, label in source.catalog(args.kind, today).items():
                if args.search.casefold() in label.casefold():
                    print(f"{identifier}\t{label}")
            return
        dsn = os.environ["DATABASE_URL"]
        if args.command == "worker":
            if args.interval < 300:
                parser.error("worker interval must be at least 300 seconds")
            next_horizon = 0.0
            while True:
                try:
                    with psycopg.connect(dsn, row_factory=dict_row, autocommit=True, connect_timeout=5) as conn:
                        if monotonic() >= next_horizon:
                            enqueue_current_weeks(conn)
                            next_horizon = monotonic() + args.interval
                        job = claim_week(conn)
                        if job:
                            import_requested_week(conn, source, job)
                except psycopg.Error as error:
                    LOG.warning("UNN worker database failure error=%s", type(error).__name__)
                    job = None
                sleep(REQUEST_PAUSE if job else 2)
        else:
            with psycopg.connect(dsn, row_factory=dict_row, autocommit=True, connect_timeout=5) as conn:
                if args.command == "sync":
                    if not sync(conn, source, monday(args.date or today), args.weeks):
                        raise SystemExit(1)
                else:
                    configure(conn, args, source, today)
    except (*NETWORK_ERRORS, psycopg.Error) as error:
        LOG.error("UNN command failed: %s", error if isinstance(error, SourceError) else type(error).__name__)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
