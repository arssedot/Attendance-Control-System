import argparse
import hashlib
import os
from datetime import date, datetime, time, timedelta
from pathlib import Path
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

import psycopg
from argon2.exceptions import VerifyMismatchError

from .auth import hasher
from .config import MOSCOW
from .unn_sync import bind_group, enqueue_current_weeks

ROOT = Path(__file__).resolve().parents[1]
SCHEMA_LOCK = 203807243
DEMO_GROUP = UUID("10000000-0000-0000-0000-000000000001")
OTHER_GROUP = UUID("10000000-0000-0000-0000-000000000002")
UNN_DEMO_GROUP_CODE = "3823Б1ПР3"
UNN_DEMO_GROUP_ID = 281474976735128
UNN_DEMO_LECTURER_ID = 3912
UNN_DEMO_LOGINS = ("lebedevig", "borunovva")


def migrate(conn: psycopg.Connection, down: bool = False):
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (SCHEMA_LOCK,))
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version text PRIMARY KEY,
            checksum text NOT NULL,
            applied_at timestamptz NOT NULL DEFAULT now()
        )
        """
    )
    applied = dict(conn.execute("SELECT version, checksum FROM schema_migrations").fetchall())
    migrations = sorted((ROOT / "migrations").glob("*.up.sql"))
    versions = {path.name.removesuffix(".up.sql"): path for path in migrations}
    for version, expected in applied.items():
        path = versions.get(version)
        if path is None or checksum(path) != expected:
            raise RuntimeError(f"Applied migration is missing or changed: {version}")

    if down:
        if applied:
            version = max(applied)
            path = versions[version].with_name(f"{version}.down.sql")
            conn.execute(path.read_text(encoding="utf-8"))
            conn.execute("DELETE FROM schema_migrations WHERE version = %s", (version,))
        return

    for version, path in versions.items():
        if version not in applied:
            conn.execute(path.read_text(encoding="utf-8"))
            conn.execute("INSERT INTO schema_migrations (version, checksum) VALUES (%s, %s)", (version, checksum(path)))


def checksum(path: Path) -> str:
    return hashlib.sha256(path.read_text(encoding="utf-8").encode()).hexdigest()


def seed_demo(conn: psycopg.Connection, password: str):
    if not 12 <= len(password) <= 256:
        raise ValueError("DEMO_PASSWORD must be between 12 and 256 characters")
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (SCHEMA_LOCK,))
    conn.execute((ROOT / "fixtures" / "demo_reference.sql").read_text(encoding="utf-8"))
    accounts = [
        ("20000000-0000-0000-0000-000000000001", "teacher", "Анна Морозова", "ROLE_TEACHER", None),
        ("20000000-0000-0000-0000-000000000002", "student", "Илья Соколов", "ROLE_STUDENT", DEMO_GROUP),
        ("20000000-0000-0000-0000-000000000003", "student2", "Мария Новикова", "ROLE_STUDENT", DEMO_GROUP),
        ("20000000-0000-0000-0000-000000000004", "other", "Олег Волков", "ROLE_STUDENT", OTHER_GROUP),
    ]
    with conn.cursor() as cursor:
        cursor.executemany(
            """
            INSERT INTO users (id, login, display_name, role, group_id, password_hash)
            VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING
            """,
            [(*account, hasher.hash(password)) for account in accounts],
        )
    conn.execute((ROOT / "fixtures" / "demo_schedule.sql").read_text(encoding="utf-8"))


def seed_unn_demo(
    conn: psycopg.Connection, password: str, group_code: str, teacher_name: str, student_name: str,
    *, default_logins: tuple[str, str] = ("teacher-unn", "student-unn"), replace_name: bool = True,
) -> tuple[UUID, UUID]:
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (SCHEMA_LOCK,))
    group = conn.execute("SELECT id FROM groups WHERE unn_code = %s", (group_code,)).fetchone()
    if group is None:
        raise SystemExit("Bind the official group before creating the demo accounts.")
    account_ids = []
    for kind, name, group_id, default_login in (
        ("teacher", teacher_name.strip(), None, default_logins[0]),
        ("student", student_name.strip(), group[0], default_logins[1]),
    ):
        prefix = f"UNN_DEMO_{kind.upper()}"
        legacy_login = f"{kind}-unn"
        login = (os.environ.get(f"{prefix}_LOGIN") or default_login).strip().lower()
        account_password = os.environ.get(f"{prefix}_PASSWORD") or password
        role = f"ROLE_{kind.upper()}"
        if not login or len(login) > 254:
            raise ValueError(f"{prefix}_LOGIN must be between 1 and 254 characters")
        if not 12 <= len(account_password) <= 256:
            raise ValueError(f"{prefix}_PASSWORD or DEMO_PASSWORD must be between 12 and 256 characters")
        if login != legacy_login:
            conn.execute(
                """
                UPDATE users SET login = %s
                WHERE login = %s AND display_name = %s AND role = %s
                  AND group_id IS NOT DISTINCT FROM %s
                  AND NOT EXISTS (SELECT 1 FROM users WHERE login = %s)
                """,
                (login, legacy_login, name, role, group_id, login),
            )
        current = conn.execute("SELECT password_hash FROM users WHERE login = %s FOR UPDATE", (login,)).fetchone()
        try:
            same_password = current is not None and hasher.verify(current[0], account_password)
        except VerifyMismatchError:
            same_password = False
        password_hash = current[0] if same_password else hasher.hash(account_password)
        updated = conn.execute(
            """
            INSERT INTO users (id, login, display_name, role, group_id, password_hash)
            VALUES (%s, %s, %s, %s, %s, %s)
            ON CONFLICT (login) DO UPDATE SET display_name = excluded.display_name, group_id = excluded.group_id,
                password_hash = excluded.password_hash
            WHERE users.role = excluded.role
              AND (%s OR users.display_name = excluded.display_name)
              AND (users.group_id IS NOT DISTINCT FROM excluded.group_id OR NOT EXISTS (
                  SELECT 1 FROM attendance WHERE student_id = users.id
              ))
            RETURNING id
            """,
            (uuid4(), login, name, role, group_id, password_hash, replace_name),
        ).fetchone()
        if not updated:
            raise SystemExit(f"Cannot repurpose demo login {login} because it has conflicting data.")
        if not same_password:
            conn.execute("DELETE FROM auth_sessions WHERE user_id = %s", (updated[0],))
        account_ids.append(updated[0])
    return account_ids[0], account_ids[1]


def seed_named_unn_demo(conn: psycopg.Connection, password: str):
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (SCHEMA_LOCK,))
    group = conn.execute("SELECT name FROM groups WHERE unn_id = %s", (UNN_DEMO_GROUP_ID,)).fetchone()
    bind_group(conn, UNN_DEMO_GROUP_ID, UNN_DEMO_GROUP_CODE, group[0] if group else None)
    teacher_id, _ = seed_unn_demo(
        conn, password, UNN_DEMO_GROUP_CODE, "Лебедев Илья Геннадьевич", "Борунов Владислав Алексеевич",
        default_logins=UNN_DEMO_LOGINS, replace_name=False,
    )
    updated = conn.execute(
        "UPDATE users SET unn_id = %s WHERE id = %s AND (unn_id IS NULL OR unn_id = %s)",
        (UNN_DEMO_LECTURER_ID, teacher_id, UNN_DEMO_LECTURER_ID),
    )
    if not updated.rowcount:
        raise SystemExit("The demo teacher is linked to a different UNN lecturer.")
    enqueue_current_weeks(conn)


def seed_location_demo(conn: psycopg.Connection, teacher_login: str, student_login: str, password: str, day: date):
    if not 12 <= len(password) <= 256:
        raise ValueError("UNN_DEMO_STUDENT_PASSWORD or DEMO_PASSWORD must be between 12 and 256 characters")
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (SCHEMA_LOCK,))
    teacher = conn.execute(
        "SELECT id FROM users WHERE login = %s AND role = 'ROLE_TEACHER' AND unn_id = %s",
        (teacher_login, UNN_DEMO_LECTURER_ID),
    ).fetchone()
    if teacher is None:
        raise SystemExit("Bind the demo teacher to UNN lecturer 3912 first.")
    building_id = uuid5(NAMESPACE_URL, "attendance/location-demo/building")
    conn.execute(
        """
        INSERT INTO buildings (id, name, latitude, longitude, radius_m, max_accuracy_m)
        VALUES (%s, 'Тестовый корпус', 56.315917, 44.022324, 220, 150)
        ON CONFLICT (id) DO NOTHING
        """,
        (building_id,),
    )
    students = {
        "3823Б1ПР1": "demo-3823b1pr1",
        "3823Б1ПР2": "demo-3823b1pr2",
        UNN_DEMO_GROUP_CODE: student_login,
        "3823Б1ПР4": "demo-3823b1pr4",
        "3826С1СБ1": "demo-3826s1sb1",
    }
    starts = datetime.combine(day, time(18), MOSCOW)
    for code, login in students.items():
        group = conn.execute("SELECT id FROM groups WHERE unn_code = %s", (code,)).fetchone()
        if group is None:
            raise SystemExit(f"Bind UNN group {code} first.")
        current = conn.execute(
            "SELECT id, role, group_id, password_hash FROM users WHERE login = %s FOR UPDATE", (login,),
        ).fetchone()
        if code == UNN_DEMO_GROUP_CODE:
            if current is None or current[1:3] != ("ROLE_STUDENT", group[0]):
                raise SystemExit(f"Create the existing demo student for {code} first.")
        else:
            student_id = uuid5(NAMESPACE_URL, f"attendance/location-demo/student/{code}")
            if current is None:
                conn.execute(
                    """
                    INSERT INTO users (id, login, display_name, role, group_id, password_hash)
                    VALUES (%s, %s, %s, 'ROLE_STUDENT', %s, %s)
                    """,
                    (student_id, login, f"Тестовый студент {code}", group[0], hasher.hash(password)),
                )
            elif current[:3] != (student_id, "ROLE_STUDENT", group[0]):
                raise SystemExit(f"Cannot reuse demo login {login} because it has conflicting data.")
            else:
                try:
                    hasher.verify(current[3], password)
                except VerifyMismatchError:
                    conn.execute("UPDATE users SET password_hash = %s WHERE id = %s", (hasher.hash(password), student_id))
                    conn.execute("DELETE FROM auth_sessions WHERE user_id = %s", (student_id,))

        lesson_id = uuid5(NAMESPACE_URL, f"attendance/location-demo/lesson/{teacher[0]}/{code}/{day}")
        conn.execute(
            """
            INSERT INTO schedule (id, subject, group_id, teacher_id, building_id, room, starts_at, ends_at, teacher_managed)
            VALUES (%s, 'Тест геолокации', %s, %s, %s, '—', %s, %s, true)
            ON CONFLICT (id) DO NOTHING
            """,
            (lesson_id, group[0], teacher[0], building_id, starts, starts + timedelta(minutes=90)),
        )


def main():
    parser = argparse.ArgumentParser(description="Manage the Attendance database")
    commands = parser.add_subparsers(dest="command", required=True)
    for command in ("migrate", "downgrade"):
        commands.add_parser(command)
    commands.add_parser("seed-demo", help="Create the local and UNN demo accounts")
    demo = commands.add_parser("seed-unn-demo")
    demo.add_argument("--group", required=True)
    demo.add_argument("--teacher-name", required=True)
    demo.add_argument("--student-name", required=True)
    location_demo = commands.add_parser("seed-location-demo")
    location_demo.add_argument("--date", type=date.fromisoformat, default=datetime.now(MOSCOW).date())
    args = parser.parse_args()
    with psycopg.connect(os.environ["DATABASE_URL"], connect_timeout=5) as conn:
        if args.command == "seed-demo":
            password = os.environ["DEMO_PASSWORD"]
            seed_demo(conn, password)
            seed_named_unn_demo(conn, password)
        elif args.command == "seed-unn-demo":
            seed_unn_demo(conn, os.getenv("DEMO_PASSWORD", ""), args.group, args.teacher_name, args.student_name)
        elif args.command == "seed-location-demo":
            seed_location_demo(
                conn,
                os.getenv("UNN_DEMO_TEACHER_LOGIN") or UNN_DEMO_LOGINS[0],
                os.getenv("UNN_DEMO_STUDENT_LOGIN") or UNN_DEMO_LOGINS[1],
                os.getenv("UNN_DEMO_STUDENT_PASSWORD") or os.getenv("DEMO_PASSWORD", ""),
                args.date,
            )
        else:
            migrate(conn, down=args.command == "downgrade")


if __name__ == "__main__":
    main()
