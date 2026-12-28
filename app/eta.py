from __future__ import annotations

import math

EARTH_KM = 6371
CITY_SPEED_KMH = 22
MIN_TRAVEL_MINUTES = 8


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    to_rad = math.radians
    d_lat = to_rad(lat2 - lat1)
    d_lng = to_rad(lng2 - lng1)
    a = math.sin(d_lat / 2) ** 2 + math.cos(to_rad(lat1)) * math.cos(to_rad(lat2)) * math.sin(d_lng / 2) ** 2
    return 2 * EARTH_KM * math.asin(min(1.0, math.sqrt(a)))


def travel_minutes(from_lat: float, from_lng: float, to_lat: float, to_lng: float) -> int:
    km = haversine_km(from_lat, from_lng, to_lat, to_lng)
    minutes = math.ceil((km / CITY_SPEED_KMH) * 60)
    return max(MIN_TRAVEL_MINUTES, minutes)


def delivery_eta_minutes(
    prep_minutes: int,
    restaurant_lat: float,
    restaurant_lng: float,
    user_lat: float,
    user_lng: float,
) -> int:
    return int(prep_minutes) + travel_minutes(restaurant_lat, restaurant_lng, user_lat, user_lng)
