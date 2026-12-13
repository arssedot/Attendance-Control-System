import json
from dataclasses import replace
from datetime import date, datetime, timedelta
from urllib.error import URLError

import psycopg
import pytest
from conftest import PASSWORD
from psycopg.rows import dict_row
from test_api import GEO, PREFIX, headers, login

from attendance.config import MOSCOW
from attendance.manage import DEMO_GROUP, seed_named_unn_demo, seed_unn_demo
from attendance.unn_source import Lesson, SourceError, UnnSchedule, monday, parse_week
from attendance.unn_sync import bind_group, bound_groups, building_key, import_requested_week, reconcile, sync
from attendance.unn_weeks import claim_week

OFFICIAL_ID = 281474976700010
CODE = "ТЕСТ-01"
PROVIDER_WEEK = date(2026, 11, 16)


def test_named_unn_demo_credentials_and_repeat_seed(client, seeded_database, monkeypatch):
    teacher_password = "fixture-teacher-password"
    student_password = "fixture-student-password"
    account_names = (CODE, "Преподаватель ННГУ", "Студент ННГУ")
    with psycopg.connect(seeded_database) as conn:
        bind_group(conn, OFFICIAL_ID, CODE, None)
        seed_unn_demo(conn, "legacy-test-password", *account_names)
        original_ids = dict(conn.execute("SELECT login, id FROM users WHERE login LIKE '%-unn'").fetchall())

    for role, password in (("TEACHER", teacher_password), ("STUDENT", student_password)):
        monkeypatch.setenv(f"UNN_DEMO_{role}_LOGIN", f"named-{role.lower()}")
        monkeypatch.setenv(f"UNN_DEMO_{role}_PASSWORD", password)

    with psycopg.connect(seeded_database) as conn:
        seed_unn_demo(conn, "", *account_names)
        named_ids = dict(conn.execute("SELECT login, id FROM users WHERE login LIKE 'named-%'").fetchall())
        assert named_ids == {f"named-{login_name.removesuffix('-unn')}": identifier for login_name, identifier in original_ids.items()}
        assert not conn.execute("SELECT 1 FROM users WHERE login LIKE '%-unn'").fetchone()

    teacher = client.post(f"{PREFIX}/auth/login", json={"login": "named-teacher", "password": teacher_password})
    assert teacher.status_code == 200
    student = client.post(f"{PREFIX}/auth/login", json={"login": "named-student", "password": student_password})
    assert student.status_code == 200
    with psycopg.connect(seeded_database) as conn:
        seed_unn_demo(conn, "", *account_names)
    assert client.get(f"{PREFIX}/schedule", headers=headers(teacher.json())).status_code == 200
    assert client.get(f"{PREFIX}/schedule", headers=headers(student.json())).status_code == 200


def test_default_seed_bootstraps_unn_cabinets_and_queues_schedule(client, seeded_database, monkeypatch):
    for role in ("TEACHER", "STUDENT"):
        for field in ("LOGIN", "PASSWORD"):
            monkeypatch.delenv(f"UNN_DEMO_{role}_{field}", raising=False)
    with psycopg.connect(seeded_database) as conn:
        seed_named_unn_demo(conn, PASSWORD)

    teacher, _ = login(client, "lebedevig")
    student, _ = login(client, "borunovva")
    assert teacher["user"]["display_name"] == "Лебедев Илья Геннадьевич"
    assert student["user"]["display_name"] == "Борунов Владислав Алексеевич"
    with psycopg.connect(seeded_database) as conn:
        seed_named_unn_demo(conn, PASSWORD)
        assert conn.execute("SELECT unn_id FROM users WHERE login = 'lebedevig'").fetchone() == (3912,)
        group = conn.execute(
            "SELECT g.unn_id, g.unn_code FROM users u JOIN groups g ON g.id = u.group_id WHERE u.login = 'borunovva'",
        ).fetchone()
        assert group == (281474976735128, "3823Б1ПР3")
        assert conn.execute("SELECT count(*) FROM unn_weeks WHERE requested_at IS NOT NULL").fetchone() == (4,)
    for account in (teacher, student):
        assert client.get(f"{PREFIX}/schedule", headers=headers(account)).status_code == 200


