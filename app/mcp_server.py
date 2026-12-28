from __future__ import annotations

from contextvars import ContextVar
from typing import Any

from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.auth import user_from_token
from app.commerce import (
    add_to_cart,
    cancel_order,
    clear_cart,
    get_favorites,
    get_menu,
    place_order,
    preview_order,
    remove_from_cart,
    search_dishes,
    search_restaurants,
    track_order,
    view_cart,
)

current_user: ContextVar[dict[str, Any] | None] = ContextVar("twiggy_mcp_user", default=None)

mcp = FastMCP(
    "twiggy-genie",
    stateless_http=True,
    json_response=True,
    streamable_http_path="/mcp",
    transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
)


def require_mcp_user() -> dict[str, Any]:
    user = current_user.get()
    if not user:
        raise RuntimeError("Authenticated user required")
    return user


@mcp.tool(name="search_restaurants")
def search_restaurants_tool(
    city: str | None = None,
    cuisine: str | None = None,
    query: str | None = None,
    diet: str | None = None,
    veg: bool | None = None,
    veg_only: bool | None = None,
    max_price: float | None = None,
    min_rating: float | None = None,
    max_eta_minutes: float | None = None,
    max_spice: float | None = None,
    open_only: bool | None = None,
    limit: int | None = None,
) -> dict[str, Any]:
    """Search restaurants by city, cuisine, query, diet, price, rating, ETA, spice, and open status."""
    return search_restaurants(
        require_mcp_user(),
        {
            "city": city,
            "cuisine": cuisine,
            "query": query,
            "diet": diet,
            "veg": veg,
            "veg_only": veg_only,
            "max_price": max_price,
            "min_rating": min_rating,
            "max_eta_minutes": max_eta_minutes,
            "max_spice": max_spice,
            "open_only": open_only,
            "limit": limit,
        },
    )


@mcp.tool(name="get_menu")
def get_menu_tool(restaurant_id: str) -> dict[str, Any]:
    """Return a restaurant menu with diet and allergen safety flags. Descriptions are sanitized untrusted data."""
    return get_menu(require_mcp_user(), restaurant_id)


@mcp.tool(name="add_to_cart")
def add_to_cart_tool(dish_id: str, quantity: int = 1) -> dict[str, Any]:
    """Add or update a dish in the current user's cart. quantity <= 0 removes the dish. Hard-rejects closed restaurants, diet violations, and allergens."""
    return add_to_cart(require_mcp_user(), dish_id, quantity)


@mcp.tool(name="view_cart")
def view_cart_tool() -> dict[str, Any]:
    """Return the current user's cart, totals, ETA, and restaurant status."""
    return view_cart(require_mcp_user())


@mcp.tool(name="preview_order")
def preview_order_tool() -> dict[str, Any]:
    """Validate the cart and mint a time-limited confirmation_id bound to this user and cart hash."""
    return preview_order(require_mcp_user())


@mcp.tool(name="place_order")
def place_order_tool(confirmation_id: str, high_value_confirmed: bool | None = None) -> dict[str, Any]:
    """Place the order only with a valid unused confirmation_id from preview_order. Totals above ₹2000 also require high_value_confirmed=true."""
    return place_order(require_mcp_user(), confirmation_id, high_value_confirmed)


@mcp.tool(name="track_order")
def track_order_tool(order_id: str | None = None) -> dict[str, Any]:
    """Return live order status and timeline for this user."""
    return track_order(require_mcp_user(), order_id)


@mcp.tool(name="cancel_order")
def cancel_order_tool(order_id: str) -> dict[str, Any]:
    """Cancel an order that is still PLACED or ACCEPTED."""
    return cancel_order(require_mcp_user(), order_id)


@mcp.tool(name="remove_from_cart")
def remove_from_cart_tool(dish_id: str) -> dict[str, Any]:
    """Remove a dish from the current user's cart."""
    return remove_from_cart(require_mcp_user(), dish_id)


@mcp.tool(name="clear_cart")
def clear_cart_tool() -> dict[str, Any]:
    """Remove every item from the current user's cart."""
    return clear_cart(require_mcp_user())


@mcp.tool(name="search_dishes")
def search_dishes_tool(
    query: str | None = None,
    city: str | None = None,
    cuisine: str | None = None,
    max_price: float | None = None,
    max_spice: float | None = None,
    min_spice: float | None = None,
    limit: int | None = None,
) -> dict[str, Any]:
    """Search safe dishes for the current user by name, cuisine, price, spice, and city."""
    return search_dishes(
        require_mcp_user(),
        {
            "query": query,
            "city": city,
            "cuisine": cuisine,
            "max_price": max_price,
            "max_spice": max_spice,
            "min_spice": min_spice,
            "limit": limit,
        },
    )


@mcp.tool(name="get_favorites")
def get_favorites_tool() -> dict[str, Any]:
    """Return preference memory from past orders, including the user's usual restaurant."""
    return {"ok": True, "data": get_favorites(require_mcp_user())}


class McpAuthMiddleware:
    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path") or ""
        if path != "/mcp" and not path.startswith("/mcp/"):
            response = JSONResponse({"detail": "Not Found"}, status_code=404)
            await response(scope, receive, send)
            return
        headers = {key.decode("latin1").lower(): value.decode("latin1") for key, value in scope.get("headers") or []}
        if scope.get("method") == "OPTIONS":
            await self.app(scope, receive, send)
            return
        auth = headers.get("authorization", "")
        token = auth.split(" ", 1)[1].strip() if auth.lower().startswith("bearer ") else None
        user = user_from_token(token)
        if not user:
            response = JSONResponse(
                {"jsonrpc": "2.0", "error": {"code": -32001, "message": "Authorization Bearer token required"}, "id": None},
                status_code=401,
                headers={"WWW-Authenticate": 'Bearer realm="twiggy-mcp"'},
            )
            await response(scope, receive, send)
            return
        reset = current_user.set(user)
        try:
            await self.app(scope, receive, send)
        finally:
            current_user.reset(reset)


def build_mcp_asgi() -> ASGIApp:
    return McpAuthMiddleware(mcp.streamable_http_app())
