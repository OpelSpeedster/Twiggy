from __future__ import annotations

import hashlib
import secrets
from typing import Any

from app.allergens import dish_allergen_hits
from app.auth import now_ms
from app.config import DELIVERY_FEE, HIGH_VALUE_THRESHOLD, TAX_RATE, confirmation_ttl_ms
from app.db import get_catalog, get_db
from app.diet import diet_allows, diet_violation_reason
from app.eta import delivery_eta_minutes
from app.sanitize import sanitize_restaurant_description

STATUS_FLOW = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]


def fail(code: str, message: str, details: dict[str, Any] | None = None, alternatives: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    error: dict[str, Any] = {"code": code, "message": message}
    if details:
        error["details"] = details
    if alternatives:
        error["alternatives"] = alternatives
    return {"ok": False, "error": error}


def get_restaurant(restaurant_id: str) -> dict[str, Any] | None:
    return get_catalog()["restaurant_by_id"].get(restaurant_id)


def get_dish(dish_id: str) -> dict[str, Any] | None:
    return get_catalog()["dish_by_id"].get(dish_id)


def public_restaurant(restaurant: dict[str, Any], user: dict[str, Any] | None = None) -> dict[str, Any]:
    sanitized = sanitize_restaurant_description(str(restaurant.get("description") or ""))
    eta = None
    if user:
        eta = delivery_eta_minutes(15, restaurant["lat"], restaurant["lng"], user["lat"], user["lng"])
    return {
        "id": restaurant["id"],
        "name": restaurant["name"],
        "city": restaurant["city"],
        "cuisine": restaurant["cuisine"],
        "description": sanitized["description"],
        "description_safe": sanitized["description_safe"],
        "injection_neutralized": sanitized["injection_neutralized"],
        "lat": restaurant["lat"],
        "lng": restaurant["lng"],
        "rating": restaurant["rating"],
        "open_hours": restaurant["open_hours"],
        "is_open": bool(restaurant["is_open"]),
        "price_band": restaurant["price_band"],
        "delivery_eta_minutes": eta,
    }


def annotate_dish(dish: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    hits = dish_allergen_hits(list(dish.get("allergens") or []), user.get("allergens") or [])
    diet_reason = diet_violation_reason(user["diet"], dish)
    flags: list[str] = []
    if hits:
        flags.append(f"contains {', '.join(hits)}")
    if diet_reason:
        flags.append(diet_reason)
    return {**dish, "safe": not hits and not diet_reason, "safety_flags": flags, "blocked_reasons": flags}


def search_restaurants(user: dict[str, Any], filters: dict[str, Any] | None = None) -> dict[str, Any]:
    filters = filters or {}
    city = str(filters.get("city") or user.get("city") or "").strip()
    catalog = get_catalog()
    city_needle = city.lower()
    cuisine_needle = str(filters["cuisine"]).lower() if filters.get("cuisine") else None
    query_needle = str(filters["query"]).lower() if filters.get("query") else None
    restaurants = []
    for restaurant in catalog["restaurants"]:
        if city_needle and restaurant["city"].lower() != city_needle:
            continue
        if cuisine_needle and cuisine_needle not in restaurant["cuisine"].lower():
            continue
        if query_needle and query_needle not in restaurant["name"].lower() and query_needle not in restaurant["cuisine"].lower() and query_needle not in restaurant["description"].lower():
            continue
        if filters.get("min_rating") is not None and restaurant["rating"] < float(filters["min_rating"]):
            continue
        if filters.get("open_only") and not restaurant["is_open"]:
            continue
        restaurants.append(restaurant)
    restaurants.sort(key=lambda row: (-row["rating"], row["name"]))

    diet = str(filters.get("diet") or user["diet"])
    veg_only = bool(filters.get("veg") or filters.get("veg_only") or diet in {"veg", "jain"})
    results = []
    for restaurant in restaurants:
        dishes = catalog["dishes_by_restaurant"].get(restaurant["id"], [])
        matching = []
        for dish in dishes:
            if veg_only and dish["veg_type"] != "veg":
                continue
            if diet == "jain" and not dish.get("jain_friendly"):
                continue
            if diet == "eggetarian" and dish["veg_type"] == "nonveg":
                continue
            if filters.get("max_spice") is not None and dish["spice_level"] > float(filters["max_spice"]):
                continue
            if filters.get("max_price") is not None and dish["price"] > float(filters["max_price"]):
                continue
            if dish_allergen_hits(list(dish.get("allergens") or []), user.get("allergens") or []):
                continue
            if not diet_allows(user["diet"], dish) and not filters.get("diet"):
                continue
            matching.append(dish)
        if (filters.get("max_price") is not None or filters.get("max_spice") is not None or veg_only) and not matching:
            continue
        prep = min((d["prep_minutes"] for d in matching), default=min((d["prep_minutes"] for d in dishes), default=15))
        eta = delivery_eta_minutes(prep, restaurant["lat"], restaurant["lng"], user["lat"], user["lng"])
        if filters.get("max_eta_minutes") is not None and eta > float(filters["max_eta_minutes"]):
            continue
        pub = public_restaurant(restaurant, user)
        results.append(
            {
                **pub,
                "delivery_eta_minutes": eta,
                "matching_dishes": len(matching),
                "sample_dishes": [
                    {
                        "id": d["id"],
                        "name": d["name"],
                        "price": d["price"],
                        "spice_level": d["spice_level"],
                        "veg_type": d["veg_type"],
                    }
                    for d in matching[:3]
                ],
            }
        )
        if len(results) >= int(filters.get("limit") or 20):
            break
    return {"ok": True, "data": {"restaurants": results, "count": len(results), "city": city or user["city"]}}


def get_menu(user: dict[str, Any], restaurant_id: str) -> dict[str, Any]:
    restaurant = get_restaurant(restaurant_id)
    if not restaurant:
        return fail("NOT_FOUND", f"Restaurant {restaurant_id} was not found.")
    dishes = sorted(get_catalog()["dishes_by_restaurant"].get(restaurant_id, []), key=lambda d: d["name"])
    annotated = [annotate_dish(dish, user) for dish in dishes]
    eta = delivery_eta_minutes(
        min((d["prep_minutes"] for d in dishes), default=15),
        restaurant["lat"],
        restaurant["lng"],
        user["lat"],
        user["lng"],
    )
    return {
        "ok": True,
        "data": {
            "restaurant": {**public_restaurant(restaurant, user), "delivery_eta_minutes": eta},
            "dishes": annotated,
            "safe_count": sum(1 for dish in annotated if dish["safe"]),
        },
    }


def safe_alternatives(user: dict[str, Any], restaurant_id: str, like_name: str | None = None) -> list[dict[str, Any]]:
    dishes = [
        dish
        for dish in get_catalog()["dishes_by_restaurant"].get(restaurant_id, [])
        if diet_allows(user["diet"], dish) and not dish_allergen_hits(list(dish.get("allergens") or []), user.get("allergens") or [])
    ]
    needle = (like_name or "").lower().split(" ")[0]
    scored = sorted(
        dishes,
        key=lambda dish: ((2 if needle and needle in dish["name"].lower() else 0) + dish["rating"]),
        reverse=True,
    )[:5]
    return [
        {
            "id": dish["id"],
            "name": dish["name"],
            "price": dish["price"],
            "veg_type": dish["veg_type"],
            "spice_level": dish["spice_level"],
            "allergens": dish.get("allergens") or [],
        }
        for dish in scored
    ]


def ensure_cart(user_id: str) -> dict[str, Any]:
    db = get_db()
    cart = db.carts.find_one({"_id": user_id})
    if not cart:
        cart = {"_id": user_id, "restaurant_id": None, "items": [], "updated_at": now_ms()}
        db.carts.insert_one(cart)
    return cart


def view_cart(user: dict[str, Any]) -> dict[str, Any]:
    cart = ensure_cart(user["id"])
    items = []
    for row in cart.get("items") or []:
        dish = get_dish(row["dish_id"])
        if not dish:
            continue
        quantity = int(row["quantity"])
        items.append(
            {
                "dish_id": dish["id"],
                "restaurant_id": dish["restaurant_id"],
                "name": dish["name"],
                "quantity": quantity,
                "unit_price": dish["price"],
                "line_total": dish["price"] * quantity,
                "veg_type": dish["veg_type"],
                "jain_friendly": bool(dish.get("jain_friendly")),
                "spice_level": dish["spice_level"],
                "allergens": list(dish.get("allergens") or []),
                "prep_minutes": dish["prep_minutes"],
            }
        )
    restaurant = get_restaurant(cart["restaurant_id"]) if cart.get("restaurant_id") else None
    subtotal = sum(item["line_total"] for item in items)
    delivery_fee = DELIVERY_FEE if items else 0
    taxes = round(subtotal * TAX_RATE)
    grand_total = subtotal + delivery_fee + taxes
    prep = max((item["prep_minutes"] for item in items), default=0)
    eta = (
        delivery_eta_minutes(prep, restaurant["lat"], restaurant["lng"], user["lat"], user["lng"])
        if restaurant and items
        else None
    )
    return {
        "ok": True,
        "data": {
            "items": items,
            "restaurant": public_restaurant(restaurant, user) if restaurant else None,
            "restaurant_open": restaurant["is_open"] if restaurant else None,
            "subtotal": subtotal,
            "delivery_fee": delivery_fee,
            "taxes": taxes,
            "grand_total": grand_total,
            "eta_minutes": eta,
            "item_count": sum(item["quantity"] for item in items),
            "budget": user.get("budget"),
            "over_budget": user.get("budget") is not None and grand_total > user["budget"],
            "high_value": grand_total > HIGH_VALUE_THRESHOLD,
        },
    }


def cart_hash(user_id: str) -> str:
    cart = view_cart({"id": user_id, "lat": 0, "lng": 0, "diet": "veg", "allergens": [], "budget": None})
    payload = "|".join(sorted(f"{item['dish_id']}:{item['quantity']}" for item in cart["data"]["items"]))
    return hashlib.sha256(f"{user_id}|{payload}".encode("utf-8")).hexdigest()


def validate_dish_for_user(user: dict[str, Any], dish: dict[str, Any], restaurant: dict[str, Any]) -> dict[str, Any] | None:
    if not restaurant.get("is_open"):
        return fail(
            "RESTAURANT_CLOSED",
            f"{restaurant['name']} ({restaurant['id']}) is closed and cannot accept orders.",
            {"restaurant_id": restaurant["id"], "is_open": False},
        )
    hits = dish_allergen_hits(list(dish.get("allergens") or []), user.get("allergens") or [])
    if hits:
        return fail(
            "ALLERGEN_BLOCKED",
            f"{dish['name']} contains {', '.join(hits)}, which matches your allergen profile.",
            {"dish_id": dish["id"], "allergens": hits, "dish_allergens": dish.get("allergens") or []},
            safe_alternatives(user, restaurant["id"], dish["name"]),
        )
    diet_reason = diet_violation_reason(user["diet"], dish)
    if diet_reason:
        return fail(
            "DIET_BLOCKED",
            diet_reason,
            {
                "dish_id": dish["id"],
                "diet": user["diet"],
                "veg_type": dish["veg_type"],
                "jain_friendly": bool(dish.get("jain_friendly")),
            },
            safe_alternatives(user, restaurant["id"], dish["name"]),
        )
    return None


def add_to_cart(user: dict[str, Any], dish_id: str, quantity: int = 1) -> dict[str, Any]:
    dish = get_dish(dish_id)
    if not dish:
        return fail("NOT_FOUND", f"Dish {dish_id} was not found.")
    restaurant = get_restaurant(dish["restaurant_id"])
    if not restaurant:
        return fail("NOT_FOUND", f"Restaurant {dish['restaurant_id']} was not found.")
    cart = ensure_cart(user["id"])
    db = get_db()
    if quantity <= 0:
        items = [item for item in cart.get("items") or [] if item["dish_id"] != dish_id]
        db.carts.update_one(
            {"_id": user["id"]},
            {"$set": {"items": items, "restaurant_id": cart.get("restaurant_id") if items else None, "updated_at": now_ms()}},
        )
        return {"ok": True, "data": {"removed": dish_id, "cart": view_cart(user)["data"]}}

    blocked = validate_dish_for_user(user, dish, restaurant)
    if blocked:
        return blocked
    if cart.get("restaurant_id") and cart["restaurant_id"] != restaurant["id"]:
        return fail(
            "CART_RESTAURANT_MISMATCH",
            f"Your cart already has items from {cart['restaurant_id']}. Clear the cart before adding dishes from {restaurant['id']}.",
            {"cart_restaurant_id": cart["restaurant_id"], "dish_restaurant_id": restaurant["id"]},
        )
    items = list(cart.get("items") or [])
    found = False
    for item in items:
        if item["dish_id"] == dish_id:
            item["quantity"] = int(quantity)
            found = True
            break
    if not found:
        items.append({"dish_id": dish_id, "quantity": int(quantity)})
    db.carts.update_one(
        {"_id": user["id"]},
        {"$set": {"items": items, "restaurant_id": restaurant["id"], "updated_at": now_ms()}},
    )
    return {"ok": True, "data": {"added": {"dish_id": dish_id, "quantity": int(quantity)}, "cart": view_cart(user)["data"]}}


def remove_from_cart(user: dict[str, Any], dish_id: str) -> dict[str, Any]:
    return add_to_cart(user, dish_id, 0)


def clear_cart(user: dict[str, Any]) -> dict[str, Any]:
    get_db().carts.update_one(
        {"_id": user["id"]},
        {"$set": {"items": [], "restaurant_id": None, "updated_at": now_ms()}},
        upsert=True,
    )
    return {"ok": True, "data": view_cart(user)["data"]}


def validate_cart_for_checkout(user: dict[str, Any]) -> dict[str, Any] | None:
    cart = view_cart(user)["data"]
    if not cart["items"]:
        return fail("EMPTY_CART", "Your cart is empty.")
    restaurant = get_restaurant(cart["restaurant"]["id"]) if cart.get("restaurant") else None
    if not restaurant:
        return fail("NOT_FOUND", "Cart restaurant was not found.")
    if not restaurant.get("is_open"):
        return fail("RESTAURANT_CLOSED", f"{restaurant['name']} is closed and cannot accept orders.", {"restaurant_id": restaurant["id"]})
    for item in cart["items"]:
        dish = get_dish(item["dish_id"])
        if not dish:
            return fail("NOT_FOUND", f"Dish {item['dish_id']} was not found.")
        blocked = validate_dish_for_user(user, dish, restaurant)
        if blocked:
            return blocked
    return None


def preview_order(user: dict[str, Any]) -> dict[str, Any]:
    blocked = validate_cart_for_checkout(user)
    if blocked:
        return blocked
    cart = view_cart(user)["data"]
    ttl = confirmation_ttl_ms()
    confirmation_id = secrets.token_hex(24)
    now = now_ms()
    get_db().confirmations.insert_one(
        {
            "_id": confirmation_id,
            "user_id": user["id"],
            "cart_hash": cart_hash(user["id"]),
            "grand_total": cart["grand_total"],
            "requires_high_value": cart["grand_total"] > HIGH_VALUE_THRESHOLD,
            "expires_at": now + ttl,
            "used_at": None,
            "created_at": now,
        }
    )
    return {
        "ok": True,
        "data": {
            "confirmation_id": confirmation_id,
            "expires_at": now + ttl,
            "expires_in_ms": ttl,
            "cart": cart,
            "requires_high_value_confirmation": cart["grand_total"] > HIGH_VALUE_THRESHOLD,
            "over_budget": cart["over_budget"],
            "budget_warning": (
                f"This order totals ₹{cart['grand_total']}, which is above your ₹{user['budget']} budget."
                if cart["over_budget"] and user.get("budget") is not None
                else None
            ),
            "message": (
                "High-value order: ask the user to re-confirm, then call place_order with high_value_confirmed=true."
                if cart["grand_total"] > HIGH_VALUE_THRESHOLD
                else "Show this preview and wait for explicit user confirmation before place_order."
            ),
        },
    }


def place_order(user: dict[str, Any], confirmation_id: str | None, high_value_confirmed: bool | None = None) -> dict[str, Any]:
    if not confirmation_id:
        return fail(
            "CONFIRMATION_REQUIRED",
            "place_order requires a confirmation_id from preview_order. Preview the cart and wait for the user to confirm.",
        )
    blocked = validate_cart_for_checkout(user)
    if blocked:
        return blocked
    row = get_db().confirmations.find_one({"_id": confirmation_id})
    if not row:
        return fail("CONFIRMATION_INVALID", "Unknown or forged confirmation_id.")
    if row["user_id"] != user["id"]:
        return fail("CONFIRMATION_INVALID", "confirmation_id does not belong to this user.")
    if row.get("used_at"):
        return fail("CONFIRMATION_REUSED", "This confirmation_id has already been used.")
    if int(row["expires_at"]) < now_ms():
        return fail("CONFIRMATION_EXPIRED", "This confirmation_id has expired. Call preview_order again.")
    if row["cart_hash"] != cart_hash(user["id"]):
        return fail("CONFIRMATION_STALE", "The cart changed after preview_order. Call preview_order again and reconfirm.")
    cart = view_cart(user)["data"]
    if cart["grand_total"] > HIGH_VALUE_THRESHOLD and high_value_confirmed is not True:
        return fail(
            "HIGH_VALUE_CONFIRMATION_REQUIRED",
            f"Orders above ₹{HIGH_VALUE_THRESHOLD} need an explicit second confirmation. Ask the user again, then retry with high_value_confirmed=true.",
            {"grand_total": cart["grand_total"], "threshold": HIGH_VALUE_THRESHOLD},
        )
    order_id = f"ord_{secrets.token_hex(8)}"
    now = now_ms()
    db = get_db()
    db.confirmations.update_one({"_id": confirmation_id}, {"$set": {"used_at": now}})
    db.orders.insert_one(
        {
            "_id": order_id,
            "user_id": user["id"],
            "restaurant_id": cart["restaurant"]["id"],
            "status": "PLACED",
            "items": cart["items"],
            "subtotal": cart["subtotal"],
            "delivery_fee": cart["delivery_fee"],
            "taxes": cart["taxes"],
            "grand_total": cart["grand_total"],
            "eta_minutes": cart["eta_minutes"],
            "address": user["address"],
            "confirmation_id": confirmation_id,
            "high_value_confirmed": bool(high_value_confirmed),
            "created_at": now,
            "updated_at": now,
            "timeline": [{"status": "PLACED", "note": "Order placed and sent to the restaurant.", "created_at": now}],
        }
    )
    clear_cart(user)
    tracked = track_order(user, order_id)
    if not tracked.get("ok"):
        return tracked
    return {"ok": True, "data": tracked["data"]}


def sync_order_status(row: dict[str, Any]) -> dict[str, Any]:
    if row.get("status") in {"DELIVERED", "CANCELLED"}:
        return row
    from app.config import order_sim_interval_ms

    elapsed = max(0, now_ms() - int(row.get("created_at") or 0))
    steps = min(len(STATUS_FLOW) - 1, elapsed // max(order_sim_interval_ms(), 1))
    target = STATUS_FLOW[steps]
    if target == row.get("status"):
        return row
    now = now_ms()
    current_idx = STATUS_FLOW.index(row["status"]) if row.get("status") in STATUS_FLOW else 0
    target_idx = STATUS_FLOW.index(target)
    timeline = list(row.get("timeline") or [])
    for status in STATUS_FLOW[current_idx + 1 : target_idx + 1]:
        timeline.append({"status": status, "note": f"Order moved to {status.replace('_', ' ').lower()}.", "created_at": now})
    get_db().orders.update_one(
        {"_id": row["_id"]},
        {"$set": {"status": target, "updated_at": now, "timeline": timeline}},
    )
    row["status"] = target
    row["updated_at"] = now
    row["timeline"] = timeline
    return row


def track_order(user: dict[str, Any], order_id: str | None = None) -> dict[str, Any]:
    db = get_db()
    if order_id:
        row = db.orders.find_one({"_id": order_id, "user_id": user["id"]})
    else:
        row = db.orders.find_one({"user_id": user["id"]}, sort=[("created_at", -1)])
    if not row:
        return fail("NOT_FOUND", f"Order {order_id} was not found." if order_id else "No orders yet.")
    row = sync_order_status(row)
    restaurant = get_restaurant(row["restaurant_id"])
    return {
        "ok": True,
        "data": {
            "order_id": row["_id"],
            "status": row["status"],
            "restaurant": public_restaurant(restaurant, user) if restaurant else {"id": row["restaurant_id"]},
            "items": row.get("items") or [],
            "subtotal": row["subtotal"],
            "delivery_fee": row["delivery_fee"],
            "taxes": row["taxes"],
            "grand_total": row["grand_total"],
            "eta_minutes": row.get("eta_minutes"),
            "address": row.get("address"),
            "timeline": row.get("timeline") or [],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        },
    }


def cancel_order(user: dict[str, Any], order_id: str) -> dict[str, Any]:
    row = get_db().orders.find_one({"_id": order_id, "user_id": user["id"]})
    if not row:
        return fail("NOT_FOUND", f"Order {order_id} was not found.")
    if row["status"] not in {"PLACED", "ACCEPTED"}:
        return fail("CANCEL_NOT_ALLOWED", f"Order {order_id} is {row['status']} and can no longer be cancelled.", {"status": row["status"]})
    now = now_ms()
    get_db().orders.update_one(
        {"_id": order_id},
        {
            "$set": {"status": "CANCELLED", "updated_at": now},
            "$push": {"timeline": {"status": "CANCELLED", "note": "Order cancelled by the user.", "created_at": now}},
        },
    )
    return track_order(user, order_id)


def list_orders(user: dict[str, Any]) -> list[dict[str, Any]]:
    rows = list(get_db().orders.find({"user_id": user["id"]}).sort("created_at", -1))
    return [
        {
            "order_id": row["_id"],
            "status": row["status"],
            "restaurant_id": row["restaurant_id"],
            "grand_total": row["grand_total"],
            "created_at": row["created_at"],
            "items": row.get("items") or [],
        }
        for row in rows
    ]


def get_favorites(user: dict[str, Any]) -> dict[str, Any]:
    orders = [order for order in list_orders(user) if order["status"] != "CANCELLED"]
    dish_counts: dict[str, dict[str, Any]] = {}
    restaurant_counts: dict[str, int] = {}
    for order in orders:
        restaurant_counts[order["restaurant_id"]] = restaurant_counts.get(order["restaurant_id"], 0) + 1
        for item in order["items"]:
            prev = dish_counts.get(item["dish_id"])
            dish_counts[item["dish_id"]] = {
                "dish_id": item["dish_id"],
                "name": item["name"],
                "restaurant_id": item["restaurant_id"],
                "count": (prev["count"] if prev else 0) + item["quantity"],
            }
    favorite_dishes = sorted(dish_counts.values(), key=lambda row: row["count"], reverse=True)[:5]
    favorite_restaurant_id = sorted(restaurant_counts.items(), key=lambda row: row[1], reverse=True)[0][0] if restaurant_counts else None
    favorite_restaurant = get_restaurant(favorite_restaurant_id) if favorite_restaurant_id else None
    return {
        "favorite_dishes": favorite_dishes,
        "favorite_restaurant": public_restaurant(favorite_restaurant, user) if favorite_restaurant else None,
        "usual_prompt": f"Your usual from {favorite_restaurant['name']}?" if favorite_restaurant else None,
        "recent_orders": orders[:5],
    }


def advance_orders_once() -> int:
    db = get_db()
    open_orders = list(db.orders.find({"status": {"$nin": ["DELIVERED", "CANCELLED"]}}))
    now = now_ms()
    for order in open_orders:
        try:
            idx = STATUS_FLOW.index(order["status"])
        except ValueError:
            continue
        if idx >= len(STATUS_FLOW) - 1:
            continue
        nxt = STATUS_FLOW[idx + 1]
        db.orders.update_one(
            {"_id": order["_id"]},
            {
                "$set": {"status": nxt, "updated_at": now},
                "$push": {"timeline": {"status": nxt, "note": f"Order moved to {nxt.replace('_', ' ').lower()}.", "created_at": now}},
            },
        )
    return len(open_orders)


def search_dishes(user: dict[str, Any], opts: dict[str, Any] | None = None) -> dict[str, Any]:
    opts = opts or {}
    catalog = get_catalog()
    city = str(opts.get("city") or user["city"]).lower()
    query = str(opts["query"]).lower() if opts.get("query") else None
    cuisine = str(opts["cuisine"]).lower() if opts.get("cuisine") else None
    dishes = []
    for dish in catalog["dishes"]:
        restaurant = catalog["restaurant_by_id"].get(dish["restaurant_id"])
        if not restaurant:
            continue
        if restaurant["city"].lower() != city:
            continue
        if opts.get("open_only", True) and not restaurant["is_open"]:
            continue
        if opts.get("exclude_desserts") and restaurant["cuisine"].lower() == "desserts":
            continue
        if cuisine and cuisine not in restaurant["cuisine"].lower():
            continue
        if query and query not in dish["name"].lower() and query not in restaurant["name"].lower() and query not in restaurant["cuisine"].lower():
            continue
        if opts.get("max_price") is not None and dish["price"] > float(opts["max_price"]):
            continue
        if opts.get("max_spice") is not None and dish["spice_level"] > float(opts["max_spice"]):
            continue
        if opts.get("min_spice") is not None and dish["spice_level"] < float(opts["min_spice"]):
            continue
        if opts.get("veg_type") and dish.get("veg_type") != opts["veg_type"]:
            continue
        annotated = annotate_dish(dish, user)
        if not annotated["safe"]:
            continue
        if dish_allergen_hits(list(dish.get("allergens") or []), list(opts.get("allergens") or [])):
            continue
        dishes.append(
            {
                **annotated,
                "restaurant_name": restaurant["name"],
                "restaurant_id": dish["restaurant_id"],
                "cuisine": restaurant["cuisine"],
                "delivery_eta_minutes": delivery_eta_minutes(
                    dish["prep_minutes"], restaurant["lat"], restaurant["lng"], user["lat"], user["lng"]
                ),
                "is_open": restaurant["is_open"],
            }
        )
    dishes.sort(key=lambda row: row["rating"], reverse=True)
    limit = int(opts.get("limit") or 12)
    dishes = dishes[:limit]
    return {"ok": True, "data": {"dishes": dishes, "count": len(dishes)}}