def test_university_teacher_catalog_excludes_vacancy(monkeypatch):
    source = UnnSchedule()
    html = """
        <select id="lector">
            <option value="" selected>Выберите преподавателя</option>
            <option value="-1">!Вакансия</option>
            <option value="25270">Абаева Ольга Петровна</option>
        </select>
    """
    monkeypatch.setattr(source, "post", lambda *_: html)
    assert source.catalog("teacher", PROVIDER_WEEK) == {25270: "Абаева Ольга Петровна"}


def test_university_parser_reads_json_and_moscow_times():
    events = [{
        "id": "5146",
        "resourceId": f"{CODE}, ТЕСТ-02",
        "tooltip": "Проект [A]<br>Иванов И. И.<br>Корпус № 4, зал, 2 этаж<br>09:00:00-10:30:00",
        "start": "2026-11-18T09:00:00",
        "end": "2026-11-18T10:30:00",
    }]
    html = "<script>\ndefaultDate: '2026-11-16',\nevents: " + json.dumps(events) + ",\n</script>"
    lesson, = parse_week(html, PROVIDER_WEEK, CODE)
    assert (lesson.id, lesson.subject, lesson.building, lesson.room) == (5146, "Проект [A]", "Корпус № 4", "зал, 2 этаж")
    assert lesson.starts_at.isoformat() == "2026-11-18T09:00:00+03:00"
    assert lesson.groups == (CODE, "ТЕСТ-02")
    assert parse_week(html.replace(json.dumps(events[0]["resourceId"]), "null"), PROVIDER_WEEK, CODE) == [
        replace(lesson, groups=())
    ]
    assert parse_week("<div><h5>Нет расписания</h5></div>", PROVIDER_WEEK, CODE) == []
    for malformed in (html.replace("2026-11-16", "2026-11-23"), html.replace("5146", "0"), "<html>502</html>"):
        with pytest.raises(SourceError):
            parse_week(malformed, PROVIDER_WEEK, CODE)
    with pytest.raises(SourceError, match="does not belong to the requested group"):
        parse_week(html, PROVIDER_WEEK, "ДРУГАЯ")


def test_english_feed_matches_events_and_keeps_incomplete_translations_optional(monkeypatch):
    source = UnnSchedule()
    event = {
        "id": "5146", "resourceId": CODE, "start": "2026-11-18T09:00:00", "end": "2026-11-18T10:30:00",
        "tooltip": "Основы программирования<br>Иванов И. И.<br>Корпус № 4, зал<br>09:00-10:30",
    }
    russian = [event, event | {"id": "5147"}, event | {"id": "5148"}]
    english = [
        event | {"tooltip": "Basics of programming<br>I. Ivanov<br>Building №4, Hall<br>09:00-10:30"},
        event | {"id": "5147", "tooltip": "<br>I. Ivanov<br>Building №4, Hall<br>09:00-10:30"},
        event | {"id": "5148", "start": "2026-11-18T09:15:00", "tooltip": "Wrong class<br>I. Ivanov<br>Other<br>09:15-10:30"},
    ]

    def post(*_, lang=0, **_params):
        return f"defaultDate: '{PROVIDER_WEEK}',\nevents: " + json.dumps(english if lang else russian)

    monkeypatch.setattr(source, "post", post)
    first, second, third = source.group_week(PROVIDER_WEEK, OFFICIAL_ID, CODE)
    assert first.subject == "Основы программирования"
    assert first.english == (
        ("subject", first.subject, "Basics of programming"),
        ("building", first.building, "Building №4"), ("room", first.room, "Hall"),
    )
    assert second.english == first.english[1:]
    assert third.english == ()

    def unavailable(*args, lang=0, **params):
        if lang:
            raise URLError("unavailable")
        return post(*args, **params)

    monkeypatch.setattr(source, "post", unavailable)
    assert source.group_week(PROVIDER_WEEK, OFFICIAL_ID, CODE) == [replace(item, english=()) for item in (first, second, third)]


