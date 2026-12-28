from __future__ import annotations

import json
from typing import Any

from pymongo import ASCENDING, MongoClient
from pymongo.database import Database

from app.config import data_dir, mongodb_db, mongodb_uri

_client: MongoClient | None = None
_catalog: dict[str, Any] | None = None
_ready = False


def get_client() -> MongoClient:
    global _client
    if _client is None:
        _client = MongoClient(mongodb_uri(), serverSelectionTimeoutMS=5000)
    return _client


def get_db() -> Database:
    return get_client()[mongodb_db()]


def reset_client() -> None:
    global _client, _catalog, _ready
    if _client is not None:
        _client.close()
    _client = None
    _catalog = None
    _ready = False


def ensure_indexes() -> None:
    db = get_db()
    db.users.create_index("email", unique=True)
    db.tokens.create_index("user_id")
    db.tokens.create_index("expires_at")
    db.dishes.create_index("restaurant_id")
    db.restaurants.create_index("city")
    db.orders.create_index([("user_id", ASCENDING), ("created_at", ASCENDING)])
    db.confirmations.create_index("user_id")
    db.group_members.create_index([("code", ASCENDING), ("user_id", ASCENDING)], unique=True)


def _load_json(name: str) -> list[dict[str, Any]]:
    path = data_dir() / name
    return json.loads(path.read_text(encoding="utf-8"))


def seed_if_needed() -> None:
    db = get_db()
    if db.restaurants.estimated_document_count() > 0 and db.dishes.estimated_document_count() > 0:
        return
    restaurants = _load_json("restaurants.json")
    dishes = _load_json("dishes.json")
    db.restaurants.delete_many({})
    db.dishes.delete_many({})
    if restaurants:
        db.restaurants.insert_many([{**row, "_id": row["id"]} for row in restaurants])
    if dishes:
        db.dishes.insert_many([{**row, "_id": row["id"]} for row in dishes])
    clear_catalog_cache()


def clear_catalog_cache() -> None:
    global _catalog
    _catalog = None


def get_catalog() -> dict[str, Any]:
    global _catalog
    if _catalog is not None:
        return _catalog
    db = get_db()
    restaurants = list(db.restaurants.find({}, {"_id": 0}))
    dishes = list(db.dishes.find({}, {"_id": 0}))
    restaurant_by_id = {row["id"]: row for row in restaurants}
    dish_by_id = {row["id"]: row for row in dishes}
    dishes_by_restaurant: dict[str, list[dict[str, Any]]] = {}
    for dish in dishes:
        dishes_by_restaurant.setdefault(dish["restaurant_id"], []).append(dish)
    _catalog = {
        "restaurants": restaurants,
        "restaurant_by_id": restaurant_by_id,
        "dishes": dishes,
        "dish_by_id": dish_by_id,
        "dishes_by_restaurant": dishes_by_restaurant,
    }
    return _catalog


def init_db() -> None:
    global _ready
    if _ready:
        return
    get_client().admin.command("ping")
    ensure_indexes()
    seed_if_needed()
    _ready = True
