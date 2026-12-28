from __future__ import annotations

import hashlib
import re
import secrets
import time
import uuid
from typing import Any

import bcrypt
from fastapi import HTTPException, Request

from app.allergens import normalize_allergen_list
from app.cities import coords_for_city, normalize_city
from app.config import TOKEN_TTL_MS
from app.db import get_db
from app.diet import normalize_diet

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
DUMMY_HASH = bcrypt.hashpw(b"invalid-password", bcrypt.gensalt(rounds=10))


def now_ms() -> int:
    return int(time.time() * 1000)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create_token() -> str:
    return secrets.token_hex(32)


def public_user(doc: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": doc["_id"],
        "email": doc["email"],
        "name": doc["name"],
        "diet": normalize_diet(doc.get("diet")),
        "allergens": list(doc.get("allergens") or []),
        "city": doc["city"],
        "budget": doc.get("budget"),
        "address": doc["address"],
        "lat": float(doc["lat"]),
        "lng": float(doc["lng"]),
    }


def get_user_by_id(user_id: str) -> dict[str, Any] | None:
    doc = get_db().users.find_one({"_id": user_id})
    return public_user(doc) if doc else None


def issue_token(user_id: str) -> str:
    token = create_token()
    now = now_ms()
    get_db().tokens.insert_one(
        {
            "_id": hash_token(token),
            "user_id": user_id,
            "created_at": now,
            "expires_at": now + TOKEN_TTL_MS,
        }
    )
    return token


def user_from_token(token: str | None) -> dict[str, Any] | None:
    if not token:
        return None
    row = get_db().tokens.find_one({"_id": hash_token(token)})
    if not row:
        return None
    if row.get("expires_at") and int(row["expires_at"]) <= now_ms():
        return None
    return get_user_by_id(row["user_id"])


def read_bearer(request: Request) -> str | None:
    header = request.headers.get("authorization") or ""
    match = re.match(r"^Bearer\s+(\S+)$", header, re.I)
    if match:
        return match.group(1)
    cookie = request.cookies.get("twiggy_token")
    return cookie


def revoke_token(token: str | None) -> None:
    if token:
        get_db().tokens.delete_one({"_id": hash_token(token)})


def require_user(request: Request) -> dict[str, Any]:
    user = user_from_token(read_bearer(request))
    if not user:
        raise HTTPException(status_code=401, detail="Unauthorized")
    return user


def profile_fields(payload: dict[str, Any]) -> dict[str, Any]:
    city = normalize_city(payload.get("city"))
    coords = coords_for_city(city)
    budget = payload.get("budget")
    try:
        budget_value = None if budget is None or budget == "" else float(budget)
        if budget_value is not None and budget_value.is_integer():
            budget_value = int(budget_value)
    except (TypeError, ValueError):
        budget_value = None
    lat = payload.get("lat")
    lng = payload.get("lng")
    return {
        "diet": normalize_diet(payload.get("diet")),
        "allergens": normalize_allergen_list(payload.get("allergens")),
        "city": city,
        "budget": budget_value,
        "address": (str(payload.get("address") or "").strip() or f"{city} city centre"),
        "lat": float(lat) if isinstance(lat, (int, float)) else coords["lat"],
        "lng": float(lng) if isinstance(lng, (int, float)) else coords["lng"],
    }


def _insert_user(email: str, password_hash: str, name: str, fields: dict[str, Any]) -> dict[str, Any]:
    user_id = str(uuid.uuid4())
    get_db().users.insert_one(
        {
            "_id": user_id,
            "email": email,
            "name": name,
            "password_hash": password_hash,
            **fields,
            "created_at": now_ms(),
        }
    )
    get_db().carts.insert_one({"_id": user_id, "restaurant_id": None, "items": [], "updated_at": now_ms()})
    user = get_user_by_id(user_id)
    assert user is not None
    return user


def signup(payload: dict[str, Any]) -> dict[str, Any]:
    email = str(payload.get("email") or "").strip().lower()
    password = str(payload.get("password") or "")
    if not EMAIL_RE.match(email) or len(password) < 8:
        raise HTTPException(status_code=400, detail="A valid email and a password of at least 8 characters are required.")
    if len(password) > 128:
        raise HTTPException(status_code=400, detail="Password is too long.")
    if get_db().users.find_one({"email": email}):
        raise HTTPException(status_code=409, detail="An account with that email already exists.")
    fields = profile_fields(payload)
    password_hash = bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=10)).decode("utf-8")
    user = _insert_user(email, password_hash, str(payload.get("name") or email.split("@")[0]).strip(), fields)
    return {"user": user, "token": issue_token(user["id"])}


def login(email: str, password: str) -> dict[str, Any]:
    row = get_db().users.find_one({"email": email.strip().lower()})
    if not row:
        bcrypt.checkpw((password or "invalid").encode("utf-8"), DUMMY_HASH)
        raise HTTPException(status_code=401, detail="Invalid email or password.")
    if not bcrypt.checkpw(password.encode("utf-8"), str(row["password_hash"]).encode("utf-8")):
        raise HTTPException(status_code=401, detail="Invalid email or password.")
    user = public_user(row)
    return {"user": user, "token": issue_token(user["id"])}


def create_eval_user(payload: dict[str, Any]) -> dict[str, Any]:
    user_id = str(uuid.uuid4())
    email = f"eval-{user_id}@twiggy.local"
    fields = profile_fields(payload)
    user = _insert_user(email, "!eval-user", str(payload.get("name") or "Eval User").strip(), fields)
    return {"user": user, "token": issue_token(user["id"])}


def update_profile(user_id: str, patch: dict[str, Any]) -> dict[str, Any]:
    current = get_db().users.find_one({"_id": user_id})
    if not current:
        raise HTTPException(status_code=404, detail="User not found")
    city = normalize_city(patch["city"]) if patch.get("city") else current["city"]
    coords = coords_for_city(city)
    next_doc = {
        "name": str(patch.get("name") or current["name"]).strip(),
        "diet": normalize_diet(patch["diet"]) if patch.get("diet") else current["diet"],
        "allergens": normalize_allergen_list(patch["allergens"]) if "allergens" in patch else current.get("allergens") or [],
        "city": city,
        "budget": current.get("budget")
        if "budget" not in patch
        else (None if patch.get("budget") in (None, "") else patch.get("budget")),
        "address": str(patch.get("address") or current["address"]).strip(),
        "lat": float(patch["lat"]) if isinstance(patch.get("lat"), (int, float)) else (coords["lat"] if patch.get("city") else current["lat"]),
        "lng": float(patch["lng"]) if isinstance(patch.get("lng"), (int, float)) else (coords["lng"] if patch.get("city") else current["lng"]),
    }
    get_db().users.update_one({"_id": user_id}, {"$set": next_doc})
    user = get_user_by_id(user_id)
    assert user is not None
    return user
