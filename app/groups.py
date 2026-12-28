from __future__ import annotations

import secrets
from typing import Any

from fastapi import HTTPException

from app.auth import now_ms
from app.commerce import add_to_cart, clear_cart, get_dish, get_restaurant, validate_dish_for_user, view_cart
from app.db import get_db


def _code() -> str:
    return secrets.token_hex(3).upper()


def get_group(group_code: str) -> dict[str, Any]:
    code = group_code.upper()
    group = get_db().groups.find_one({"_id": code})
    if not group:
        raise HTTPException(status_code=404, detail="Group not found")
    members = list(get_db().group_members.find({"code": code}, {"_id": 0}))
    items = list(get_db().group_items.find({"code": code}, {"_id": 0}))
    restaurant = get_restaurant(group["restaurant_id"]) if group.get("restaurant_id") else None
    subtotal = sum(int(item["price"]) * int(item["quantity"]) for item in items)
    return {
        "code": code,
        "host_user_id": group["host_user_id"],
        "restaurant": restaurant,
        "members": members,
        "items": items,
        "subtotal": subtotal,
        "share_path": f"/group/{code}",
    }


def create_group(user: dict[str, Any]) -> dict[str, Any]:
    code = _code()
    get_db().groups.insert_one({"_id": code, "host_user_id": user["id"], "restaurant_id": None, "created_at": now_ms()})
    get_db().group_members.insert_one({"code": code, "user_id": user["id"], "display_name": user["name"]})
    return get_group(code)


def join_group(user: dict[str, Any], group_code: str, display_name: str | None = None) -> dict[str, Any]:
    code = group_code.upper()
    if not get_db().groups.find_one({"_id": code}):
        raise HTTPException(status_code=404, detail="Group not found")
    get_db().group_members.update_one(
        {"code": code, "user_id": user["id"]},
        {"$set": {"display_name": display_name or user["name"]}},
        upsert=True,
    )
    return get_group(code)


def add_group_item(user: dict[str, Any], group_code: str, dish_id: str, quantity: int = 1) -> dict[str, Any]:
    code = group_code.upper()
    group = get_db().groups.find_one({"_id": code})
    if not group:
        raise HTTPException(status_code=404, detail="Group not found")
    if not get_db().group_members.find_one({"code": code, "user_id": user["id"]}):
        raise HTTPException(status_code=403, detail="Join the group first")
    dish = get_dish(dish_id)
    if not dish:
        raise HTTPException(status_code=404, detail="Dish not found")
    restaurant = get_restaurant(dish["restaurant_id"])
    if not restaurant or not restaurant.get("is_open"):
        raise HTTPException(status_code=400, detail="Restaurant is closed")
    blocked = validate_dish_for_user(user, dish, restaurant)
    if blocked:
        raise HTTPException(status_code=400, detail=blocked["error"]["message"])
    if restaurant.get("city", "").lower() != str(user.get("city") or "").lower():
        raise HTTPException(status_code=400, detail=f"{restaurant['name']} is in {restaurant['city']}, not {user['city']}")
    if group.get("restaurant_id") and group["restaurant_id"] != dish["restaurant_id"]:
        raise HTTPException(status_code=400, detail="Group cart is locked to another restaurant")
    if quantity <= 0:
        get_db().group_items.delete_one({"code": code, "user_id": user["id"], "dish_id": dish_id})
    else:
        get_db().group_items.update_one(
            {"code": code, "user_id": user["id"], "dish_id": dish_id},
            {
                "$set": {
                    "quantity": int(quantity),
                    "display_name": user["name"],
                    "name": dish["name"],
                    "price": dish["price"],
                    "restaurant_id": dish["restaurant_id"],
                }
            },
            upsert=True,
        )
    get_db().groups.update_one({"_id": code}, {"$set": {"restaurant_id": dish["restaurant_id"]}})
    return get_group(code)


def checkout_group_to_host_cart(host: dict[str, Any], group_code: str) -> dict[str, Any]:
    group = get_group(group_code)
    if group["host_user_id"] != host["id"]:
        raise HTTPException(status_code=403, detail="Only the host can checkout the group cart")
    totals: dict[str, int] = {}
    for item in group["items"]:
        totals[item["dish_id"]] = totals.get(item["dish_id"], 0) + int(item["quantity"])
    if not totals:
        raise HTTPException(status_code=400, detail="Group cart is empty")
    clear_cart(host)
    for dish_id, quantity in totals.items():
        result = add_to_cart(host, dish_id, quantity)
        if not result.get("ok"):
            return result
    return {"ok": True, "data": {"group": group, "cart": view_cart(host)["data"]}}
