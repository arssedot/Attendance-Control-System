"""Provision test students from private JSON supplied on stdin."""

import os
import sys
from uuid import NAMESPACE_URL, uuid4, uuid5

import psycopg
from argon2.exceptions import VerifyMismatchError
from pydantic import BaseModel, ConfigDict, Field, SecretStr, TypeAdapter, ValidationError

from .auth import hasher
from .manage import SCHEMA_LOCK
from .unn_sync import bind_group, enqueue_current_weeks


class DemoStudent(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    login: str = Field(pattern=r"^[a-z0-9][a-z0-9._-]{0,253}$")
    password: SecretStr = Field(min_length=10, max_length=256)
    group: str = Field(min_length=1, max_length=250)
    unn_id: int | None = Field(default=None, gt=0)


def seed_students(conn: psycopg.Connection, students: list[DemoStudent]):
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (SCHEMA_LOCK,))
    for student in students:
        if student.unn_id:
            group = conn.execute("SELECT id, unn_code FROM groups WHERE unn_id = %s", (student.unn_id,)).fetchone()
            if group and group[1] != student.group:
                raise ValueError(f"UNN group ID does not match {student.group}")
            if not group:
                bind_group(conn, student.unn_id, student.group, None)
            group_id, = conn.execute("SELECT id FROM groups WHERE unn_id = %s", (student.unn_id,)).fetchone()
        else:
            conn.execute("INSERT INTO groups (id, name) VALUES (%s, %s) ON CONFLICT (name) DO NOTHING", (uuid4(), student.group))
            group_id, = conn.execute("SELECT id FROM groups WHERE name = %s", (student.group,)).fetchone()

        student_id = uuid5(NAMESPACE_URL, f"attendance/test-student/{student.login}")
        current = conn.execute(
            "SELECT id, role, group_id, password_hash FROM users WHERE login = %s FOR UPDATE", (student.login,),
        ).fetchone()
        password = student.password.get_secret_value()
        if current is None:
            conn.execute(
                """
                INSERT INTO users (id, login, display_name, role, group_id, password_hash)
                VALUES (%s, %s, %s, 'ROLE_STUDENT', %s, %s)
                """,
                (student_id, student.login, f"Тестовый студент {student.group}", group_id, hasher.hash(password)),
            )
        elif current[:3] != (student_id, "ROLE_STUDENT", group_id):
            raise ValueError(f"Cannot reuse demo login {student.login} because it has conflicting data")
        else:
            try:
                hasher.verify(current[3], password)
            except VerifyMismatchError:
                conn.execute("UPDATE users SET password_hash = %s WHERE id = %s", (hasher.hash(password), student_id))
                conn.execute("DELETE FROM auth_sessions WHERE user_id = %s", (student_id,))
    enqueue_current_weeks(conn)


def main():
    try:
        students = TypeAdapter(list[DemoStudent]).validate_json(sys.stdin.buffer.read().decode("utf-8-sig"))
    except (ValidationError, UnicodeError):
        raise SystemExit("Expected private JSON with login, password, group and optional unn_id for each student.") from None
    if not students or len({student.login for student in students}) != len(students):
        raise SystemExit("Supply at least one test student and use each login once.")
    try:
        with psycopg.connect(os.environ["DATABASE_URL"], connect_timeout=5) as conn:
            seed_students(conn, students)
    except ValueError as error:
        raise SystemExit(str(error)) from None
    print(f"Test student accounts ready: {len(students)}")


if __name__ == "__main__":
    main()
