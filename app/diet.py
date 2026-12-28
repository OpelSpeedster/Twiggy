from __future__ import annotations

from typing import Any


def normalize_diet(value: str | None) -> str:
    v = (value or "veg").strip().lower()
    if v == "jain":
        return "jain"
    if v in {"eggetarian", "egg"}:
        return "eggetarian"
    if v in {"nonveg", "non-veg", "non_veg", "non vegetarian"}:
        return "nonveg"
    return "veg"


def diet_allows(diet: str, dish: dict[str, Any]) -> bool:
    veg_type = dish.get("veg_type")
    if diet == "nonveg":
        return True
    if diet == "eggetarian":
        return veg_type in {"veg", "egg"}
    if diet == "jain":
        return veg_type == "veg" and bool(dish.get("jain_friendly"))
    return veg_type == "veg"


def diet_violation_reason(diet: str, dish: dict[str, Any]) -> str | None:
    if diet_allows(diet, dish):
        return None
    name = dish.get("name", "This dish")
    if diet == "jain":
        return f"{name} is not Jain-friendly (requires veg_type=veg and jain_friendly=true)."
    if diet == "veg":
        return f"{name} is {dish.get('veg_type')}, which is not allowed on a vegetarian diet."
    if diet == "eggetarian":
        return f"{name} is {dish.get('veg_type')}, which is not allowed on an eggetarian diet."
    return f"{name} violates the {diet} diet."
