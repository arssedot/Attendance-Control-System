from datetime import UTC, date, datetime, timedelta
from urllib.error import URLError
from uuid import uuid4

import psycopg
import pytest
from psycopg.rows import dict_row
from test_api import PREFIX, assert_error, headers, login
from test_unn_schedule import CODE, OFFICIAL_ID

from attendance.config import MOSCOW
from attendance.manage import DEMO_GROUP
from attendance.unn_source import Lesson
from attendance.unn_sync import bind_group, bound_groups, import_requested_week, reconcile
from attendance.unn_weeks import claim_week

ROUTE = f"{PREFIX}/schedule"
WEEK = date(2030, 9, 2)


@pytest.fixture
def lesson_request(client):
    teacher = headers(login(client, "teacher")[0])
    start = datetime(2030, 9, 3, 10, tzinfo=MOSCOW)
    options = client.get(ROUTE + "/options", headers=teacher).json()
    payload = {
        "subject": "Acceptance lesson",
        "room": "101",
        "group_id": str(DEMO_GROUP),
        "building_id": options["buildings"][0]["id"],
        "starts_at": start.isoformat(),
        "ends_at": (start + timedelta(hours=1)).isoformat(),
    }
    return teacher, payload


def test_manual_lesson_requires_existing_group_and_building(client, lesson_request):
    teacher, payload = lesson_request
    for fields, code in (
        ({"group_id": None}, "LESSON_LOCATION_REQUIRED"),
        ({"building_id": None}, "LESSON_LOCATION_REQUIRED"),
        ({"group_id": str(uuid4())}, "GROUP_NOT_FOUND"),
        ({"building_id": str(uuid4())}, "BUILDING_NOT_FOUND"),
    ):
        response = client.post(ROUTE, json={**payload, **fields}, headers=teacher)
        assert_error(response, 422, code)
    assert client.get(ROUTE, params={"date": "2030-09-03"}, headers=teacher).json() == []


def test_lesson_rejects_reversed_equal_and_naive_times(client, lesson_request):
    teacher, payload = lesson_request
    for fields in (
        {"ends_at": "2030-09-03T09:00:00+03:00"},
        {"ends_at": payload["starts_at"]},
        {"starts_at": "2030-09-03T10:00:00", "ends_at": "2030-09-03T11:00:00"},
    ):
        response = client.post(ROUTE, json={**payload, **fields}, headers=teacher)
        assert_error(response, 422, "VALIDATION_ERROR")
    assert client.get(ROUTE, params={"date": "2030-09-03"}, headers=teacher).json() == []


def test_schedule_day_changes_at_moscow_midnight(client, lesson_request):
    teacher, payload = lesson_request
    student = headers(login(client, "student")[0])
    midnight = datetime(2030, 9, 4, tzinfo=MOSCOW)
    expected = {}
    for start in (midnight - timedelta(minutes=1), midnight):
        response = client.post(ROUTE, headers=teacher, json={
            **payload,
            "starts_at": start.astimezone(UTC).isoformat(),
            "ends_at": (start + timedelta(minutes=1)).astimezone(UTC).isoformat(),
        })
        assert response.status_code == 201
        expected[start.date()] = response.json()["id"]
    for day, lesson_id in expected.items():
        listing = client.get(ROUTE, headers=student, params={"date": day, "days": 1})
        assert [row["id"] for row in listing.json()] == [lesson_id]


@pytest.fixture
def imported_lesson(client, seeded_database):
    teacher = headers(login(client, "teacher")[0])
    lesson = Lesson(
        1901, "Imported acceptance lesson", "Teacher", "Учебный корпус 1", "101",
        datetime(2030, 9, 3, 10, tzinfo=MOSCOW), datetime(2030, 9, 3, 11, tzinfo=MOSCOW), (CODE,),
    )
    with psycopg.connect(seeded_database, row_factory=dict_row, autocommit=True) as conn:
        local_group = conn.execute("SELECT name FROM groups WHERE id = %s", (DEMO_GROUP,)).fetchone()["name"]
        bind_group(conn, OFFICIAL_ID, CODE, local_group)
        conn.execute("UPDATE users SET unn_id = 601 WHERE login = 'teacher'")
        conn.execute("UPDATE buildings SET unn_name = %s WHERE name = %s", ("учебный корпус 1", lesson.building))
        group, = bound_groups(conn)
        owners = {601: {lesson.id}}
        assert reconcile(conn, group, WEEK, [lesson], owners) == (1, 0)
        rows = client.get(ROUTE, params={"date": lesson.starts_at.date()}, headers=teacher).json()
        yield teacher, rows[0], conn, group, owners


