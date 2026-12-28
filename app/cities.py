from __future__ import annotations

CITY_COORDS: dict[str, dict[str, float | str]] = {
    "Bengaluru": {"lat": 12.9716, "lng": 77.5946, "label": "Bengaluru"},
    "Bangalore": {"lat": 12.9716, "lng": 77.5946, "label": "Bengaluru"},
    "Mumbai": {"lat": 19.076, "lng": 72.8777, "label": "Mumbai"},
    "Delhi": {"lat": 28.6139, "lng": 77.209, "label": "Delhi"},
    "New Delhi": {"lat": 28.6139, "lng": 77.209, "label": "Delhi"},
    "Hyderabad": {"lat": 17.385, "lng": 78.4867, "label": "Hyderabad"},
    "Chennai": {"lat": 13.0827, "lng": 80.2707, "label": "Chennai"},
    "Pune": {"lat": 18.5204, "lng": 73.8567, "label": "Pune"},
}

def normalize_city(city: str | None) -> str:
    if not city:
        return "Bengaluru"
    trimmed = city.strip()
    for key, value in CITY_COORDS.items():
        if key.lower() == trimmed.lower():
            return str(value["label"])
    return trimmed


def coords_for_city(city: str | None) -> dict[str, float]:
    normalized = normalize_city(city)
    hit = CITY_COORDS.get(normalized)
    if hit:
        return {"lat": float(hit["lat"]), "lng": float(hit["lng"])}
    for value in CITY_COORDS.values():
        if value["label"] == normalized:
            return {"lat": float(value["lat"]), "lng": float(value["lng"])}
    return {"lat": 12.9716, "lng": 77.5946}
