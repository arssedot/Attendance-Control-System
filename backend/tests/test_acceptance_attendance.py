from datetime import datetime, timedelta
from uuid import uuid4

import psycopg
import pytest
from test_api import GEO, PREFIX, assert_error, current_lesson, headers, login, open_lesson, qr_token

from attendance import marks
from attendance.config import MOSCOW
from attendance.manage import DEMO_GROUP

SESSIONS = f"{PREFIX}/sessions"
QR = f"{PREFIX}/attendance/qr"
GEO_ROUTE = f"{PREFIX}/attendance/geo"
HISTORY = f"{PREFIX}/student/attendance"


@pytest.fixture
def class_accounts(client):
    return tuple(headers(login(client, login_name)[0]) for login_name in ("teacher", "student", "student2"))


def register_geo(client, student, lesson, **point):
    response = client.post(GEO_ROUTE, json={**GEO, **point, "schedule_id": lesson}, headers=student)
    assert response.status_code == 200, response.text
    return response.json()


def test_scheduled_registration_cannot_open_before_class(client, class_accounts, seeded_database):
    teacher, *_ = class_accounts
    lesson = current_lesson(client, teacher)
    tomorrow = datetime.now(MOSCOW).replace(hour=10, minute=0, second=0, microsecond=0) + timedelta(days=1)
    with psycopg.connect(seeded_database) as conn:
        conn.execute(
            "UPDATE schedule SET starts_at = %s, ends_at = %s WHERE id = %s",
            (tomorrow, tomorrow + timedelta(hours=1), lesson["id"]),
        )
    response = client.post(SESSIONS, json={"schedule_id": lesson["id"], "open_now": False}, headers=teacher)
    assert_error(response, 409, "OUTSIDE_LESSON")
    schedule = client.get(f"{PREFIX}/schedule", params={"date": tomorrow.date()}, headers=teacher).json()
    assert next(row for row in schedule if row["id"] == lesson["id"])["session_id"] is None


def test_scheduled_registration_expires_at_lesson_end(client, class_accounts, seeded_database):
    teacher, *_ = class_accounts
    lesson = current_lesson(client, teacher)
    with psycopg.connect(seeded_database) as conn:
        (end,) = conn.execute(
            "UPDATE schedule SET ends_at = now() + interval '5 minutes' WHERE id = %s RETURNING ends_at",
            (lesson["id"],),
        ).fetchone()
    session = open_lesson(client, teacher, lesson["id"], open_now=False, ttl_minutes=30)
    assert datetime.fromisoformat(session["expires_at"]) == end


def test_invalid_session_settings_do_not_change_sessions(client, class_accounts):
    teacher, *_ = class_accounts
    lesson = current_lesson(client, teacher)
    for fields in ({"ttl_minutes": 0}, {"ttl_minutes": 121}, {"late_after_minutes": 31}):
        response = client.post(SESSIONS, json={"schedule_id": lesson["id"], **fields}, headers=teacher)
        assert_error(response, 422, "VALIDATION_ERROR")
    assert current_lesson(client, teacher)["session_id"] is None

    session = open_lesson(client, teacher, lesson["id"])
    path = f"{SESSIONS}/{session['id']}"
    for payload in ({}, {"renew": True}, {"close": True, "ttl_minutes": 5}):
        assert_error(client.patch(path, json=payload, headers=teacher), 422, "VALIDATION_ERROR")
    actual = client.get(path, headers=teacher).json()
    assert actual == {**session, "server_time": actual["server_time"]}


def test_repeated_close_preserves_original_timestamp_and_removes_qr(client, class_accounts):
    teacher, *_ = class_accounts
    session = open_lesson(client, teacher, current_lesson(client, teacher)["id"])
    path = f"{SESSIONS}/{session['id']}"
    assert session["check_in_url"]
    first = client.patch(path, json={"close": True}, headers=teacher)
    assert first.status_code == 200
    closed_at = first.json()["closed_at"]
    assert closed_at is not None
    for response in (first, client.patch(path, json={"close": True}, headers=teacher),
                     client.get(path, headers=teacher)):
        assert response.status_code == 200
        state = response.json()
        assert state["state"] == "CLOSED"
        assert state["closed_at"] == closed_at
        assert state["qr_image"] is state["check_in_url"] is None


