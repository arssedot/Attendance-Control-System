from datetime import date, datetime, time, timedelta
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Query

from .auth import CurrentUser, Teacher
from .config import MOSCOW
from .db import Db, database_time
from .domain import session_state
from .errors import fail
from .models import Lesson, LessonWrite, ScheduleOptions
from .sessions import Page
from .unn_source import monday
from .unn_weeks import State, request_week

router = APIRouter(tags=["schedule"])

LESSONS = """
    SELECT sc.id, sc.subject, sc.room, sc.starts_at, sc.ends_at, sc.group_id, sc.building_id, sc.teacher_managed,
           COALESCE(NULLIF(sc.unn_building_name, ''), b.name, 'Место не указано') AS building_name,
           COALESCE(unn_english('building', sc.unn_building_name), unn_english('building', b.name)) AS building_name_en,
           unn_english('subject', sc.subject) AS subject_en, unn_english('room', sc.room) AS room_en,
           COALESCE(g.unn_code, g.name, NULLIF(sc.unn_group_names, ''), 'Группа не указана') AS group_name,
           COALESCE(NULLIF(sc.unn_teacher_name, ''), u.display_name, 'Преподаватель не указан') AS teacher_name,
           CASE WHEN sc.unn_event_id IS NULL THEN 'LOCAL' ELSE 'UNN' END AS source,
           sc.building_id IS NOT NULL AS geozone_configured,
           b.max_accuracy_m,
           se.id AS session_id, se.expires_at, se.closed_at, a.student_id IS NOT NULL AS marked
    FROM schedule sc
    LEFT JOIN buildings b ON b.id = sc.building_id
    LEFT JOIN groups g ON g.id = sc.group_id
    LEFT JOIN users u ON u.id = sc.teacher_id
    LEFT JOIN sessions se ON se.schedule_id = sc.id
    LEFT JOIN attendance a ON a.session_id = se.id AND a.student_id = %s
"""


def lesson_view(row: dict, now: datetime) -> Lesson:
    state = session_state(row["closed_at"], row["expires_at"], now) if row["session_id"] else None
    return Lesson.model_validate({**row, "session_state": state})


@router.get("/schedule")
def schedule(
    conn: Db, user: CurrentUser, page: Page,
    day: Annotated[date | None, Query(alias="date")] = None,
    days: Annotated[int, Query(ge=1, le=7)] = 1,
) -> list[Lesson]:
    day = day or datetime.now(MOSCOW).date()
    if not 1970 <= day.year <= 9998:
        fail(422, "INVALID_DATE", "Дата выходит за допустимые границы.")
    start = datetime.combine(day, time.min, MOSCOW)
    owner_column = "sc.teacher_id" if user["role"] == "ROLE_TEACHER" else "sc.group_id"
    owner_id = user["id"] if user["role"] == "ROLE_TEACHER" else user["group_id"]
    now = database_time(conn)
    rows = conn.execute(
        LESSONS + f"""
        WHERE {owner_column} = %s AND sc.starts_at >= %s AND sc.starts_at < %s AND NOT sc.unn_cancelled
          AND (g.unn_id IS NULL OR sc.unn_event_id IS NOT NULL OR sc.teacher_managed OR se.id IS NOT NULL)
          AND (sc.group_id IS NOT NULL OR sc.teacher_managed OR NOT EXISTS (
              SELECT 1 FROM schedule linked
              WHERE linked.teacher_id = sc.teacher_id AND linked.unn_event_id = sc.unn_event_id
                AND linked.group_id IS NOT NULL AND NOT linked.unn_cancelled
          ))
        ORDER BY sc.starts_at, sc.id LIMIT %s OFFSET %s
        """,
        (user["id"], owner_id, start, start + timedelta(days=days), *page),
    ).fetchall()
    return [lesson_view(row, now) for row in rows]


@router.get("/schedule/options")
def options(conn: Db, user: Teacher) -> ScheduleOptions:
    groups = conn.execute("SELECT id, COALESCE(unn_code, name) AS name FROM groups ORDER BY name").fetchall()
    buildings = conn.execute("SELECT id, name, unn_english('building', name) AS name_en FROM buildings ORDER BY name").fetchall()
    return ScheduleOptions(groups=groups, buildings=buildings)


