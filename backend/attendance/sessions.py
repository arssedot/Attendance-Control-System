from datetime import datetime, timedelta
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Query, Request, Response

from .auth import Teacher
from .db import Db, database_time
from .domain import QrProof, qr_image, session_state, sign_qr, to_micros
from .errors import fail, session_missing
from .models import MarkLocation, RosterMark, SessionCreate, SessionPatch, SessionView

router = APIRouter()
SESSION_COLUMNS = "id, schedule_id, issued_at, expires_at, late_at, closed_at, qr_version"


def pagination(
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0, le=10_000)] = 0,
) -> tuple[int, int]:
    return limit, offset


Page = Annotated[tuple[int, int], Depends(pagination)]


def render_session(request: Request, row: dict, now: datetime) -> SessionView:
    state = session_state(row["closed_at"], row["expires_at"], now)
    image = None
    url = None
    if state == "ACTIVE":
        proof = QrProof(row["id"], row["qr_version"], to_micros(row["issued_at"]), to_micros(row["expires_at"]))
        token = sign_qr(proof, request.app.state.settings.qr_key)
        origin = request.app.state.settings.public_base_url or str(request.base_url).rstrip("/")
        url = f"{origin}/check-in#code={token}"
        image = qr_image(url)
    return SessionView.model_validate({**row, "state": state, "qr_image": image, "check_in_url": url, "server_time": now})


@router.post("/sessions", tags=["sessions"], status_code=201, responses={200: {"model": SessionView}})
def open_session(
    payload: SessionCreate, user: Teacher, conn: Db, request: Request, response: Response,
) -> SessionView:
    lesson = conn.execute(
        """
        SELECT sc.starts_at, sc.ends_at, sc.group_id, sc.building_id, sc.unn_event_id,
               sc.unn_cancelled, sc.teacher_managed, g.unn_id
        FROM schedule sc LEFT JOIN groups g ON g.id = sc.group_id
        WHERE sc.id = %s AND sc.teacher_id = %s FOR UPDATE OF sc
        """,
        (payload.schedule_id, user["id"]),
    ).fetchone()
    if lesson is None:
        fail(404, "SCHEDULE_NOT_FOUND", "Занятие недоступно.")
    existing = conn.execute(
        f"SELECT {SESSION_COLUMNS} FROM sessions WHERE schedule_id = %s", (payload.schedule_id,),
    ).fetchone()
    now = database_time(conn)
    if existing:
        response.status_code = 200
        return render_session(request, existing, now)
    if lesson["unn_cancelled"] or (
        lesson["unn_id"] is not None and lesson["unn_event_id"] is None and not lesson["teacher_managed"]
    ):
        fail(409, "SCHEDULE_UNAVAILABLE", "Занятие отсутствует в текущем расписании.")
    if lesson["group_id"] is None:
        fail(409, "GROUP_UNLINKED", "Для занятия ещё не подключена учебная группа.")
    if lesson["building_id"] is None:
        fail(409, "GEOZONE_UNCONFIGURED", "Для корпуса занятия ещё не настроена геозона.")
    if not payload.open_now and not lesson["starts_at"] <= now < lesson["ends_at"]:
        fail(409, "OUTSIDE_LESSON", "Регистрацию можно открыть во время занятия.")
    expires_at = now + timedelta(minutes=payload.ttl_minutes)
    row = conn.execute(
        f"""
        INSERT INTO sessions (id, schedule_id, issued_at, expires_at, late_at, qr_version)
        VALUES (%s, %s, %s, %s, %s, %s) RETURNING {SESSION_COLUMNS}
        """,
        (
            uuid4(), payload.schedule_id, now,
            expires_at if payload.open_now else min(expires_at, lesson["ends_at"]),
            lesson["starts_at"] + timedelta(minutes=payload.late_after_minutes), uuid4(),
        ),
    ).fetchone()
    return render_session(request, row, now)