def test_late_cutoff_includes_the_exact_server_timestamp(client, class_accounts, monkeypatch):
    teacher, first, second = class_accounts
    lesson = current_lesson(client, teacher)
    session = open_lesson(client, teacher, lesson["id"], late_after_minutes=5)
    now = datetime.fromisoformat(session["late_at"])
    monkeypatch.setattr(marks, "database_time", lambda _conn: now)
    on_time = register_geo(client, first, lesson["id"])
    assert (on_time["status"], datetime.fromisoformat(on_time["created_at"])) == ("PRESENT", now)
    now += timedelta(microseconds=1)
    late = register_geo(client, second, lesson["id"])
    assert (late["status"], datetime.fromisoformat(late["created_at"])) == ("LATE", now)


def test_new_late_cutoff_does_not_change_existing_mark(client, class_accounts, seeded_database):
    teacher, first, second = class_accounts
    lesson = current_lesson(client, teacher)
    session = open_lesson(client, teacher, lesson["id"], late_after_minutes=0)
    path = f"{SESSIONS}/{session['id']}"
    previous = register_geo(client, first, lesson["id"])
    assert previous["status"] == "LATE"

    updated = client.patch(path, json={"late_after_minutes": 20}, headers=teacher)
    assert updated.status_code == 200
    token = qr_token(seeded_database, updated.json())
    observed = client.post(QR, json={"token": token, **GEO}, headers=second)
    assert observed.status_code == 200
    assert observed.json()["status"] == "PRESENT"
    original, newest = client.get(path + "/attendance", headers=teacher).json()
    assert {field: original[field] for field in previous} == previous
    assert newest["status"] == "PRESENT"


def test_switching_mark_methods_preserves_first_mark_and_its_location(client, class_accounts, seeded_database):
    teacher, first, second = class_accounts
    lesson = current_lesson(client, teacher)
    session = open_lesson(client, teacher, lesson["id"])
    token = qr_token(seeded_database, session)
    path = f"{SESSIONS}/{session['id']}/attendance"

    geo = register_geo(client, first, lesson["id"])
    assert client.post(QR, json={"token": token, **GEO}, headers=first).json() == geo
    qr = client.post(QR, json={"token": token, **GEO}, headers=second)
    assert qr.status_code == 200
    assert register_geo(client, second, lesson["id"]) == qr.json()

    first_row, second_row = client.get(path, headers=teacher).json()
    assert (first_row["method"], first_row["has_location"]) == ("GEO", True)
    assert (second_row["method"], second_row["has_location"]) == ("QR", False)
    location = client.get(f"{path}/{first_row['student_id']}/location", headers=teacher)
    assert {key: location.json()[key] for key in GEO} == GEO
    missing = client.get(f"{path}/{second_row['student_id']}/location", headers=teacher)
    assert_error(missing, 404, "LOCATION_NOT_FOUND")


def test_closed_registration_returns_existing_mark_but_rejects_new_mark(client, class_accounts, seeded_database):
    teacher, first, second = class_accounts
    session = open_lesson(client, teacher, current_lesson(client, teacher)["id"])
    payload = {"token": qr_token(seeded_database, session), **GEO}
    original = client.post(QR, json=payload, headers=first)
    assert original.status_code == 200
    path = f"{SESSIONS}/{session['id']}"
    assert client.patch(path, json={"close": True}, headers=teacher).status_code == 200

    preview = client.post(QR + "/preview", headers=first, json={"token": payload["token"]})
    assert preview.status_code == 200
    assert preview.json()["mark"] == original.json()
    repeat = client.post(QR, json=payload, headers=first)
    assert repeat.status_code == 200
    assert repeat.json() == original.json()
    assert_error(client.post(QR, json=payload, headers=second), 409, "SESSION_CLOSED")
    assert len(client.get(path + "/attendance", headers=teacher).json()) == 1


def test_geofence_includes_exact_distance_plus_accuracy_boundary(client, class_accounts, monkeypatch):
    teacher, first, second = class_accounts
    lesson = current_lesson(client, teacher)
    session = open_lesson(client, teacher, lesson["id"])
    monkeypatch.setattr(marks, "distance_m", lambda *_: 100.0)
    result = register_geo(client, first, lesson["id"], horizontal_accuracy=120)
    assert result["method"] == "GEO"
    outside = client.post(
        GEO_ROUTE, json={**GEO, "schedule_id": lesson["id"], "horizontal_accuracy": 120.01}, headers=second,
    )
    assert_error(outside, 422, "GEO_OUTSIDE")
    assert len(client.get(f"{SESSIONS}/{session['id']}/attendance", headers=teacher).json()) == 1