@router.post("/schedule/import")
def import_week(conn: Db, user: CurrentUser, week: date) -> dict[str, State]:
    if not 1970 <= week.year <= 9998:
        fail(422, "INVALID_DATE", "Дата выходит за допустимые границы.")
    if user["role"] == "ROLE_TEACHER":
        kind = "teacher"
        row = conn.execute("SELECT unn_id FROM users WHERE id = %s", (user["id"],)).fetchone()
    else:
        kind = "group"
        row = conn.execute("SELECT unn_id FROM groups WHERE id = %s", (user["group_id"],)).fetchone()
    return {"state": request_week(conn, kind, row["unn_id"], monday(week)) if row and row["unn_id"] else "LOCAL"}


def read_written_lesson(conn: Db, user: dict, lesson_id: UUID) -> Lesson:
    row = conn.execute(LESSONS + " WHERE sc.id = %s", (user["id"], lesson_id)).fetchone()
    return lesson_view(row, database_time(conn))


def validate_options(conn: Db, payload: LessonWrite):
    if payload.group_id and not conn.execute("SELECT 1 FROM groups WHERE id = %s", (payload.group_id,)).fetchone():
        fail(422, "GROUP_NOT_FOUND", "Выберите учебную группу из списка.")
    if payload.building_id and not conn.execute(
        "SELECT 1 FROM buildings WHERE id = %s", (payload.building_id,),
    ).fetchone():
        fail(422, "BUILDING_NOT_FOUND", "Выберите корпус из списка.")


@router.post("/schedule", status_code=201)
def add_lesson(payload: LessonWrite, user: Teacher, conn: Db) -> Lesson:
    if not payload.group_id or not payload.building_id:
        fail(422, "LESSON_LOCATION_REQUIRED", "Укажите учебную группу и корпус.")
    validate_options(conn, payload)
    lesson_id = uuid4()
    conn.execute(
        """
        INSERT INTO schedule (id, teacher_id, group_id, building_id, subject, room, starts_at, ends_at, teacher_managed)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, true)
        """,
        (lesson_id, user["id"], payload.group_id, payload.building_id, payload.subject, payload.room,
         payload.starts_at, payload.ends_at),
    )
    return read_written_lesson(conn, user, lesson_id)


@router.patch("/schedule/{lesson_id}")
def edit_lesson(lesson_id: UUID, payload: LessonWrite, user: Teacher, conn: Db) -> Lesson:
    lesson = conn.execute(
        """
        SELECT group_id, unn_event_id FROM schedule
        WHERE id = %s AND teacher_id = %s AND NOT unn_cancelled FOR UPDATE
        """,
        (lesson_id, user["id"]),
    ).fetchone()
    if not lesson:
        fail(404, "SCHEDULE_NOT_FOUND", "Занятие недоступно.")
    if conn.execute("SELECT 1 FROM sessions WHERE schedule_id = %s", (lesson_id,)).fetchone():
        fail(409, "SCHEDULE_HAS_SESSION", "Занятие можно изменить до первого выпуска QR.")
    if lesson["unn_event_id"] is not None and payload.group_id != lesson["group_id"]:
        fail(422, "IMPORTED_GROUP", "Учебная группа импортированного занятия задана расписанием ННГУ.")
    if lesson["unn_event_id"] is None and (not payload.group_id or not payload.building_id):
        fail(422, "LESSON_LOCATION_REQUIRED", "Укажите учебную группу и корпус.")
    validate_options(conn, payload)
    conn.execute(
        """
        UPDATE schedule SET group_id = %s,
            unn_building_name = CASE WHEN building_id IS DISTINCT FROM %s AND %s::uuid IS NOT NULL
                                    THEN NULL ELSE unn_building_name END,
            building_id = %s, subject = %s, room = %s,
            starts_at = %s, ends_at = %s, teacher_managed = true
        WHERE id = %s
        """,
        (payload.group_id, payload.building_id, payload.building_id, payload.building_id, payload.subject,
         payload.room, payload.starts_at, payload.ends_at, lesson_id),
    )
    return read_written_lesson(conn, user, lesson_id)
