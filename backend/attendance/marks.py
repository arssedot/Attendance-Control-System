from math import ceil
from uuid import UUID

from fastapi import APIRouter, Request

from .auth import Student
from .db import Db, database_time
from .domain import QrProof, distance_m, read_qr, to_micros
from .errors import fail, session_missing
from .models import Coordinates, GeoMark, HistoryMark, Mark, QrCode, QrMark, QrPreview
from .sessions import Page

router = APIRouter(tags=["attendance"])
MARK_COLUMNS = "session_id, created_at, method, status"


def existing_mark(conn: Db, session_id: UUID, student_id: UUID) -> dict | None:
    return conn.execute(
        f"SELECT {MARK_COLUMNS} FROM attendance WHERE session_id = %s AND student_id = %s",
        (session_id, student_id),
    ).fetchone()


def student_session(conn: Db, user: dict, target: UUID, *, by_qr: bool, lock: bool = False) -> dict:
    selector = "se.id" if by_qr else "sc.id"
    locking = "FOR SHARE OF se" if lock else ""
    row = conn.execute(
        f"""
        SELECT se.id, se.schedule_id, se.issued_at, se.expires_at, se.late_at, se.closed_at, se.qr_version,
               sc.subject, sc.room, sc.starts_at, sc.ends_at,
               COALESCE(b.name, NULLIF(sc.unn_building_name, ''), 'Место не указано') AS building_name,
               unn_english('subject', sc.subject) AS subject_en, unn_english('room', sc.room) AS room_en,
               COALESCE(unn_english('building', sc.unn_building_name), unn_english('building', b.name)) AS building_name_en,
               b.latitude, b.longitude, b.radius_m, b.max_accuracy_m
        FROM sessions se
        JOIN schedule sc ON sc.id = se.schedule_id LEFT JOIN buildings b ON b.id = sc.building_id
        WHERE {selector} = %s AND sc.group_id = %s {locking}
        """,
        (target, user["group_id"]),
    ).fetchone()
    if row is None:
        session_missing()
    return row


def registration_time(conn: Db, row: dict, qr: QrProof | None):
    now = database_time(conn)
    if row["closed_at"] is not None:
        fail(409, "SESSION_CLOSED", "Преподаватель завершил регистрацию.")
    if not row["issued_at"] <= now < row["expires_at"]:
        fail(409, "SESSION_EXPIRED", "Время регистрации истекло. Обратитесь к преподавателю.")
    if qr and (
        qr.version != row["qr_version"]
        or qr.issued_us != to_micros(row["issued_at"])
        or qr.expires_us != to_micros(row["expires_at"])
        or not qr.issued_us <= to_micros(now) < qr.expires_us
    ):
        fail(422, "QR_EXPIRED", "Сканируйте актуальный QR-код с экрана преподавателя.")
    return now


def validate_geolocation(row: dict, point: Coordinates):
    if row["radius_m"] is None:
        fail(409, "GEOZONE_UNCONFIGURED", "Для корпуса занятия ещё не настроена геозона.")
    if point.horizontal_accuracy > row["max_accuracy_m"]:
        fail(
            422, "GEO_INACCURATE",
            f"Погрешность {ceil(point.horizontal_accuracy)} м, допустимо до {row['max_accuracy_m']} м. "
            "Включите точную геопозицию в настройках устройства и повторите попытку ближе к окну.",
        )
    distance = distance_m(point.latitude, point.longitude, row["latitude"], row["longitude"])
    if distance + point.horizontal_accuracy > row["radius_m"]:
        fail(422, "GEO_OUTSIDE", "Не удалось подтвердить ваше присутствие в геозоне корпуса.")


def register(conn: Db, user: dict, row: dict, proof: QrProof | GeoMark) -> Mark:
    previous = existing_mark(conn, row["id"], user["id"])
    if previous:
        return Mark.model_validate({**previous, "schedule_id": row["schedule_id"]})
    qr = proof if isinstance(proof, QrProof) else None
    now = registration_time(conn, row, qr)
    if isinstance(proof, GeoMark):
        validate_geolocation(row, proof)
    inserted = conn.execute(
        f"""
        INSERT INTO attendance (session_id, student_id, created_at, method, status)
        VALUES (%s, %s, %s, %s, %s)
        ON CONFLICT (session_id, student_id) DO NOTHING RETURNING {MARK_COLUMNS}
        """,
        (row["id"], user["id"], now, "QR" if qr else "GEO", "PRESENT" if now <= row["late_at"] else "LATE"),
    ).fetchone()
    if inserted and isinstance(proof, GeoMark):
        conn.execute(
            """
            INSERT INTO attendance_geolocations (session_id, student_id, latitude, longitude, horizontal_accuracy)
            VALUES (%s, %s, %s, %s, %s)
            """,
            (row["id"], user["id"], proof.latitude, proof.longitude, proof.horizontal_accuracy),
        )
    result = inserted or existing_mark(conn, row["id"], user["id"])
    return Mark.model_validate({**result, "schedule_id": row["schedule_id"]})


def verify_qr(token: str, request: Request) -> QrProof:
    try:
        return read_qr(token, request.app.state.settings.qr_key)
    except ValueError:
        fail(422, "INVALID_QR", "Это не QR-код Attendance. Сканируйте код занятия.")


@router.post("/attendance/qr/preview")
def preview_qr(payload: QrCode, request: Request, conn: Db, user: Student) -> QrPreview:
    proof = verify_qr(payload.token, request)
    row = student_session(conn, user, proof.session_id, by_qr=True)
    previous = existing_mark(conn, row["id"], user["id"])
    if not previous:
        registration_time(conn, row, proof)
    mark = Mark.model_validate({**previous, "schedule_id": row["schedule_id"]}) if previous else None
    return QrPreview.model_validate({**row, "student_name": user["display_name"], "mark": mark})


@router.post("/attendance/qr")
def mark_by_qr(payload: QrMark, request: Request, conn: Db, user: Student) -> Mark:
    proof = verify_qr(payload.token, request)
    row = student_session(conn, user, proof.session_id, by_qr=True, lock=True)
    return register(conn, user, row, proof)


@router.post("/attendance/geo")
def mark_by_geo(payload: GeoMark, conn: Db, user: Student) -> Mark:
    row = student_session(conn, user, payload.schedule_id, by_qr=False, lock=True)
    return register(conn, user, row, payload)


@router.get("/student/attendance")
def history(conn: Db, user: Student, page: Page) -> list[HistoryMark]:
    rows = conn.execute(
        """
        SELECT a.session_id, se.schedule_id, a.created_at, a.method, a.status, sc.subject, sc.starts_at,
               unn_english('subject', sc.subject) AS subject_en
        FROM attendance a JOIN sessions se ON se.id = a.session_id JOIN schedule sc ON sc.id = se.schedule_id
        WHERE a.student_id = %s ORDER BY a.created_at DESC, a.session_id LIMIT %s OFFSET %s
        """,
        (user["id"], *page),
    ).fetchall()
    return [HistoryMark.model_validate(row) for row in rows]