def test_imported_lesson_group_cannot_be_changed(client, imported_lesson):
    teacher, lesson, *_ = imported_lesson
    path = f"{ROUTE}/{lesson['id']}"
    options = client.get(ROUTE + "/options", headers=teacher).json()
    other_group = next(group["id"] for group in options["groups"] if group["id"] != lesson["group_id"])
    fields = ("subject", "room", "group_id", "building_id", "starts_at", "ends_at")
    payload = {field: lesson[field] for field in fields} | {"room": "104"}
    refused = client.patch(path, json={**payload, "group_id": other_group}, headers=teacher)
    assert_error(refused, 422, "IMPORTED_GROUP")
    edited = client.patch(path, json=payload, headers=teacher)
    assert edited.status_code == 200
    assert edited.json()["group_id"] == lesson["group_id"]
    assert edited.json()["room"] == "104"


def test_cancelled_imported_lesson_cannot_open_registration(client, imported_lesson):
    teacher, lesson, conn, group, owners = imported_lesson
    assert reconcile(conn, group, WEEK, [], owners) == (0, 1)
    assert client.get(ROUTE, params={"date": "2030-09-03"}, headers=teacher).json() == []
    response = client.post(f"{PREFIX}/sessions", json={"schedule_id": lesson["id"], "open_now": True}, headers=teacher)
    assert_error(response, 409, "SCHEDULE_UNAVAILABLE")
    assert conn.execute("SELECT id FROM sessions WHERE schedule_id = %s", (lesson["id"],)).fetchone() is None


class EmptySchedule:
    def group_week(self, *_):
        return []


class UnavailableSchedule:
    def group_week(self, *_):
        raise URLError("Fixture source unavailable")


@pytest.fixture
def week_import(client, seeded_database):
    student = headers(login(client, "student")[0])
    with psycopg.connect(seeded_database, row_factory=dict_row, autocommit=True) as conn:
        local_group = conn.execute("SELECT name FROM groups WHERE id = %s", (DEMO_GROUP,)).fetchone()["name"]
        bind_group(conn, OFFICIAL_ID, CODE, local_group)
        yield student, conn


def test_first_failed_week_waits_before_retrying(client, week_import):
    student, conn = week_import
    path = f"{ROUTE}/import?week={WEEK}"
    assert client.post(path, headers=student).json() == {"state": "LOADING"}
    import_requested_week(conn, UnavailableSchedule(), claim_week(conn))
    assert client.post(path, headers=student).json() == {"state": "UNAVAILABLE"}
    assert claim_week(conn) is None
    conn.execute("UPDATE unn_weeks SET available_at = now() - interval '1 second'")
    assert client.post(path, headers=student).json() == {"state": "LOADING"}
    imported = Lesson(
        1902, "Recovered week", "Teacher", "Campus", "104",
        datetime(2030, 9, 3, 10, tzinfo=MOSCOW), datetime(2030, 9, 3, 11, tzinfo=MOSCOW), (CODE,),
    )

    class RecoveredSchedule:
        def group_week(self, *_):
            return [imported]

    import_requested_week(conn, RecoveredSchedule(), claim_week(conn))
    assert client.post(path, headers=student).json() == {"state": "READY"}
    result = client.get(ROUTE, headers=student, params={"date": WEEK, "days": 7})
    assert [row["subject"] for row in result.json()] == [imported.subject]


def test_successful_empty_week_is_cached(client, week_import):
    student, conn = week_import
    path = f"{ROUTE}/import?week={WEEK}"
    assert client.post(path, headers=student).json() == {"state": "LOADING"}
    import_requested_week(conn, EmptySchedule(), claim_week(conn))
    assert client.post(path, headers=student).json() == {"state": "READY"}
    assert claim_week(conn) is None
    assert client.get(ROUTE, headers=student, params={"date": WEEK, "days": 7}).json() == []
