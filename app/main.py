from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from app.agent import gemini_enabled, run_agent
from app.auth import (
    create_eval_user,
    login,
    read_bearer,
    require_user,
    revoke_token,
    signup,
    update_profile,
)
from app.commerce import (
    add_to_cart,
    cancel_order,
    clear_cart,
    get_favorites,
    get_menu,
    list_orders,
    place_order,
    preview_order,
    search_dishes,
    search_restaurants,
    track_order,
    view_cart,
)
from app.config import gemini_model
from app.db import get_db, init_db
from app.groups import add_group_item, checkout_group_to_host_cart, create_group, get_group, join_group
from app.mcp_server import build_mcp_asgi, mcp
from app.planner import last_user_text
from app.simulator import start_order_simulator, stop_order_simulator
from app.weather import weather_chips, weather_for_city

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "static"
mcp_asgi = build_mcp_asgi()


@asynccontextmanager
async def lifespan(_: FastAPI):
    try:
        init_db()
        start_order_simulator()
    except Exception:
        pass
    async with mcp.session_manager.run():
        yield
    stop_order_simulator()


app = FastAPI(title="Twiggy Genie", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Mcp-Session-Id"],
)


@app.middleware("http")
async def ensure_runtime(request: Request, call_next):
    if request.url.path.startswith("/static"):
        return await call_next(request)
    try:
        init_db()
    except Exception as error:
        from app.config import mongodb_uri

        uri = mongodb_uri()
        if not uri or "127.0.0.1" in uri or "localhost" in uri:
            kind = "localhost"
        elif uri.startswith("mongodb+srv://") or "mongodb.net" in uri:
            kind = "atlas"
        else:
            kind = "remote"
        return JSONResponse(
            {"ok": False, "error": f"Database unavailable: {error}", "mongo": kind},
            status_code=503,
        )
    return await call_next(request)


def cookie_kwargs() -> dict[str, Any]:
    return {"httponly": True, "samesite": "lax", "path": "/"}


@app.exception_handler(HTTPException)
async def http_error(_, exc: HTTPException):
    return JSONResponse({"ok": False, "error": exc.detail}, status_code=exc.status_code)


@app.get("/api/health")
def health():
    db = get_db()
    return {
        "ok": True,
        "service": "twiggy-genie",
        "restaurants": db.restaurants.count_documents({}),
        "dishes": db.dishes.count_documents({}),
        "gemini": gemini_enabled(),
        "model": gemini_model() if gemini_enabled() else "deterministic-planner-fallback",
        "stack": "fastapi-mongodb",
    }


@app.post("/api/eval/token")
async def eval_token(request: Request):
    body = await request.json()
    created = create_eval_user(body if isinstance(body, dict) else {})
    user = created["user"]
    return {
        "token": created["token"],
        "user": {
            "id": user["id"],
            "diet": user["diet"],
            "allergens": user["allergens"],
            "city": user["city"],
            "budget": user["budget"],
            "lat": user["lat"],
            "lng": user["lng"],
        },
    }


@app.post("/api/auth/signup")
async def auth_signup(request: Request):
    body = await request.json()
    result = signup(body)
    response = JSONResponse(result)
    response.set_cookie("twiggy_token", result["token"], **cookie_kwargs())
    return response


@app.post("/api/auth/login")
async def auth_login(request: Request):
    body = await request.json()
    result = login(str(body.get("email") or ""), str(body.get("password") or ""))
    response = JSONResponse(result)
    response.set_cookie("twiggy_token", result["token"], **cookie_kwargs())
    return response


@app.post("/api/auth/logout")
def auth_logout(request: Request):
    revoke_token(read_bearer(request))
    response = JSONResponse({"ok": True})
    response.delete_cookie("twiggy_token")
    return response


@app.get("/api/auth/me")
def auth_me(request: Request):
    return {"ok": True, "user": require_user(request)}


@app.get("/api/profile")
def get_profile(request: Request):
    return {"ok": True, "user": require_user(request)}


@app.patch("/api/profile")
async def patch_profile(request: Request):
    user = require_user(request)
    body = await request.json()
    return {"ok": True, "user": update_profile(user["id"], body)}


@app.get("/api/restaurants")
def restaurants(request: Request):
    user = require_user(request)
    params = dict(request.query_params)
    filters: dict[str, Any] = {}
    for key in ("city", "cuisine", "query"):
        if params.get(key):
            filters[key] = params[key]
    for key in ("max_price", "min_rating", "max_eta_minutes", "max_spice"):
        if params.get(key):
            filters[key] = float(params[key])
    if params.get("open_only") in {"1", "true", "True"}:
        filters["open_only"] = True
    return search_restaurants(user, filters)


@app.get("/api/restaurants/{restaurant_id}/menu")
def restaurant_menu(restaurant_id: str, request: Request):
    return get_menu(require_user(request), restaurant_id)


@app.get("/api/dishes")
def dishes(request: Request):
    user = require_user(request)
    params = dict(request.query_params)
    opts: dict[str, Any] = {"city": user["city"]}
    if params.get("query"):
        opts["query"] = params["query"]
    if params.get("cuisine"):
        opts["cuisine"] = params["cuisine"]
    if params.get("max_price"):
        opts["max_price"] = float(params["max_price"])
    return search_dishes(user, opts)


@app.get("/api/cart")
def get_cart(request: Request):
    return view_cart(require_user(request))


