import psycopg
import pytest
from test_api import PREFIX, headers, login

from attendance.demo_students import DemoStudent, seed_students


def test_seed_students_accepts_local_and_linked_groups_without_replacing_other_accounts(client, seeded_database):
    password = "test-group"
    students = [
        DemoStudent(login="group-one", password=password, group="ТЕСТ-01", unn_id=281474976700001),
        DemoStudent(login="group-five", password=password, group="ТЕСТ-05"),
    ]
    with psycopg.connect(seeded_database) as conn:
        seed_students(conn, students)

    for student, expected_import in zip(students, ("LOADING", "LOCAL"), strict=True):
        result = client.post(f"{PREFIX}/auth/login", json={"login": student.login, "password": password})
        assert result.status_code == 200
        assert result.json()["user"]["role"] == "ROLE_STUDENT"
        assert result.json()["user"]["display_name"] == f"Тестовый студент {student.group}"
        with psycopg.connect(seeded_database) as conn:
            seed_students(conn, students)
        response = client.post(f"{PREFIX}/schedule/import?week=2030-09-02", headers=headers(result.json()))
        assert response.json()["state"] == expected_import

    conflicting = DemoStudent(login="teacher", password=password, group="ТЕСТ-05")
    with pytest.raises(ValueError, match="conflicting data"), psycopg.connect(seeded_database) as conn:
        seed_students(conn, [conflicting])
    teacher, _ = login(client, "teacher")
    assert teacher["user"]["role"] == "ROLE_TEACHER"
