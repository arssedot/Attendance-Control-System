from datetime import date, datetime, timedelta
from typing import Literal

from .config import MOSCOW
from .db import Db
from .unn_source import monday

State = Literal["LOCAL", "LOADING", "READY", "STALE", "UNAVAILABLE"]


def request_week(conn: Db, kind: str, identifier: int, week: date) -> State:
    # Keep successful empty responses too, so viewing them does not repeatedly hit the source.
    recent = week >= monday(datetime.now(MOSCOW).date()) - timedelta(weeks=1)
    freshness = timedelta(minutes=30) if recent else timedelta(days=1)
    conn.execute(
        """
        INSERT INTO unn_weeks (kind, unn_id, week, requested_at) VALUES (%s, %s, %s, now())
        ON CONFLICT (kind, unn_id, week) DO UPDATE SET requested_at = now(), available_at = now(), failed_at = NULL
        WHERE unn_weeks.requested_at IS NULL AND unn_weeks.available_at <= now()
          AND (unn_weeks.synced_at IS NULL OR unn_weeks.synced_at < now() - %s)
        """,
        (kind, identifier, week, freshness),
    )
    row = conn.execute(
        "SELECT requested_at, synced_at, failed_at FROM unn_weeks WHERE kind = %s AND unn_id = %s AND week = %s",
        (kind, identifier, week),
    ).fetchone()
    if row["requested_at"]:
        return "LOADING"
    if row["failed_at"]:
        return "STALE" if row["synced_at"] else "UNAVAILABLE"
    return "READY"


def claim_week(conn: Db) -> dict | None:
    return conn.execute(
        """
        WITH pending AS (
            SELECT kind, unn_id, week FROM unn_weeks WHERE requested_at IS NOT NULL AND available_at <= now()
            ORDER BY requested_at DESC LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        UPDATE unn_weeks u SET available_at = now() + interval '2 minutes'
        FROM pending p WHERE (u.kind, u.unn_id, u.week) = (p.kind, p.unn_id, p.week)
        RETURNING u.kind, u.unn_id, u.week
        """
    ).fetchone()


def finish_week(conn: Db, kind: str, identifier: int, week: date, success: bool):
    conn.execute(
        """
        INSERT INTO unn_weeks (kind, unn_id, week, synced_at, failed_at, available_at)
        VALUES (%s, %s, %s, CASE WHEN %s THEN now() END, CASE WHEN NOT %s THEN now() END,
                CASE WHEN %s THEN now() ELSE now() + interval '1 minute' END)
        ON CONFLICT (kind, unn_id, week) DO UPDATE SET
            requested_at = NULL, synced_at = COALESCE(excluded.synced_at, unn_weeks.synced_at),
            failed_at = excluded.failed_at, available_at = excluded.available_at
        """,
        (kind, identifier, week, success, success, success),
    )
