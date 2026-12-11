import pytest
from conftest import PASSWORD, QR_KEY
from fastapi.testclient import TestClient
from test_api import PREFIX, headers, login

from attendance.app import create_app
from attendance.config import Settings

BOT_TOKEN = "12345:fixture-telegram-token"
WEBHOOK_SECRET = "telegram-fixture-webhook-secret-only"
ORIGIN = "https://attendance.test"


@pytest.fixture
def mini_client(seeded_database):
    settings = Settings(
        seeded_database, "a" * 64, QR_KEY, public_base_url=ORIGIN,
        telegram_bot_token=BOT_TOKEN, telegram_webhook_secret=WEBHOOK_SECRET,
    )
    with TestClient(create_app(settings), base_url=ORIGIN) as client:
        yield client


def test_webhook_only_replies_to_private_start_or_help(mini_client):
    url = f"{PREFIX}/telegram/webhook"
    update = {"message": {"chat": {"id": 101, "type": "private"}, "text": "/start"}}
    assert mini_client.post(url, json=update).status_code == 403
    header = {"X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET}
    greeting = mini_client.post(url, json=update, headers=header)
    assert greeting.status_code == 200
    assert greeting.json()["chat_id"] == 101
    assert greeting.json()["reply_markup"]["inline_keyboard"][0][0]["web_app"]["url"] == ORIGIN + "/telegram"
    update["message"]["chat"]["type"] = "group"
    assert mini_client.post(url, json=update, headers=header).status_code == 204
    update["message"]["chat"]["type"] = "private"
    update["message"]["text"] = "password"
    assert mini_client.post(url, json=update, headers=header).status_code == 204


def test_mini_app_uses_attendance_credentials_and_separate_session(mini_client):
    web = headers(login(mini_client, "teacher")[0])
    auth = f"{PREFIX}/auth"
    for path in ("/telegram", "/telegram/link", "/telegram/logout"):
        assert mini_client.post(auth + path, json={"init_data": "telegram-profile"}).status_code == 404

    payload = {"login": "student", "password": PASSWORD, "remember": False}
    assert mini_client.post(auth + "/login", json={**payload, "password": "invalid"}).status_code == 401
    signed_in = mini_client.post(auth + "/login", json=payload)
    assert signed_in.status_code == 200
    assert "set-cookie" not in signed_in.headers
    assert signed_in.json()["user"]["role"] == "ROLE_STUDENT"
    assert signed_in.json()["expires_in"] == 900
    mini = headers(signed_in.json())
    assert mini_client.get(f"{PREFIX}/student/attendance", headers=mini).status_code == 200
    assert mini_client.get(f"{PREFIX}/schedule/options", headers=mini).status_code == 403
    ended = mini_client.post(auth + "/logout", headers=mini, json={})
    assert ended.status_code == 204
    assert "set-cookie" not in ended.headers
    assert mini_client.get(f"{PREFIX}/schedule", headers=mini).status_code == 401
    assert mini_client.get(f"{PREFIX}/schedule", headers=web).status_code == 200
    assert mini_client.post(auth + "/refresh", json={}).json()["user"]["login"] == "teacher"
    mini_teacher = mini_client.post(auth + "/login", json={**payload, "login": "teacher"})
    assert mini_teacher.json()["user"]["role"] == "ROLE_TEACHER"
    assert mini_client.get(f"{PREFIX}/schedule/options", headers=headers(mini_teacher.json())).status_code == 200
