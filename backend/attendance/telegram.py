import hashlib
import hmac
import json
import re
from datetime import UTC, datetime, timedelta
from typing import Annotated
from urllib.parse import parse_qsl

from fastapi import APIRouter, Header, Request, Response
from psycopg.errors import UniqueViolation
from pydantic import Field

from .auth import (
    ACCESS_LIFETIME,
    CurrentUser,
    create_auth_session,
    issue_access,
    revoke_auth_session,
    verify_credentials,
)
from .config import Settings
from .db import Db
from .errors import fail
from .models import Input, Tokens

router = APIRouter(tags=["telegram"])
INIT_DATA_MAX_AGE = timedelta(minutes=5)


class TelegramInit(Input):
    init_data: str = Field(min_length=1, max_length=8192)


class TelegramLink(TelegramInit):
    login: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=256)
    replace_existing: bool = False


def verified_telegram_id(init_data: str, bot_token: str, now: datetime) -> int:
    pairs = parse_qsl(init_data, strict_parsing=True, errors="strict", max_num_fields=32)
    fields = dict(pairs)
    signature = fields.pop("hash", "")
    if len(fields) + 1 != len(pairs) or not re.fullmatch(r"[0-9a-f]{64}", signature):
        raise ValueError("Invalid Telegram fields")
    if any(not re.fullmatch(r"[a-z_]+", key) or "\n" in value or "\r" in value for key, value in fields.items()):
        raise ValueError("Invalid Telegram fields")
    check_string = "\n".join(f"{key}={value}" for key, value in sorted(fields.items()))
    secret = hmac.digest(b"WebAppData", bot_token.encode(), hashlib.sha256)
    expected = hmac.new(secret, check_string.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature, expected):
        raise ValueError("Invalid Telegram signature")
    age = now.timestamp() - int(fields["auth_date"])
    if not -30 <= age <= INIT_DATA_MAX_AGE.total_seconds():
        raise ValueError("Expired Telegram session")
    user = json.loads(fields["user"])
    telegram_id = user.get("id") if isinstance(user, dict) else None
    if type(telegram_id) is not int or not 0 < telegram_id < 2**63:
        raise ValueError("Invalid Telegram user")
    return telegram_id


def require_telegram(settings: Settings) -> Settings:
    if not settings.telegram_enabled:
        fail(404, "TELEGRAM_DISABLED", "Вход через Telegram на этом стенде недоступен.")
    return settings


def request_identity(request: Request, payload: TelegramInit, now: datetime) -> int:
    settings = require_telegram(request.app.state.settings)
    try:
        return verified_telegram_id(payload.init_data, settings.telegram_bot_token, now)
    except (ValueError, KeyError):
        fail(401, "INVALID_TELEGRAM_DATA", "Откройте Mini App заново из бота Telegram.")


@router.post("/auth/telegram")
def exchange(payload: TelegramInit, request: Request, conn: Db) -> Tokens:
    now = datetime.now(UTC)
    telegram_id = request_identity(request, payload, now)
    row = conn.execute(
        """
        SELECT u.id, u.login, u.display_name, u.role
        FROM telegram_accounts t JOIN users u ON u.id = t.user_id
        WHERE t.telegram_id = %s
        """,
        (telegram_id,),
    ).fetchone()
    if row is None:
        fail(404, "TELEGRAM_NOT_LINKED", "Привяжите учётную запись Attendance.")
    return issue_access(request, create_auth_session(conn, row, now, ACCESS_LIFETIME), now)


@router.post("/auth/telegram/link")
def link(payload: TelegramLink, request: Request, conn: Db) -> Tokens:
    now = datetime.now(UTC)
    telegram_id = request_identity(request, payload, now)
    row = verify_credentials(conn, payload.login, payload.password)
    try:
        matched = conn.execute(
            """
            INSERT INTO telegram_accounts (telegram_id, user_id) VALUES (%s, %s)
            ON CONFLICT (telegram_id) DO UPDATE SET user_id = excluded.user_id
            WHERE telegram_accounts.user_id = excluded.user_id OR %s
            RETURNING user_id
            """,
            (telegram_id, row["id"], payload.replace_existing),
        ).fetchone()
    except UniqueViolation:
        matched = None
    if not matched:
        fail(409, "TELEGRAM_LINK_CONFLICT", "Эта учётная запись Attendance или профиль Telegram уже привязаны.")
    return issue_access(request, create_auth_session(conn, row, now, ACCESS_LIFETIME), now)


@router.post("/auth/telegram/logout", status_code=204)
def logout(request: Request, conn: Db, user: CurrentUser) -> Response:
    require_telegram(request.app.state.settings)
    revoke_auth_session(conn, user["auth_id"], user["id"])
    return Response(status_code=204)


@router.post("/telegram/webhook", include_in_schema=False, response_model=None)
def webhook(
    payload: dict, request: Request,
    secret_header: Annotated[str | None, Header(alias="X-Telegram-Bot-Api-Secret-Token")] = None,
) -> dict | Response:
    settings = require_telegram(request.app.state.settings)
    if not hmac.compare_digest((secret_header or "").encode(), settings.telegram_webhook_secret.encode()):
        fail(403, "TELEGRAM_WEBHOOK_FORBIDDEN", "Вебхук Telegram недоступен.")
    message = payload.get("message")
    if not isinstance(message, dict):
        return Response(status_code=204)
    chat, text = message.get("chat"), message.get("text")
    if not isinstance(chat, dict) or chat.get("type") != "private" or type(chat.get("id")) is not int:
        return Response(status_code=204)
    if not isinstance(text, str) or not re.match(r"^/(?:start|help)(?:@[A-Za-z0-9_]+)?(?:\s|$)", text):
        return Response(status_code=204)
    return {
        "method": "sendMessage",
        "chat_id": chat["id"],
        "text": "Откройте личный кабинет Attendance.",
        "reply_markup": {"inline_keyboard": [[
            {"text": "Открыть Attendance", "web_app": {"url": f"{settings.public_base_url}/telegram"}},
        ]]},
    }