@app.post("/api/cart")
async def post_cart(request: Request):
    user = require_user(request)
    body = await request.json()
    result = add_to_cart(user, body.get("dish_id"), int(body.get("quantity") or 1))
    return JSONResponse(result, status_code=200 if result.get("ok") else 400)


@app.delete("/api/cart")
def delete_cart(request: Request):
    return clear_cart(require_user(request))


@app.post("/api/cart/preview")
def cart_preview(request: Request):
    result = preview_order(require_user(request))
    return JSONResponse(result, status_code=200 if result.get("ok") else 400)


@app.get("/api/orders")
def orders(request: Request):
    return {"ok": True, "data": list_orders(require_user(request))}


@app.post("/api/orders")
async def place(request: Request):
    user = require_user(request)
    body = await request.json()
    result = place_order(user, body.get("confirmation_id"), body.get("high_value_confirmed"))
    return JSONResponse(result, status_code=200 if result.get("ok") else 400)


@app.get("/api/orders/{order_id}")
def get_order(order_id: str, request: Request):
    return track_order(require_user(request), order_id)


@app.post("/api/orders/{order_id}/cancel")
def cancel(order_id: str, request: Request):
    result = cancel_order(require_user(request), order_id)
    return JSONResponse(result, status_code=200 if result.get("ok") else 400)


@app.get("/api/orders/{order_id}/stream")
async def stream_order(order_id: str, request: Request):
    user = require_user(request)

    async def events():
        last = ""
        while True:
            if await request.is_disconnected():
                break
            snapshot = track_order(user, order_id)
            payload = json.dumps(snapshot)
            if payload != last:
                last = payload
                yield f"data: {payload}\n\n"
            if snapshot.get("ok") and snapshot["data"]["status"] in {"DELIVERED", "CANCELLED"}:
                break
            await asyncio.sleep(1)

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@app.get("/api/bootstrap")
async def bootstrap(request: Request):
    user = require_user(request)
    favorites = get_favorites(user)
    weather = await weather_for_city(user["city"])
    from datetime import datetime, timedelta, timezone

    hour = datetime.now(timezone(timedelta(hours=5, minutes=30))).hour
    chips: list[str] = []
    if hour < 11:
        chips.extend(["light breakfast under 250", "filter coffee and idli"])
    elif hour < 16:
        chips.extend(["quick veg lunch under 300", "jain thali if you can"])
    elif hour < 20:
        chips.extend(["spicy evening snack", "something nice"])
    else:
        chips.extend(["dinner for two", "late night biryani"])
    chips.append("bhai kuch spicy veg mangwa de 300 ke andar")
    chips.extend(weather_chips(weather["summary"]))
    if favorites.get("usual_prompt"):
        chips.insert(0, favorites["usual_prompt"])
    nearby = search_restaurants(user, {"city": user["city"], "open_only": True, "limit": 6})
    return {
        "ok": True,
        "user": user,
        "cart": view_cart(user)["data"],
        "orders": list_orders(user),
        "favorites": favorites,
        "chips": chips,
        "weather": weather,
        "nearby": nearby["data"]["restaurants"],
    }


@app.post("/api/chat")
async def chat(request: Request):
    user = require_user(request)
    body = await request.json()
    messages = body.get("messages") or []
    text = last_user_text(messages, str(body.get("text") or ""))
    result = await run_agent(user, messages, text)

    async def events():
        yield f"data: {json.dumps({'type': 'start'})}\n\n"
        for index, call in enumerate(result.get("tool_calls") or []):
            tool_call_id = f"call_{index}"
            yield f"data: {json.dumps({'type': 'tool-input-available', 'toolCallId': tool_call_id, 'toolName': call.get('tool'), 'input': call.get('input')})}\n\n"
            yield f"data: {json.dumps({'type': 'tool-output-available', 'toolCallId': tool_call_id, 'output': call.get('output')})}\n\n"
        yield f"data: {json.dumps({'type': 'text-start', 'id': 'txt_1'})}\n\n"
        yield f"data: {json.dumps({'type': 'text-delta', 'id': 'txt_1', 'delta': result.get('reply') or ''})}\n\n"
        yield f"data: {json.dumps({'type': 'text-end', 'id': 'txt_1'})}\n\n"
        yield f"data: {json.dumps({'type': 'finish'})}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "x-vercel-ai-ui-message-stream": "v1"},
    )


@app.post("/api/group")
def group_create(request: Request):
    return {"ok": True, "group": create_group(require_user(request))}


@app.get("/api/group/{code}")
def group_get(code: str):
    return {"ok": True, "group": get_group(code)}


@app.post("/api/group/{code}")
async def group_post(code: str, request: Request):
    user = require_user(request)
    body = await request.json()
    action = body.get("action") or "join"
    if action == "join":
        return {"ok": True, "group": join_group(user, code, body.get("display_name"))}
    if action == "add":
        return {"ok": True, "group": add_group_item(user, code, body.get("dish_id"), int(body.get("quantity") or 1))}
    if action == "checkout":
        result = checkout_group_to_host_cart(user, code)
        return JSONResponse(result, status_code=200 if result.get("ok") else 400)
    raise HTTPException(status_code=400, detail="Unknown group action")


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")


@app.get("/group/{code}")
def group_page(code: str):
    return FileResponse(STATIC / "group.html")


if STATIC.exists():
    app.mount("/static", StaticFiles(directory=STATIC), name="static")

app.mount("/", mcp_asgi)
