from __future__ import annotations

import json
from typing import Any

from app.blob_sync import blob_enabled, download_sqlite, upload_sqlite
from app.config import data_dir, sqlite_path
from app.sqlite_db import SqliteDatabase

_db: SqliteDatabase | None = None
_catalog: dict[str, Any] | None = None
_ready = False


def get_db() -> SqliteDatabase:
    global _db
    if _db is None:
        _db = SqliteDatabase(sqlite_path())
    return _db


def close_db() -> None:
    global _db, _catalog, _ready
    if _db is not None:
        _db.close()
    _db = None
    _catalog = None
    _ready = False


def reset_client() -> None:
    close_db()
    path = sqlite_path()
    if path.exists():
        path.unlink()


def ensure_indexes() -> None:
    return None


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
    if blob_enabled():
        close_db()
        download_sqlite(sqlite_path())
    elif _ready:
        return
    get_db()
    ensure_indexes()
    seed_if_needed()
    _ready = True


def persist_db() -> None:
    if not blob_enabled():
        return
    upload_sqlite(sqlite_path())
