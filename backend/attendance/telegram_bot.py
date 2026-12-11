import argparse
import json
from urllib.error import URLError
from urllib.request import Request, urlopen

from .config import Settings


def call_bot(token: str, method: str, payload: dict) -> dict:
    request = Request(
        f"https://api.telegram.org/bot{token}/{method}",
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
    )
    try:
        with urlopen(request, timeout=10) as response:
            result = json.load(response)
    except (URLError, ValueError, TimeoutError):
        raise SystemExit(f"Telegram Bot API: сбой {method}. Проверьте конфигурацию и доступ к сети.") from None
    if not result.get("ok"):
        raise SystemExit(f"Telegram Bot API: запрос {method} отклонён.")
    return result


def main():
    parser = argparse.ArgumentParser(description="Настройка Telegram-бота Attendance")
    parser.add_argument("command", choices=("setup", "status"))
    args = parser.parse_args()
    settings = Settings.from_env()
    if not settings.telegram_enabled:
        parser.exit(2, "Задайте TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET и PUBLIC_BASE_URL.\n")
    token = settings.telegram_bot_token
    url = f"{settings.public_base_url}/api/v1/telegram/webhook"
    if args.command == "setup":
        call_bot(token, "setWebhook", {
            "url": url, "secret_token": settings.telegram_webhook_secret, "allowed_updates": ["message"],
        })
        call_bot(token, "setMyCommands", {"commands": [
            {"command": "start", "description": "Открыть Attendance"},
            {"command": "help", "description": "Помощь"},
        ]})
        print("Вебхук и команды Telegram настроены.")
    else:
        webhook = call_bot(token, "getWebhookInfo", {})["result"]
        print(f"Вебхук Attendance: {'настроен' if webhook.get('url') == url else 'не настроен'}. "
              f"Обновлений в очереди: {webhook.get('pending_update_count', 0)}.")


if __name__ == "__main__":
    main()
