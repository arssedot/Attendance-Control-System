import hmac
import re
from typing import Annotated

from fastapi import APIRouter, Header, Request, Response

from .config import Settings
from .errors import fail

router = APIRouter(tags=["telegram"])


def require_telegram(settings: Settings) -> Settings:
    if not settings.telegram_enabled:
        fail(404, "TELEGRAM_DISABLED", "Мини-приложение Telegram на этом стенде недоступно.")
    return settings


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
