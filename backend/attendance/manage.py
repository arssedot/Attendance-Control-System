import argparse
import hashlib
import os
from pathlib import Path
from uuid import UUID, uuid4

import psycopg
from argon2.exceptions import VerifyMismatchError

from .auth import hasher

ROOT = Path(__file__).resolve().parents[1]
SCHEMA_LOCK = 203807243
DEMO_GROUP = UUID("10000000-0000-0000-0000-000000000001")
OTHER_GROUP = UUID("10000000-0000-0000-0000-000000000002")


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


def seed_unn_demo(conn: psycopg.Connection, password: str, args):
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (SCHEMA_LOCK,))
    group = conn.execute("SELECT id FROM groups WHERE unn_code = %s", (args.group,)).fetchone()
    if group is None:
        raise SystemExit("Bind the official group before creating the demo accounts.")
    for kind, name, group_id in (
        ("teacher", args.teacher_name.strip(), None),
        ("student", args.student_name.strip(), group[0]),
    ):
        prefix = f"UNN_DEMO_{kind.upper()}"
        legacy_login = f"{kind}-unn"
        login = (os.environ.get(f"{prefix}_LOGIN") or legacy_login).strip().lower()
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
              AND (users.group_id IS NOT DISTINCT FROM excluded.group_id OR NOT EXISTS (
                  SELECT 1 FROM attendance WHERE student_id = users.id
              ))
            RETURNING id
            """,
            (uuid4(), login, name, role, group_id, password_hash),
        ).fetchone()
        if not updated:
            raise SystemExit(f"Cannot repurpose demo login {login} because it has conflicting data.")
        if not same_password:
            conn.execute("DELETE FROM auth_sessions WHERE user_id = %s", (updated[0],))


def main():
    parser = argparse.ArgumentParser(description="Manage the Attendance database")
    commands = parser.add_subparsers(dest="command", required=True)
    for command in ("migrate", "downgrade", "seed-demo"):
        commands.add_parser(command)
    demo = commands.add_parser("seed-unn-demo")
    demo.add_argument("--group", required=True)
    demo.add_argument("--teacher-name", required=True)
    demo.add_argument("--student-name", required=True)
    args = parser.parse_args()
    with psycopg.connect(os.environ["DATABASE_URL"], connect_timeout=5) as conn:
        if args.command == "seed-demo":
            seed_demo(conn, os.environ["DEMO_PASSWORD"])
        elif args.command == "seed-unn-demo":
            seed_unn_demo(conn, os.getenv("DEMO_PASSWORD", ""), args)
        else:
            migrate(conn, down=args.command == "downgrade")


if __name__ == "__main__":
    main()
