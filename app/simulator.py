from __future__ import annotations

import asyncio
import os

from app.commerce import advance_orders_once
from app.config import order_sim_interval_ms

_task: asyncio.Task | None = None


async def _loop() -> None:
    interval = max(order_sim_interval_ms(), 500) / 1000
    while True:
        await asyncio.sleep(interval)
        try:
            advance_orders_once()
        except Exception as error:  # pragma: no cover
            print("order simulator", error)


def start_order_simulator() -> None:
    global _task
    if os.getenv("TWIGGY_DISABLE_SIMULATOR") == "1" or os.getenv("VERCEL"):
        return
    if _task and not _task.done():
        return
    _task = asyncio.create_task(_loop())


def stop_order_simulator() -> None:
    global _task
    if _task:
        _task.cancel()
        _task = None
