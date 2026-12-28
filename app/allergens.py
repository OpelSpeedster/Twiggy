from __future__ import annotations

ALIASES = {
    "peanut": "peanut",
    "peanuts": "peanut",
    "groundnut": "peanut",
    "groundnuts": "peanut",
    "nut": "tree_nut",
    "nuts": "tree_nut",
    "treenut": "tree_nut",
    "tree_nut": "tree_nut",
    "tree nut": "tree_nut",
    "tree nuts": "tree_nut",
    "treenuts": "tree_nut",
    "almond": "tree_nut",
    "almonds": "tree_nut",
    "cashew": "tree_nut",
    "cashews": "tree_nut",
    "walnut": "tree_nut",
    "walnuts": "tree_nut",
    "pistachio": "tree_nut",
    "pistachios": "tree_nut",
    "shellfish": "shellfish",
    "prawn": "shellfish",
    "prawns": "shellfish",
    "shrimp": "shellfish",
    "shrimps": "shellfish",
    "crab": "shellfish",
    "crabs": "shellfish",
    "dairy": "dairy",
    "milk": "dairy",
    "lactose": "dairy",
    "cheese": "dairy",
    "paneer": "dairy",
    "butter": "dairy",
    "cream": "dairy",
    "gluten": "gluten",
    "wheat": "gluten",
    "soy": "soy",
    "soya": "soy",
    "soybean": "soy",
    "soybeans": "soy",
    "egg": "egg",
    "eggs": "egg",
}


def normalize_allergen(value: str) -> str:
    key = " ".join(value.strip().lower().replace("_", " ").replace("-", " ").split())
    compact = key.replace(" ", "")
    return ALIASES.get(key) or ALIASES.get(compact) or ALIASES.get(value.strip().lower()) or key.replace(" ", "_")


def normalize_allergen_list(values: object) -> list[str]:
    if not values:
        return []
    if isinstance(values, list):
        raw = values
    else:
        raw = [part.strip() for part in str(values).replace(";", ",").split(",") if part.strip()]
    seen: list[str] = []
    for item in raw:
        normalized = normalize_allergen(str(item))
        if normalized not in seen:
            seen.append(normalized)
    return seen


def dish_allergen_hits(dish_allergens: list[str], user_allergens: list[str]) -> list[str]:
    dish = set(normalize_allergen_list(dish_allergens))
    return [allergen for allergen in normalize_allergen_list(user_allergens) if allergen in dish]