def test_unn_sync_maps_verified_owners_and_preserves_sessions(client, seeded_database):
    now = datetime.now(MOSCOW)
    week = monday(now.date())
    lesson = Lesson(
        901, "Университетская пара", "Преподаватель ННГУ", "Корпус № 99", "402", now, now + timedelta(minutes=50),
        english=(("subject", "Университетская пара", "University class"), ("building", "Корпус № 99", "Building 99")),
    )
    removed = replace(lesson, id=902, subject="Переносимая пара", english=())
    teacher = headers(login(client, "teacher")[0])
    student = headers(login(client, "student")[0])

    with psycopg.connect(seeded_database, row_factory=dict_row, autocommit=True) as conn:
        local_name = conn.execute("SELECT name FROM groups WHERE id = %s", (DEMO_GROUP,)).fetchone()["name"]
        bind_group(conn, OFFICIAL_ID, CODE, local_name)
        group, = bound_groups(conn)
        assert reconcile(conn, group, week, [lesson, removed], {}) == (2, 0)
        assert reconcile(conn, group, week, [replace(lesson, english=()), removed], {}) == (0, 0)
        rows = client.get(f"{PREFIX}/schedule", headers=student).json()
        assert {item["source"] for item in rows} == {"UNN"}
        first = next(item for item in rows if item["subject"] == lesson.subject)
        assert first["teacher_name"] == lesson.teacher
        assert first["building_name"] == lesson.building
        assert (first["subject_en"], first["building_name_en"]) == ("University class", "Building 99")
        assert first["geozone_configured"] is False
        assert client.get(f"{PREFIX}/schedule", headers=teacher).json() == []

        conn.execute("UPDATE users SET unn_id = 601 WHERE login = 'teacher'")
        owners = {601: {901, 902}}
        assert reconcile(conn, group, week, [lesson, removed], owners) == (2, 0)
        result = client.post(f"{PREFIX}/sessions", json={"schedule_id": first["id"], "open_now": True}, headers=teacher)
        assert result.status_code == 409
        assert result.json()["code"] == "GEOZONE_UNCONFIGURED"

        conn.execute("UPDATE buildings SET unn_name = %s", (building_key(lesson.building),))
        assert reconcile(conn, group, week, [lesson, removed], owners) == (2, 0)
        result = client.post(f"{PREFIX}/sessions", json={"schedule_id": first["id"], "open_now": True}, headers=teacher)
        assert result.status_code == 201, result.text
        marked = client.post(
            f"{PREFIX}/attendance/geo", json={"schedule_id": first["id"], **GEO}, headers=student
        )
        assert marked.status_code == 200, marked.text
        history = client.get(f"{PREFIX}/student/attendance", headers=student).json()
        assert history[0]["subject_en"] == "University class"

        class UnavailableUnn:
            def teacher_lessons(self, *_):
                return [lesson, removed]

            def group_week(self, *_):
                raise URLError("UNN not available")

        assert not sync(conn, UnavailableUnn(), week, 1)
        assert len(client.get(f"{PREFIX}/schedule", headers=student).json()) == 2
        assert reconcile(conn, group, week, [], owners) == (0, 1)
        history, = client.get(f"{PREFIX}/schedule", headers=student).json()
        assert history["id"] == first["id"]
        assert history["session_id"] == result.json()["id"]
        assert history["marked"] is True


