import psycopg
from conftest import PASSWORD
from test_api import PREFIX, assert_error, headers, login

from attendance import app as app_module


def test_login_normalizes_username_but_not_password(client):
    canonical, _ = login(client, "student")
    normalized, _ = login(client, "  STUDENT  ")
    assert normalized["user"] == canonical["user"]
    assert normalized["user"]["login"] == "student"

    response = client.post(f"{PREFIX}/auth/login", json={"login": "student", "password": f" {PASSWORD} "})
    assert_error(response, 401, "INVALID_CREDENTIALS")


def test_protected_read_routes_require_bearer_authentication(client):
    for path in ("/schedule", "/student/attendance"):
        response = client.get(PREFIX + path)
        assert_error(response, 401, "UNAUTHENTICATED")
        assert response.headers["www-authenticate"] == "Bearer"
        assert set(response.json()) == {"code", "message", "request_id"}


def test_login_rate_limit_resets_at_the_end_of_the_window(client, monkeypatch):
    now = 100.0
    monkeypatch.setattr(app_module, "monotonic", lambda: now)
    path = f"{PREFIX}/auth/login"
    for _ in range(20):
        assert client.post(path, json={}).status_code == 422

    limited = client.post(path, json={"login": "student", "password": PASSWORD})
    assert_error(limited, 429, "RATE_LIMITED")
    assert limited.headers["retry-after"] == "60"
    now += 60
    result = client.post(path, json={"login": "student", "password": PASSWORD})
    assert result.status_code == 200
    assert result.headers["ratelimit-remaining"] == "19"



def test_temporary_session_expiry_does_not_expire_web_session(client, seeded_database):
    browser, _ = login(client, "teacher")
    temporary = client.post(
        f"{PREFIX}/auth/login", json={"login": "student", "password": PASSWORD, "remember": False},
    )
    assert temporary.status_code == 200
    credentials = headers(temporary.json())
    assert client.get(f"{PREFIX}/student/attendance", headers=credentials).status_code == 200

    with psycopg.connect(seeded_database) as conn:
        expired = conn.execute(
            """UPDATE auth_sessions SET expires_at = now() - interval '1 second'
               WHERE user_id = (SELECT id FROM users WHERE login = 'student')"""
        )
        assert expired.rowcount == 1
    refused = client.get(f"{PREFIX}/student/attendance", headers=credentials)
    assert_error(refused, 401, "UNAUTHENTICATED")
    assert client.get(f"{PREFIX}/schedule", headers=headers(browser)).status_code == 200
