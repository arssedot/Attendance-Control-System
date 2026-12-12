import os
import ssl
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date, datetime
from math import ceil
from threading import Barrier
from time import perf_counter
from urllib.parse import urlsplit
from uuid import uuid4

import httpx2
import psycopg
import pytest
from conftest import PASSWORD
from psycopg.rows import dict_row
from test_api import GEO, PREFIX, headers, login

from attendance.config import MOSCOW
from attendance.manage import DEMO_GROUP
from attendance.unn_source import Lesson, UnnSchedule, monday
from attendance.unn_sync import bind_group, sync


@pytest.mark.skipif(not os.getenv("ATTENDANCE_LOAD_TEST_URL"), reason="requires an isolated local HTTPS stand")
def test_load_registration_over_https(seeded_database):
    base = os.environ["ATTENDANCE_LOAD_TEST_URL"]
    origin = urlsplit(base)
    assert origin.scheme == "https" and origin.hostname in {"localhost", "127.0.0.1", "::1"}
    threshold_ms = float(os.environ["ATTENDANCE_LOAD_P95_MS"])
    assert threshold_ms > 0
    participants = 16
    repeats = 8
    users = [(uuid4(), f"load-{i:02}", f"Load student {i:02}") for i in range(participants)]
    lesson_id = uuid4()
    with psycopg.connect(seeded_database) as conn, conn.cursor() as cursor:
        cursor.executemany(
            """INSERT INTO users (id, login, display_name, password_hash, role, group_id)
               SELECT %s, %s, %s, password_hash, 'ROLE_STUDENT', group_id FROM users WHERE login = 'student'""",
            users,
        )
        conn.execute(
            """INSERT INTO schedule
                   (id, teacher_id, group_id, building_id, subject, room, starts_at, ends_at, teacher_managed)
               SELECT %s, teacher_id, group_id, building_id, 'HTTPS load acceptance', room,
                   now(), now() + interval '1 hour', true
               FROM schedule WHERE subject LIKE 'Объектно%%'""",
            (lesson_id,),
        )

    tls = ssl.create_default_context(cafile=os.getenv("ATTENDANCE_LOAD_TEST_CA"))
    with httpx2.Client(base_url=base, verify=tls, timeout=15, trust_env=False) as api:
        def sign_in(name):
            response = api.post(f"{PREFIX}/auth/login", json={"login": name, "password": PASSWORD, "remember": False})
            assert response.status_code == 200, response.text
            return headers(response.json())

        teacher = sign_in("teacher")
        schedule = api.get(f"{PREFIX}/schedule", headers=teacher)
        assert schedule.status_code == 200
        assert any(row["id"] == str(lesson_id) for row in schedule.json()), "API is using a different database"
        opened = api.post(f"{PREFIX}/sessions", json={"schedule_id": str(lesson_id), "open_now": True}, headers=teacher)
        assert opened.status_code == 201
        session = opened.json()
        token = session["check_in_url"].split("#code=", 1)[1]
        accounts = [sign_in(name) for _, name, _ in users]
        barrier = Barrier(participants, timeout=10)

        def mark(credentials):
            started = perf_counter()
            response = api.post(f"{PREFIX}/attendance/qr", headers=credentials, json={"token": token, **GEO})
            return response, (perf_counter() - started) * 1000

        def start_together(credentials):
            barrier.wait()
            return mark(credentials)

        with ThreadPoolExecutor(max_workers=participants) as pool:
            first = list(pool.map(start_together, accounts))
            repeated = list(pool.map(mark, [accounts[0]] * repeats))
        observations = first + repeated
        durations = sorted(duration for _, duration in observations)
        p95 = durations[ceil(0.95 * len(durations)) - 1]
        statuses = dict(Counter(response.status_code for response, _ in observations))
        print(f"HTTPS load: {participants} clients, {len(observations)} requests, {statuses}, p95={p95:.1f} ms")
        assert statuses == {200: participants + repeats}
        assert p95 <= threshold_ms
        assert all(response.json() == first[0][0].json() for response, _ in repeated)
        roster = api.get(f"{PREFIX}/sessions/{session['id']}/attendance", headers=teacher)
        assert roster.status_code == 200
        assert sorted(row["student_id"] for row in roster.json()) == sorted(str(user_id) for user_id, _, _ in users)


@dataclass(frozen=True)
class PublishedWeek:
    group: list[Lesson]
    teacher: list[Lesson]

    def group_week(self, *_):
        return self.group

    def teacher_lessons(self, *_):
        return self.teacher


@pytest.mark.skipif(os.getenv("ATTENDANCE_LIVE_UNN") != "1", reason="requires live public UNN schedule")
def test_import_published_weeks_from_live_unn(client, seeded_database):
    teacher_id = int(os.environ["ATTENDANCE_UNN_TEACHER_ID"])
    group_id = int(os.environ["ATTENDANCE_UNN_GROUP_ID"])
    group_code = os.environ["ATTENDANCE_UNN_GROUP_CODE"]
    archive = monday(date.fromisoformat(os.environ["ATTENDANCE_UNN_ARCHIVE_WEEK"]))
    current = monday(datetime.now(MOSCOW).date())
    assert archive < current
    teacher, student = (headers(login(client, role)[0]) for role in ("teacher", "student"))
    source = UnnSchedule()

    with psycopg.connect(seeded_database, row_factory=dict_row, autocommit=True) as conn:
        group_name = conn.execute("SELECT name FROM groups WHERE id = %s", (DEMO_GROUP,)).fetchone()["name"]
        bind_group(conn, group_id, group_code, group_name)
        conn.execute("UPDATE users SET unn_id = %s WHERE login = 'teacher'", (teacher_id,))
        for week in (current, archive):
            group_feed = source.group_week(week, group_id, group_code)
            teacher_feed = source.teacher_lessons(week, teacher_id)
            common = {lesson.id for lesson in group_feed} & {lesson.id for lesson in teacher_feed}
            assert common, f"No published common lesson for {group_code}, week {week}"

            assert sync(conn, PublishedWeek(group_feed, teacher_feed), week, 1)
            route = f"{PREFIX}/schedule"
            params = {"date": week, "days": 7, "limit": 100}
            by_student = client.get(route, headers=student, params=params)
            by_teacher = client.get(route, headers=teacher, params=params)
            assert by_student.status_code == by_teacher.status_code == 200
            comparison = {item["id"]: item for item in by_student.json()}
            assert len(comparison) == len(group_feed)
            teachers_visible = {item["id"] for item in by_teacher.json()}
            identifiers = {
                row["unn_event_id"]: str(row["id"])
                for row in conn.execute(
                    "SELECT id, unn_event_id FROM schedule WHERE group_id = %s AND unn_event_id = ANY(%s)",
                    (DEMO_GROUP, [lesson.id for lesson in group_feed]),
                )
            }
            assert {identifiers[event_id] for event_id in common} <= teachers_visible
            for expected in group_feed:
                actual = comparison[identifiers[expected.id]]
                assert (actual["subject"], actual["room"]) == (expected.subject, expected.room)
                assert datetime.fromisoformat(actual["starts_at"]) == expected.starts_at
                assert datetime.fromisoformat(actual["ends_at"]) == expected.ends_at
            print(f"UNN {week}: {len(group_feed)} group lessons, {len(teacher_feed)} teacher lessons, {len(common)} shared")
