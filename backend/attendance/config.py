import os
import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

MOSCOW = ZoneInfo("Europe/Moscow")


@dataclass(frozen=True)
class Settings:
    database_url: str
    auth_key: str
    qr_key: str
    secure_cookies: bool = True
    static_dir: Path | None = None
    public_base_url: str | None = None
    telegram_bot_token: str | None = None
    telegram_webhook_secret: str | None = None

    @property
    def telegram_enabled(self) -> bool:
        return bool(self.telegram_bot_token and self.telegram_webhook_secret and self.public_base_url)

    @classmethod
    def from_env(cls) -> "Settings":
        auth_key = os.environ["AUTH_KEY"]
        qr_key = os.environ["QR_KEY"]
        if min(len(auth_key), len(qr_key)) < 32 or auth_key == qr_key:
            raise ValueError("AUTH_KEY and QR_KEY must be different and at least 32 characters")
        static_dir = os.getenv("STATIC_DIR")
        origin = os.getenv("PUBLIC_BASE_URL", "").rstrip("/")
        if origin:
            parts = urlsplit(origin)
            if (
                parts.scheme != "https" or not parts.hostname or parts.username is not None
                or parts.password is not None or parts.path or parts.query or parts.fragment
            ):
                raise ValueError("PUBLIC_BASE_URL must be an HTTPS origin")
        bot_token = os.getenv("TELEGRAM_BOT_TOKEN") or None
        webhook_secret = os.getenv("TELEGRAM_WEBHOOK_SECRET") or None
        if (bot_token or webhook_secret) and (
            not origin
            or not re.fullmatch(r"[0-9]+:[A-Za-z0-9_-]+", bot_token or "")
            or not re.fullmatch(r"[A-Za-z0-9_-]{32,256}", webhook_secret or "")
        ):
            raise ValueError("Configure TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and PUBLIC_BASE_URL")
        return cls(
            database_url=os.environ["DATABASE_URL"],
            auth_key=auth_key,
            qr_key=qr_key,
            secure_cookies=os.getenv("SECURE_COOKIES", "true").lower() != "false",
            static_dir=Path(static_dir) if static_dir else None,
            public_base_url=origin or None,
            telegram_bot_token=bot_token,
            telegram_webhook_secret=webhook_secret,
        )
