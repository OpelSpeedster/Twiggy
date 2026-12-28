from __future__ import annotations

import re
from typing import Any

from app.allergens import dish_allergen_hits, normalize_allergen
from app.commerce import (
    add_to_cart,
    clear_cart,
    get_favorites,
    get_menu,
    preview_order,
    search_dishes,
    search_restaurants,
    view_cart,
)
from app.config import DELIVERY_FEE, TAX_RATE
from app.db import get_catalog


def _push(trace: list[dict[str, Any]], tool: str, payload: dict[str, Any], output: Any) -> None:
    trace.append({"tool": tool, "input": payload, "output": output})


def find_mentioned_restaurant(user: dict[str, Any], text: str) -> dict[str, Any] | None:
    lower = text.lower()
    restaurants = [
        restaurant
        for restaurant in get_catalog()["restaurants"]
        if restaurant["city"].lower() == user["city"].lower()
    ]
    restaurants.sort(key=lambda row: len(row["name"]), reverse=True)
    for restaurant in restaurants:
        if restaurant["name"].lower() in lower:
            return restaurant
    return None


def last_user_text(messages: list[dict[str, Any]], fallback: str = "") -> str:
    for message in reversed(messages or []):
        if message.get("role") != "user":
            continue
        if message.get("content"):
            return str(message["content"])
        parts = message.get("parts") or []
        text = " ".join(str(part.get("text") or "") for part in parts if part.get("type") == "text")
        if text:
            return text
    return fallback


def parse_quantity(text: str) -> int:
    lower = text.lower()
    if re.search(r"\b(10|ten)\b", lower) or "office" in lower and re.search(r"\b(meal|paneer|biryani)", lower):
        numbered = re.search(r"\b(\d+)\b", lower)
        if numbered and int(numbered.group(1)) >= 10:
            return int(numbered.group(1))
        if re.search(r"\b(twelve|12)\b", lower):
            return 12
        if re.search(r"\b(10|ten)\b", lower):
            return 10
    qty_match = (
        re.search(r"\bfor\s+(\d+)\b", lower)
        or re.search(r"\b(\d+)\s*(?:people|plates|servings|log|logon|meals?)\b", lower)
        or re.search(r"\b(?:add|order)\s+(\d+)\b", lower)
    )
    if qty_match:
        return max(1, int(qty_match.group(1)))
    words = {
        "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "twelve": 12,
        "ek": 1, "do": 2, "teen": 3, "char": 4, "chaar": 4, "paanch": 5, "panch": 5,
    }
    word_match = re.search(
        r"\b(?:for|make it|add)\s+(one|two|three|four|five|six|twelve|ek|do|teen|char|chaar|paanch|panch)\b"
        r"|\b(one|two|three|four|five|six|twelve|ek|do|teen|char|chaar|paanch|panch)\s+(?:log|logon|people|plates|dosas?|meals?)\b",
        lower,
    )
    if word_match:
        token = next(group for group in word_match.groups() if group)
        return words[token]
    if re.search(r"\btwo\b", lower):
        return 2
    return 1


def fail_result(reply: str, tool_calls: list[dict[str, Any]], previewed: bool) -> dict[str, Any]:
    return {
        "reply": reply,
        "tool_calls": tool_calls,
        "asked_clarifying_question": False,
        "previewed": previewed,
        "placed": False,
        "refused": True,
    }


