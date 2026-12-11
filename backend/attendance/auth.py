import os
from datetime import UTC, datetime, timedelta
from typing import Annotated
from uuid import UUID, uuid4

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .db import Db
from .errors import fail, unauthenticated
from .models import Input, Login, Tokens, User

router = APIRouter(prefix="/auth", tags=["auth"])
hasher = PasswordHasher(memory_cost=32768, time_cost=3, parallelism=2)
DUMMY_HASH = hasher.hash(os.urandom(32))
ACCESS_LIFETIME = timedelta(minutes=15)
REFRESH_LIFETIME = timedelta(days=7)
COOKIE_NAME = "attendance_refresh"
COOKIE_PATH = "/api/v1/auth"
ISSUER = "attendance"
AUTH_ROW = """
    SELECT a.id AS auth_id, a.refresh_id, a.expires_at,
           u.id, u.login, u.display_name, u.role, u.group_id
    FROM auth_sessions a JOIN users u ON u.id = a.user_id
    WHERE a.id = %s AND a.user_id = %s AND a.expires_at > clock_timestamp()
"""
OptionalBearer = Annotated[HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))]


def token_claims(request: Request, encoded: str, kind: str) -> dict:
    try:
        claims = jwt.decode(
            encoded, request.app.state.settings.auth_key, algorithms=["HS256"],
            issuer=ISSUER, audience=f"attendance:{kind}",
            options={"require": ["sub", "sid", "jti", "iat", "exp"]},
        )
        return {name: UUID(claims[name]) for name in ("sub", "sid", "jti")}
    except (jwt.InvalidTokenError, ValueError, TypeError):
        unauthenticated()


def encode_token(key: str, row: dict, kind: str, identifier: UUID, now: datetime, expiry: datetime):
    return jwt.encode(
        {
            "iss": ISSUER, "aud": f"attendance:{kind}",
            "sub": str(row["id"]), "sid": str(row["auth_id"]), "jti": str(identifier),
            "iat": now, "exp": expiry,
        },
        key, algorithm="HS256",
    )


def issue_access(request: Request, row: dict, now: datetime) -> Tokens:
    access_until = min(row["expires_at"], now + ACCESS_LIFETIME)
    access = encode_token(request.app.state.settings.auth_key, row, "access", uuid4(), now, access_until)
    return Tokens(
        user=User.model_validate(row), access_token=access,
        expires_in=int((access_until - now).total_seconds()),
    )


def issue_tokens(request: Request, response: Response, row: dict, now: datetime) -> Tokens:
    settings = request.app.state.settings
    refresh = encode_token(settings.auth_key, row, "refresh", row["refresh_id"], now, row["expires_at"])
    response.set_cookie(
        COOKIE_NAME, refresh, max_age=int((row["expires_at"] - now).total_seconds()),
        path=COOKIE_PATH, secure=settings.secure_cookies, httponly=True, samesite="strict",
    )
    return issue_access(request, row, now)


def current_user(
    request: Request, conn: Db,
    credentials: OptionalBearer,
) -> dict:
    if credentials is None:
        unauthenticated()
    claims = token_claims(request, credentials.credentials, "access")
    row = conn.execute(AUTH_ROW, (claims["sid"], claims["sub"])).fetchone()
    if row is None:
        unauthenticated()
    return row


def teacher(user: Annotated[dict, Depends(current_user)]) -> dict:
    if user["role"] != "ROLE_TEACHER":
        fail(403, "ROLE_FORBIDDEN", "Действие доступно преподавателю.")
    return user


def student(user: Annotated[dict, Depends(current_user)]) -> dict:
    if user["role"] != "ROLE_STUDENT":
        fail(403, "ROLE_FORBIDDEN", "Действие доступно студенту.")
    return user


CurrentUser = Annotated[dict, Depends(current_user)]
Teacher = Annotated[dict, Depends(teacher)]
Student = Annotated[dict, Depends(student)]


def verify_credentials(conn: Db, login_name: str, password: str) -> dict:
    row = conn.execute(
        "SELECT id, login, display_name, role, password_hash FROM users WHERE login = %s",
        (login_name.strip().lower(),),
    ).fetchone()
    try:
        hasher.verify(row["password_hash"] if row else DUMMY_HASH, password)
    except VerifyMismatchError:
        row = None
    if row is None:
        fail(401, "INVALID_CREDENTIALS", "Проверьте логин и пароль.")
    return row


def create_auth_session(conn: Db, row: dict, now: datetime, lifetime: timedelta) -> dict:
    conn.execute("DELETE FROM auth_sessions WHERE expires_at <= %s", (now,))
    row.update(auth_id=uuid4(), refresh_id=uuid4(), expires_at=now + lifetime)
    conn.execute(
        "INSERT INTO auth_sessions (id, user_id, refresh_id, expires_at) VALUES (%s, %s, %s, %s)",
        (row["auth_id"], row["id"], row["refresh_id"], row["expires_at"]),
    )
    return row


def revoke_auth_session(conn: Db, session_id: UUID, user_id: UUID) -> None:
    conn.execute("DELETE FROM auth_sessions WHERE id = %s AND user_id = %s", (session_id, user_id))


@router.post("/login")
def login(payload: Login, request: Request, response: Response, conn: Db) -> Tokens:
    row = verify_credentials(conn, payload.login, payload.password)
    now = datetime.now(UTC)
    if not payload.remember:
        return issue_access(request, create_auth_session(conn, row, now, ACCESS_LIFETIME), now)
    create_auth_session(conn, row, now, REFRESH_LIFETIME)
    return issue_tokens(request, response, row, now)


@router.post("/refresh")
def refresh(payload: Input, request: Request, response: Response, conn: Db) -> Tokens:
    encoded = request.cookies.get(COOKIE_NAME)
    if not encoded:
        unauthenticated()
    claims = token_claims(request, encoded, "refresh")
    row = conn.execute(AUTH_ROW + " FOR UPDATE OF a", (claims["sid"], claims["sub"])).fetchone()
    if row is None or row["refresh_id"] != claims["jti"]:
        unauthenticated()
    row["refresh_id"] = uuid4()
    conn.execute("UPDATE auth_sessions SET refresh_id = %s WHERE id = %s", (row["refresh_id"], row["auth_id"]))
    return issue_tokens(request, response, row, datetime.now(UTC))


@router.post("/logout", status_code=204)
def logout(payload: Input, request: Request, conn: Db, credentials: OptionalBearer) -> Response:
    encoded = credentials.credentials if credentials else request.cookies.get(COOKIE_NAME)
    if encoded:
        try:
            claims = token_claims(request, encoded, "access" if credentials else "refresh")
        except HTTPException as exc:
            if exc.status_code != 401:
                raise
        else:
            revoke_auth_session(conn, claims["sid"], claims["sub"])
    response = Response(status_code=204)
    if credentials:
        return response
    response.delete_cookie(
        COOKIE_NAME, path=COOKIE_PATH, secure=request.app.state.settings.secure_cookies,
        httponly=True, samesite="strict",
    )
    return response