def test_teacher_feed_fills_gaps_and_keeps_manual_overrides(client, seeded_database):
    teacher = headers(login(client, "teacher")[0])
    student = headers(login(client, "student")[0])
    today = datetime.now(MOSCOW)
    week = monday(today.date())
    starts = today.replace(hour=9, minute=0)
    lesson = Lesson(101, "Общая пара", "Преподаватель ННГУ", "Корпус", "101", starts,
                    starts + timedelta(hours=1), (CODE, "Другая группа"))
    teacher_only = replace(lesson, id=102, subject="Пара другой группы", groups=("Другая группа",))

    class Source:
        def teacher_lessons(self, *_):
            return [lesson, teacher_only]

        def group_week(self, *_):
            return [lesson]

    with psycopg.connect(seeded_database, row_factory=dict_row, autocommit=True) as conn:
        local_name = conn.execute("SELECT name FROM groups WHERE id = %s", (DEMO_GROUP,)).fetchone()["name"]
        bind_group(conn, OFFICIAL_ID, CODE, local_name)
        conn.execute("UPDATE users SET unn_id = 601 WHERE login = 'teacher'")
        assert sync(conn, Source(), week, 1)
        route = f"{PREFIX}/schedule"
        params = {"date": week, "days": 7}
        teacher_rows = client.get(route, params=params, headers=teacher).json()
        assert len(teacher_rows) == 2
        group_lesson, = client.get(route, params=params, headers=student).json()
        assert next(row for row in teacher_rows if row["group_id"])["id"] == group_lesson["id"]
        assert next(row for row in teacher_rows if not row["group_id"])["group_name"] == "Другая группа"
        edit = {key: group_lesson[key] for key in ("group_id", "building_id", "room", "starts_at", "ends_at")}
        result = client.patch(f"{route}/{group_lesson['id']}", json={**edit, "subject": "Изменённая пара"}, headers=teacher)
        assert result.status_code == 200, result.text
        assert sync(conn, Source(), week, 1)
        updated, = client.get(route, params=params, headers=student).json()
        assert updated["subject"] == "Изменённая пара"
        assert updated["teacher_managed"] is True


def test_archived_week_downloads_for_each_role_and_keeps_cached_rows_on_failure(client, seeded_database):
    teacher = headers(login(client, "teacher")[0])
    student = headers(login(client, "student")[0])
    week = date(2026, 9, 7)
    starts = datetime(2026, 9, 8, 10, tzinfo=MOSCOW)
    lesson = Lesson(1201, "Архивная пара", "Преподаватель ННГУ", "Корпус", "101", starts,
                    starts + timedelta(hours=1), (CODE,))
    import_path = f"{PREFIX}/schedule/import?week={week}"
    list_path = f"{PREFIX}/schedule?date={week}&days=7"

    class Source:
        def teacher_lessons(self, *_):
            return [lesson]

        def group_week(self, *_):
            return [lesson]

    class Unavailable:
        def group_week(self, *_):
            raise URLError("UNN not available")

    def state(account):
        response = client.post(import_path, headers=account)
        assert response.status_code == 200, response.text
        return response.json()["state"]

    assert state(student) == "LOCAL"
    with psycopg.connect(seeded_database, row_factory=dict_row, autocommit=True) as conn:
        name = conn.execute("SELECT name FROM groups WHERE id = %s", (DEMO_GROUP,)).fetchone()["name"]
        bind_group(conn, OFFICIAL_ID, CODE, name)
        conn.execute("UPDATE users SET unn_id = 601 WHERE login = 'teacher'")
        assert state(student) == state(student) == "LOADING"
        job = claim_week(conn)
        assert job == {"kind": "group", "unn_id": OFFICIAL_ID, "week": week}
        assert claim_week(conn) is None
        import_requested_week(conn, Source(), job)
        assert state(student) == "READY"
        assert state(teacher) == "LOADING"
        import_requested_week(conn, Source(), claim_week(conn))
        assert state(teacher) == "READY"
        teacher_lesson, = client.get(list_path, headers=teacher).json()
        student_lesson, = client.get(list_path, headers=student).json()
        assert teacher_lesson["id"] == student_lesson["id"]
        conn.execute("UPDATE unn_weeks SET synced_at = now() - interval '3 days' WHERE kind = 'group'")
        assert state(student) == "LOADING"
        import_requested_week(conn, Unavailable(), claim_week(conn))
        assert state(student) == "STALE"
        assert client.get(list_path, headers=student).json() == [student_lesson]
