import hmac
import json
from datetime import UTC, datetime, timedelta
from urllib.parse import urlencode

import pytest
from conftest import PASSWORD, QR_KEY
from fastapi.testclient import TestClient
from test_api import GEO, PREFIX, current_lesson, headers, login, open_lesson

from attendance.app import create_app
from attendance.config import Settings
from attendance.telegram import verified_telegram_id

BOT_TOKEN = "12345:fixture-telegram-token"
WEBHOOK_SECRET = "telegram-fixture-webhook-secret-only"
ORIGIN = "https://attendance.test"


def signed(telegram_id=101, *, when=None):
    fields = {
        "auth_date": str(int((when or datetime.now(UTC)).timestamp())),
        "query_id": "test-query",
        "user": json.dumps({"id": telegram_id, "first_name": "Проверка +&="}, ensure_ascii=False),
    }
    data = "\n".join(f"{key}={value}" for key, value in sorted(fields.items()))
    secret = hmac.digest(b"WebAppData", BOT_TOKEN.encode(), "sha256")
    return urlencode({**fields, "hash": hmac.digest(secret, data.encode(), "sha256").hex()})


@pytest.fixture
def mini_client(seeded_database):
    settings = Settings(
        seeded_database, "a" * 64, QR_KEY, public_base_url=ORIGIN,
        telegram_bot_token=BOT_TOKEN, telegram_webhook_secret=WEBHOOK_SECRET,
    )
    with TestClient(create_app(settings), base_url=ORIGIN) as client:
        yield client


def test_telegram_signature_and_freshness():
    now = datetime.now(UTC)
    data = signed(when=now)
    assert verified_telegram_id(data, BOT_TOKEN, now) == 101
    with pytest.raises(ValueError):
        verified_telegram_id(data, BOT_TOKEN, now + timedelta(minutes=6))
    with pytest.raises(ValueError):
        verified_telegram_id(signed(when=now + timedelta(minutes=1)), BOT_TOKEN, now)
    with pytest.raises(ValueError):
        verified_telegram_id(data.replace("101", "102", 1), BOT_TOKEN, now)
    with pytest.raises(ValueError):
        verified_telegram_id(data + "&auth_date=0", BOT_TOKEN, now)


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


def test_telegram_account_binding_and_attendance(mini_client):
    url = f"{PREFIX}/auth/telegram"
    init_data = signed()
    payload = {"init_data": init_data, "login": "student", "password": PASSWORD}
    assert mini_client.post(url, json={"init_data": "auth_date=0"}).status_code == 401
    assert mini_client.post(url, json={"init_data": init_data}).json()["code"] == "TELEGRAM_NOT_LINKED"
    assert mini_client.post(url + "/link", json={**payload, "password": "other"}).status_code == 401
    linked = mini_client.post(url + "/link", json=payload)
    assert linked.status_code == 200
    assert "set-cookie" not in linked.headers
    assert linked.json()["user"]["login"] == "student"
    assert linked.json()["expires_in"] == 900
    assert mini_client.post(url + "/link", json=payload).status_code == 200
    assert mini_client.post(url + "/link", json={**payload, "login": "student2"}).status_code == 409
    assert mini_client.post(url + "/link", json={**payload, "init_data": signed(102)}).status_code == 409
    exchange = mini_client.post(url, json={"init_data": init_data})
    assert exchange.status_code == 200
    student = headers(exchange.json())
    teacher = headers(login(mini_client, "teacher")[0])
    lesson = current_lesson(mini_client, teacher)
    session = open_lesson(mini_client, teacher, lesson["id"])
    qr = session["check_in_url"].partition("#code=")[2]
    route = f"{PREFIX}/attendance/qr"
    preview = mini_client.post(route + "/preview", headers=student, json={"token": qr})
    assert preview.json()["student_name"] == linked.json()["user"]["display_name"]
    assert mini_client.post(route, headers=student, json={"token": qr, **GEO, "latitude": 56.30}).status_code == 422
    mark = mini_client.post(route, headers=student, json={"token": qr, **GEO})
    assert mark.status_code == 200
    assert mini_client.get(f"{PREFIX}/student/attendance", headers=student).json()[0]["method"] == "QR"
    assert mini_client.get(f"{PREFIX}/sessions/{session['id']}/attendance", headers=student).status_code == 403
    roster = mini_client.get(f"{PREFIX}/sessions/{session['id']}/attendance", headers=teacher).json()
    assert len(roster) == 1
    assert roster[0]["student_id"] == linked.json()["user"]["id"]

    assert mini_client.post(url + "/logout").status_code == 401
    ended = mini_client.post(url + "/logout", headers=student)
    assert ended.status_code == 204
    assert "set-cookie" not in ended.headers
    assert mini_client.get(f"{PREFIX}/student/attendance", headers=student).status_code == 401
    assert mini_client.get(f"{PREFIX}/student/attendance", headers=headers(linked.json())).status_code == 200
    assert mini_client.post(f"{PREFIX}/auth/refresh", json={}).json()["user"]["login"] == "teacher"

    teacher_payload = {**payload, "login": "teacher"}
    assert mini_client.post(url + "/link", json=teacher_payload).status_code == 409
    assert mini_client.post(url + "/link", json={**teacher_payload, "init_data": signed(102)}).status_code == 200
    switch = {**teacher_payload, "replace_existing": True}
    assert mini_client.post(url + "/link", json=switch).status_code == 409
    assert mini_client.post(url, json={"init_data": init_data}).json()["user"]["login"] == "student"
    assert mini_client.post(url + "/link", json={**switch, "login": "student2"}).status_code == 200
    assert mini_client.post(url, json={"init_data": init_data}).json()["user"]["login"] == "student2"
    teacher_session = mini_client.post(url, json={"init_data": signed(102)}).json()
    assert teacher_session["user"]["role"] == "ROLE_TEACHER"
    teacher_token = headers(teacher_session)
    assert mini_client.get(f"{PREFIX}/schedule/options", headers=teacher_token).status_code == 200
    assert mini_client.get(f"{PREFIX}/student/attendance", headers=teacher_token).status_code == 403
    assert mini_client.post(url + "/logout", headers=teacher_token).status_code == 204