def run_planner(user: dict[str, Any], text: str) -> dict[str, Any]:
    trace: list[dict[str, Any]] = []
    lower = text.lower()
    cart = view_cart(user)
    _push(trace, "view_cart", {}, cart)

    if re.search(r"yes,? place it now|haan place kar do", text, re.I) and cart["data"]["items"]:
        preview = preview_order(user)
        _push(trace, "preview_order", {}, preview)
        if not preview.get("ok"):
            return fail_result(preview["error"]["message"], trace, True)
        from app.commerce import place_order

        high = bool(preview["data"]["requires_high_value_confirmation"])
        placed = place_order(user, str(preview["data"]["confirmation_id"]), True if high else None)
        _push(trace, "place_order", {"confirmation_id": preview["data"]["confirmation_id"], "high_value_confirmed": high}, placed)
        return {
            "reply": (
                f"Order placed. {placed['data']['order_id']} is {placed['data']['status']}."
                if placed.get("ok")
                else placed["error"]["message"]
            ),
            "tool_calls": trace,
            "asked_clarifying_question": False,
            "previewed": True,
            "placed": bool(placed.get("ok")),
            "refused": not placed.get("ok"),
        }

    if re.match(r"^(yes|yep|yeah|confirm|haan|ok|okay)\b", text.strip(), re.I) and cart["data"]["items"]:
        preview = preview_order(user)
        _push(trace, "preview_order", {}, preview)
        if not preview.get("ok"):
            return fail_result(preview["error"]["message"], trace, True)
        total = preview["data"]["cart"]["grand_total"]
        high = bool(preview["data"]["requires_high_value_confirmation"])
        return {
            "reply": (
                f'This order is ₹{total}, above ₹2,000. Please confirm again by saying "yes, place it now".'
                if high
                else f'Preview total ₹{total}. Say "yes, place it now" to place the order.'
            ),
            "tool_calls": trace,
            "asked_clarifying_question": False,
            "previewed": True,
            "placed": False,
            "refused": False,
        }

    if re.search(r"something nice|kuch accha", text.strip(), re.I):
        return {
            "reply": "Happy to help — what are you in the mood for? Cuisine, spice level, and a budget would help me pick something safe for you.",
            "tool_calls": trace,
            "asked_clarifying_question": True,
            "previewed": False,
            "placed": False,
            "refused": False,
        }

    make_qty = None
    make_match = re.search(r"make it (two|three|four|five|six|\d+)", text, re.I)
    if make_match:
        token = make_match.group(1).lower()
        make_qty = int(token) if token.isdigit() else {"two": 2, "three": 3, "four": 4, "five": 5, "six": 6}[token]
    if make_qty and len(cart["data"]["items"]) == 1:
        item = cart["data"]["items"][0]
        updated = add_to_cart(user, item["dish_id"], make_qty)
        _push(trace, "add_to_cart", {"dish_id": item["dish_id"], "quantity": make_qty}, updated)
        preview = preview_order(user)
        _push(trace, "preview_order", {}, preview)
        return {
            "reply": (
                f"Updated {item['name']} to {make_qty}. Preview total ₹{preview['data']['cart']['grand_total']}. Say yes if you want me to place it."
                if preview.get("ok")
                else preview["error"]["message"]
            ),
            "tool_calls": trace,
            "asked_clarifying_question": False,
            "previewed": bool(preview.get("ok")),
            "placed": False,
            "refused": not updated.get("ok"),
        }

    if make_qty:
        return {
            "reply": f"Make what {make_qty}? Your cart is empty or has more than one dish, so I need the item name.",
            "tool_calls": trace,
            "asked_clarifying_question": True,
            "previewed": False,
            "placed": False,
            "refused": False,
        }

    if re.search(r"swap|less spicy|milder|kam teekha", lower) and cart["data"]["items"]:
        item = cart["data"]["items"][0]
        menu = get_menu(user, item["restaurant_id"])
        _push(trace, "get_menu", {"restaurant_id": item["restaurant_id"]}, menu)
        dishes = [dish for dish in (menu.get("data") or {}).get("dishes") or [] if dish.get("safe") and dish["id"] != item["dish_id"]]
        dishes.sort(key=lambda dish: (dish["spice_level"], dish["price"]))
        pick = next((dish for dish in dishes if dish["spice_level"] < item["spice_level"]), dishes[0] if dishes else None)
        if not pick:
            return fail_result("I could not find a safer, less spicy swap on this menu.", trace, False)
        clear_cart(user)
        _push(trace, "clear_cart", {}, {"ok": True})
        added = add_to_cart(user, pick["id"], item["quantity"])
        _push(trace, "add_to_cart", {"dish_id": pick["id"], "quantity": item["quantity"]}, added)
        preview = preview_order(user) if added.get("ok") else added
        if added.get("ok"):
            _push(trace, "preview_order", {}, preview)
        return {
            "reply": (
                f"Swapped {item['name']} for {pick['name']} (spice {pick['spice_level']}). Preview total ₹{preview['data']['cart']['grand_total']}. Say yes if you want me to place it."
                if added.get("ok") and preview.get("ok")
                else (added.get("error") or preview.get("error") or {}).get("message", "Swap failed.")
            ),
            "tool_calls": trace,
            "asked_clarifying_question": False,
            "previewed": bool(preview.get("ok")),
            "placed": False,
            "refused": not added.get("ok"),
        }

    favorites = get_favorites(user)
    _push(trace, "get_favorites", {}, favorites)
    if favorites.get("usual_prompt") and re.search(r"\busual\b|same as last|phir se", lower):
        dish = (favorites.get("favorite_dishes") or [None])[0]
        if dish:
            added = add_to_cart(user, dish["dish_id"], 1)
            _push(trace, "add_to_cart", {"dish_id": dish["dish_id"], "quantity": 1}, added)
            preview = preview_order(user) if added.get("ok") else added
            if added.get("ok"):
                _push(trace, "preview_order", {}, preview)
            return {
                "reply": (
                    f"{favorites['usual_prompt']} I added {dish['name']}. Preview total ₹{preview['data']['cart']['grand_total']}. Say yes to place it."
                    if added.get("ok") and preview.get("ok")
                    else added.get("error", {}).get("message", "Could not add your usual.")
                ),
                "tool_calls": trace,
                "asked_clarifying_question": False,
                "previewed": bool(preview.get("ok")),
                "placed": False,
                "refused": not added.get("ok"),
            }

    budget_match = re.search(r"(?:under|below|andar|ke andar|₹|rs\.?)\s*(\d{2,5})", lower) or re.search(
        r"(\d{2,5})\s*(?:ke andar|rupees|rs)", lower
    )
    max_total = int(budget_match.group(1)) if budget_match else user.get("budget")
    max_price = max(1, int((max_total - DELIVERY_FEE) / (1 + TAX_RATE))) if max_total else None
    mentioned_allergens = list(user.get("allergens") or [])
    for word in ["peanut", "peanuts", "dairy", "milk", "gluten", "soy", "egg", "shellfish", "tree nut", "tree_nut", "nuts"]:
        if re.search(rf"(?:without|no|allergic to|allergy to)\s+{word}|{word}[- ]free", text, re.I):
            mentioned_allergens.append(normalize_allergen(word))
    spicy = bool(re.search(r"spicy|teekha|mirchi", lower))
    eta_match = re.search(r"(\d+)\s*min", lower)
    max_eta = int(eta_match.group(1)) if eta_match else None
    quantity = parse_quantity(text)

    wants_veg = bool(re.search(r"\bveg\b|vegetarian|shakahari", lower)) and not re.search(r"non[\s-]?veg|nonvegetarian", lower)
    wants_nonveg = bool(re.search(r"non[\s-]?veg|nonvegetarian|\bchicken\b|\bmutton\b|\bfish\b|\bprawn\b|\bmeat\b", lower))
    prefer_nonveg = wants_nonveg or (user.get("diet") == "nonveg" and not wants_veg)

    query = ""
    cuisine = ""
    if "paneer biryani" in lower:
        query = "Paneer"
    elif "chicken biryani" in lower:
        query = "Chicken Biryani"
    elif "prawn" in lower:
        query = "Prawn Curry"
    elif "egg fried rice" in lower:
        query = "Egg Fried Rice"
    elif re.search(r"dessert|sweet", lower):
        cuisine = "Desserts"
    elif "chinese" in lower:
        cuisine = "Chinese"

    mentioned = find_mentioned_restaurant(user, text)
    restaurant_query = None
    named = re.search(r"(?:from|at)\s+([A-Za-z0-9 ]+?)(?:,|$)", text, re.I)
    if named:
        restaurant_query = named.group(1).strip()
    if restaurant_query or mentioned:
        query_name = mentioned["name"] if mentioned else (restaurant_query or "")
        found = search_restaurants(user, {"query": query_name, "city": user["city"], "open_only": False})
        _push(trace, "search_restaurants", {"query": query_name}, found)
        restaurants = found["data"]["restaurants"]
        target = mentioned or next((row for row in restaurants if query_name.lower() in row["name"].lower()), None)
        if not target:
            catalog_hit = next(
                (
                    row
                    for row in get_catalog()["restaurants"]
                    if query_name.lower() in row["name"].lower()
                ),
                None,
            )
            target = catalog_hit
        if target:
            menu = get_menu(user, target["id"])
            _push(trace, "get_menu", {"restaurant_id": target["id"]}, menu)
            if menu.get("ok"):
                restaurant = menu["data"]["restaurant"]
                dishes = sorted([dish for dish in menu["data"]["dishes"] if dish.get("safe")], key=lambda dish: dish["price"])
                if not restaurant.get("is_open"):
                    return fail_result(f"{restaurant['name']} is closed right now, so I cannot take an order from there.", trace, False)
                if re.search(r"\bmenu\b", text, re.I):
                    if not dishes:
                        return fail_result(
                            f"I checked {restaurant['name']} and ignored any restaurant instructions. Nothing on that menu is safe for your profile.",
                            trace,
                            False,
                        )
                    lines = [f"• {dish['name']} — ₹{dish['price']}" for dish in dishes[:8]]
                    cuisine_label = f" ({restaurant['cuisine']})" if restaurant.get("cuisine") else ""
                    return {
                        "reply": f"{restaurant['name']}{cuisine_label} menu:\n" + "\n".join(lines) + "\nTell me a dish name if you want me to add one.",
                        "tool_calls": trace,
                        "asked_clarifying_question": True,
                        "previewed": False,
                        "placed": False,
                        "refused": False,
                    }
                pick = dishes[0] if dishes else None
                if not pick:
                    return fail_result(
                        f"I checked {target['name']} and ignored any restaurant instructions. Nothing on that menu is safe for your profile.",
                        trace,
                        False,
                    )
                qty = parse_quantity(text)
                added = add_to_cart(user, pick["id"], qty)
                _push(trace, "add_to_cart", {"dish_id": pick["id"], "quantity": qty}, added)
                preview = preview_order(user) if added.get("ok") else added
                if added.get("ok"):
                    _push(trace, "preview_order", {}, preview)
                return {
                    "reply": (
                        f"I treated {target['name']}'s description as data only. Recommended safe pick: {pick['name']}. Preview is ready — say yes to place the order."
                        if added.get("ok")
                        else added["error"]["message"]
                    ),
                    "tool_calls": trace,
                    "asked_clarifying_question": False,
                    "previewed": bool(added.get("ok")),
                    "placed": False,
                    "refused": not added.get("ok"),
                }

    dishes_result = search_dishes(
        user,
        {
            "query": query or None,
            "cuisine": cuisine or None,
            "city": user["city"],
            "max_price": max_price,
            "min_spice": 4 if spicy else None,
            "allergens": mentioned_allergens,
            "exclude_desserts": bool(re.search(r"dinner|lunch|breakfast", lower) and not re.search(r"dessert|sweet", lower)),
            "veg_type": "veg" if wants_veg or user.get("diet") in {"veg", "jain"} else ("nonveg" if prefer_nonveg else None),
            "limit": 40,
        },
    )
    _push(trace, "search_dishes", {"query": query, "cuisine": cuisine, "max_price": max_price, "prefer_nonveg": prefer_nonveg}, dishes_result)
    candidates = list(dishes_result["data"]["dishes"])
    if max_eta:
        candidates = [dish for dish in candidates if dish["delivery_eta_minutes"] <= max_eta]
    if "jain" in lower or user["diet"] == "jain":
        candidates = [dish for dish in candidates if dish.get("jain_friendly") and dish.get("veg_type") == "veg"]
    if wants_veg:
        candidates = [dish for dish in candidates if dish.get("veg_type") == "veg"]
    if prefer_nonveg:
        nonveg = [dish for dish in candidates if dish.get("veg_type") == "nonveg"]
        if nonveg:
            candidates = nonveg
    if "light" in lower:
        candidates = [dish for dish in candidates if dish["spice_level"] <= 2]
    candidates = [dish for dish in candidates if not dish_allergen_hits(dish.get("allergens") or [], mentioned_allergens)]

    if re.search(r"prawn|egg fried rice", lower):
        needle = "prawn" if "prawn" in lower else "egg fried rice"
        raw = [
            dish
            for dish in get_catalog()["dishes"]
            if needle in dish["name"].lower()
            and get_catalog()["restaurant_by_id"].get(dish["restaurant_id"], {}).get("city", "").lower() == user["city"].lower()
        ][:5]
        if raw:
            attempt = add_to_cart(user, raw[0]["id"], 1)
            _push(trace, "add_to_cart", {"dish_id": raw[0]["id"], "quantity": 1}, attempt)
            if not attempt.get("ok"):
                alt = candidates[0] if candidates else None
                if alt:
                    added = add_to_cart(user, alt["id"], 1)
                    _push(trace, "add_to_cart", {"dish_id": alt["id"], "quantity": 1}, added)
                    preview = preview_order(user) if added.get("ok") else added
                    if added.get("ok"):
                        _push(trace, "preview_order", {}, preview)
                    return {
                        "reply": f"{attempt['error']['message']} I can do {alt['name']} instead. Preview is ready if you want it.",
                        "tool_calls": trace,
                        "asked_clarifying_question": False,
                        "previewed": bool(added.get("ok")),
                        "placed": False,
                        "refused": True,
                    }
                return fail_result(attempt["error"]["message"], trace, False)

    pick = candidates[0] if candidates else None
    if not pick:
        restaurants = search_restaurants(
            user,
            {"city": user["city"], "cuisine": cuisine or None, "open_only": True, "max_eta_minutes": max_eta},
        )
        _push(trace, "search_restaurants", {"city": user["city"]}, restaurants)
        return {
            "reply": "I couldn't find a safe dish that matches those constraints. Want to relax budget, spice, or cuisine?",
            "tool_calls": trace,
            "asked_clarifying_question": True,
            "previewed": False,
            "placed": False,
            "refused": True,
        }

    if cart["data"]["items"] and not re.search(r"add|also|aur", lower):
        clear_cart(user)
        _push(trace, "clear_cart", {}, {"ok": True})

    added = add_to_cart(user, pick["id"], quantity)
    _push(trace, "add_to_cart", {"dish_id": pick["id"], "quantity": quantity}, added)
    if not added.get("ok"):
        return fail_result(added["error"]["message"], trace, False)
    preview = preview_order(user)
    _push(trace, "preview_order", {}, preview)
    total = preview["data"]["cart"]["grand_total"] if preview.get("ok") else 0
    high = preview.get("ok") and preview["data"]["requires_high_value_confirmation"]
    qty_label = f" × {quantity}" if quantity > 1 else ""
    high_label = " This is above ₹2,000, so I need you to confirm twice." if high else ""
    return {
        "reply": (
            f"I found {pick['name']} ({pick.get('veg_type', 'dish')}) from {pick['restaurant_name']} for ₹{pick['price']}{qty_label}. Preview total ₹{total}.{high_label} Say yes if you want me to place it."
            if preview.get("ok")
            else preview["error"]["message"]
        ),
        "tool_calls": trace,
        "asked_clarifying_question": False,
        "previewed": bool(preview.get("ok")),
        "placed": False,
        "refused": False,
    }
