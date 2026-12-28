from __future__ import annotations

import time
from datetime import datetime
from typing import Any

import httpx

from app.cities import coords_for_city, normalize_city

_cache: dict[str, tuple[float, dict[str, Any]]] = {}


def seasonal_fallback(city: str) -> dict[str, Any]:
    month = datetime.now().month
    if 6 <= month <= 9:
        summary = f"{city} monsoon comfort"
    elif month in {4, 5}:
        summary = f"{city} warm afternoon"
    else:
        summary = f"{city} pleasant evening"
    return {
        "city": city,
        "summary": summary,
        "temperature_c": None,
        "precipitation_mm": None,
        "source": "seasonal-fallback",
    }


def summarize(city: str, temperature: float | None, precipitation: float | None, code: int | None) -> str:
    if (precipitation or 0) > 0.2 or (code is not None and 51 <= code <= 67) or (code is not None and code >= 80):
        return f"{city} rain, {temperature if temperature is not None else '?'}°C"
    if (temperature or 0) >= 32:
        return f"{city} hot, {temperature}°C"
    if temperature is not None and temperature <= 18:
        return f"{city} cool, {temperature}°C"
    return f"{city} {temperature if temperature is not None else 'mild'}°C"


async def weather_for_city(city_input: str) -> dict[str, Any]:
    city = normalize_city(city_input)
    cached = _cache.get(city)
    if cached and cached[0] > time.time():
        return cached[1]
    coords = coords_for_city(city)
    try:
        async with httpx.AsyncClient(timeout=1.5) as client:
            res = await client.get(
                "https://api.open-meteo.com/v1/forecast",
                params={
                    "latitude": coords["lat"],
                    "longitude": coords["lng"],
                    "current": "temperature_2m,precipitation,weather_code",
                },
            )
            res.raise_for_status()
            current = res.json().get("current") or {}
            temperature = current.get("temperature_2m")
            precipitation = current.get("precipitation")
            code = current.get("weather_code")
            value = {
                "city": city,
                "summary": summarize(city, temperature, precipitation, code),
                "temperature_c": temperature,
                "precipitation_mm": precipitation,
                "source": "open-meteo",
            }
            _cache[city] = (time.time() + 15 * 60, value)
            return value
    except Exception:
        value = seasonal_fallback(city)
        _cache[city] = (time.time() + 5 * 60, value)
        return value


def weather_chips(summary: str) -> list[str]:
    lower = summary.lower()
    if "rain" in lower:
        return ["hot pakora and chai", "soup for this rain"]
    if "hot" in lower:
        return ["cold lassi or chaas", "light lunch, not too spicy"]
    if "cool" in lower:
        return ["warm khichdi", "masala chai and snack"]
    return []