def test_geolocation_insert_failure_rolls_back_attendance(client, class_accounts, seeded_database):
    teacher, first, _ = class_accounts
    lesson = current_lesson(client, teacher)
    session = open_lesson(client, teacher, lesson["id"])
    path = f"{SESSIONS}/{session['id']}/attendance"
    constraint = "fixture_geo_write_refused"
    with psycopg.connect(seeded_database, autocommit=True) as conn:
        conn.execute(
            f"ALTER TABLE attendance_geolocations ADD CONSTRAINT {constraint} CHECK (horizontal_accuracy <> 8)"
        )
        try:
            with pytest.raises(psycopg.errors.CheckViolation, match=constraint):
                register_geo(client, first, lesson["id"])
            assert client.get(path, headers=teacher).json() == []
            assert conn.execute("SELECT count(*) FROM attendance").fetchone() == (0,)
            assert conn.execute("SELECT count(*) FROM attendance_geolocations").fetchone() == (0,)
        finally:
            conn.execute(f"ALTER TABLE attendance_geolocations DROP CONSTRAINT {constraint}")
        assert register_geo(client, first, lesson["id"])["method"] == "GEO"
        assert conn.execute("SELECT count(*) FROM attendance").fetchone() == (1,)
        assert conn.execute("SELECT count(*) FROM attendance_geolocations").fetchone() == (1,)


def test_roster_pages_use_timestamp_and_student_id_order(client, class_accounts, seeded_database):
    teacher, *_ = class_accounts
    session = open_lesson(client, teacher, current_lesson(client, teacher)["id"])
    now = datetime.fromisoformat(session["issued_at"])
    with psycopg.connect(seeded_database) as conn:
        third_id = uuid4()
        conn.execute(
            """INSERT INTO users (id, login, display_name, password_hash, role, group_id)
               SELECT %s, 'cohort-c', 'Cohort C', password_hash, role, group_id FROM users WHERE login = 'student'""",
            (third_id,),
        )
        first, second = [row[0] for row in conn.execute(
            "SELECT id FROM users WHERE login IN ('student', 'student2') ORDER BY id DESC"
        )]
        with conn.cursor() as cursor:
            cursor.executemany(
                """INSERT INTO attendance (session_id, student_id, created_at, method, status)
                   VALUES (%s, %s, %s, 'QR', 'PRESENT')""",
                [(session["id"], student_id, stamp) for student_id, stamp in
                 ((first, now), (third_id, now - timedelta(seconds=1)), (second, now))],
            )
    path = f"{SESSIONS}/{session['id']}/attendance"
    first_page = client.get(path, params={"limit": 2, "offset": 0}, headers=teacher).json()
    second_page = client.get(path, params={"limit": 2, "offset": 2}, headers=teacher).json()
    assert [row["student_id"] for row in first_page] == [str(third_id), str(second)]
    assert [row["student_id"] for row in second_page] == [str(first)]
    for params in ({"limit": 101}, {"offset": -1}):
        assert_error(client.get(path, params=params, headers=teacher), 422, "VALIDATION_ERROR")


def test_student_history_pages_remain_private_and_newest_first(client, class_accounts):
    teacher, first, second = class_accounts
    options = client.get(f"{PREFIX}/schedule/options", headers=teacher).json()
    start = datetime.now(MOSCOW)
    attended = []
    for index in range(3):
        lesson = client.post(f"{PREFIX}/schedule", headers=teacher, json={
            "subject": f"History lesson {index}", "room": "101",
            "group_id": str(DEMO_GROUP), "building_id": options["buildings"][0]["id"],
            "starts_at": start.isoformat(), "ends_at": (start + timedelta(hours=1)).isoformat(),
        })
        assert lesson.status_code == 201
        lesson_id = lesson.json()["id"]
        open_lesson(client, teacher, lesson_id, open_now=True)
        attended.append(register_geo(client, first, lesson_id))
    foreign = register_geo(client, second, attended[-1]["schedule_id"])
    first_page = client.get(HISTORY, params={"limit": 2, "offset": 0}, headers=first).json()
    second_page = client.get(HISTORY, params={"limit": 2, "offset": 2}, headers=first).json()
    assert [[mark["created_at"] for mark in page] for page in (first_page, second_page)] == [
        [attended[2]["created_at"], attended[1]["created_at"]], [attended[0]["created_at"]],
    ]
    assert foreign["created_at"] not in [mark["created_at"] for mark in first_page + second_page]