def owned_session(session_id: UUID, teacher_id: UUID, conn: Db, write: bool = False) -> dict:
    lock = "FOR UPDATE OF se" if write else ""
    row = conn.execute(
        f"""
        SELECT se.id, se.schedule_id, se.issued_at, se.expires_at, se.late_at,
               se.closed_at, se.qr_version, sc.starts_at, sc.ends_at
        FROM sessions se JOIN schedule sc ON sc.id = se.schedule_id
        WHERE se.id = %s AND sc.teacher_id = %s {lock}
        """,
        (session_id, teacher_id),
    ).fetchone()
    if row is None:
        session_missing()
    return row


@router.get("/sessions/{session_id}", tags=["sessions"])
def get_session(session_id: UUID, user: Teacher, conn: Db, request: Request) -> SessionView:
    row = owned_session(session_id, user["id"], conn)
    return render_session(request, row, database_time(conn))


@router.patch("/sessions/{session_id}", tags=["sessions"])
def update_session(
    session_id: UUID, payload: SessionPatch, user: Teacher, conn: Db, request: Request,
) -> SessionView:
    row = owned_session(session_id, user["id"], conn, write=True)
    now = database_time(conn)
    if payload.close:
        row = conn.execute(
            f"UPDATE sessions SET closed_at = COALESCE(closed_at, %s) WHERE id = %s RETURNING {SESSION_COLUMNS}",
            (now, session_id),
        ).fetchone()
        return render_session(request, row, now)
    if not payload.renew and (row["closed_at"] or now >= row["ends_at"]):
        fail(409, "SESSION_CLOSED", "Регистрация завершена.")
    expires_at = row["expires_at"]
    if payload.ttl_minutes is not None:
        expires_at = now + timedelta(minutes=payload.ttl_minutes)
        if not payload.renew:
            expires_at = min(expires_at, row["ends_at"])
    if expires_at <= now:
        fail(409, "SESSION_EXPIRED", "Срок истёк. Укажите новый интервал регистрации.")
    late_at = row["late_at"]
    if payload.late_after_minutes is not None:
        late_at = row["starts_at"] + timedelta(minutes=payload.late_after_minutes)
    row = conn.execute(
        f"""
        UPDATE sessions SET issued_at = %s, expires_at = %s, late_at = %s, qr_version = %s, closed_at = NULL
        WHERE id = %s RETURNING {SESSION_COLUMNS}
        """,
        (now, expires_at, late_at, uuid4(), session_id),
    ).fetchone()
    return render_session(request, row, now)


@router.get("/sessions/{session_id}/attendance", tags=["sessions"])
def roster(session_id: UUID, user: Teacher, conn: Db, page: Page) -> list[RosterMark]:
    owned_session(session_id, user["id"], conn)
    rows = conn.execute(
        """
        SELECT a.session_id, se.schedule_id, a.created_at, a.method, a.status, a.student_id,
               u.display_name AS student_name, geo.session_id IS NOT NULL AS has_location
        FROM attendance a JOIN users u ON u.id = a.student_id JOIN sessions se ON se.id = a.session_id
        LEFT JOIN attendance_geolocations geo ON geo.session_id = a.session_id AND geo.student_id = a.student_id
        WHERE a.session_id = %s ORDER BY a.created_at, a.student_id LIMIT %s OFFSET %s
        """,
        (session_id, *page),
    ).fetchall()
    return [RosterMark.model_validate(row) for row in rows]


@router.get("/sessions/{session_id}/attendance/{student_id}/location", tags=["sessions"], response_model_exclude_none=True)
def mark_location(session_id: UUID, student_id: UUID, user: Teacher, conn: Db) -> MarkLocation:
    owned_session(session_id, user["id"], conn)
    row = conn.execute(
        """
        SELECT geo.latitude, geo.longitude, geo.horizontal_accuracy, b.name AS building_name,
               COALESCE(unn_english('building', sc.unn_building_name), unn_english('building', b.name)) AS building_name_en
        FROM attendance_geolocations geo
        JOIN sessions se ON se.id = geo.session_id
        JOIN schedule sc ON sc.id = se.schedule_id
        JOIN buildings b ON b.id = sc.building_id
        WHERE geo.session_id = %s AND geo.student_id = %s
        """,
        (session_id, student_id),
    ).fetchone()
    if row is None:
        fail(404, "LOCATION_NOT_FOUND", "Для этой отметки координаты недоступны.")
    return MarkLocation.model_validate(row)
