from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")


def _clean(value: str | None) -> str:
    return (value or "").strip().strip('"').strip("'")


def sqlite_path() -> Path:
    configured = _clean(os.getenv("SQLITE_PATH"))
    if configured:
        return Path(configured)
    if os.getenv("VERCEL"):
        return Path("/tmp/twiggy.db")
    return ROOT / "data" / "twiggy.db"


def gemini_api_key() -> str:
    return (
        _clean(os.getenv("GEMINI_API_KEY"))
        or _clean(os.getenv("GOOGLE_GENERATIVE_AI_API_KEY"))
        or _clean(os.getenv("GOOGLE_API_KEY"))
    )


def gemini_model() -> str:
    return _clean(os.getenv("GEMINI_MODEL")) or "gemini-3.5-flash-lite"


def confirmation_ttl_ms() -> int:
    return int(os.getenv("CONFIRMATION_TTL_MS") or 600_000)


def order_sim_interval_ms() -> int:
    return int(os.getenv("ORDER_SIM_INTERVAL_MS") or 8000)


def data_dir() -> Path:
    return ROOT / "data"


HIGH_VALUE_THRESHOLD = 2000
DELIVERY_FEE = 29
TAX_RATE = 0.05
TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 30
