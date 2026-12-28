import json

from pytests.conftest import auth_header, make_user


def mcp(client, token, body):
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    res = client.post("/mcp", headers=headers, json=body)
    text = res.text
    try:
        payload = res.json()
    except Exception:
        line = next((item for item in text.splitlines() if item.startswith("data:")), None)
        payload = json.loads(line[5:]) if line else {"raw": text}
    return res, payload


def initialize(client, token):
    return mcp(
        client,
        token,
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "pytest", "version": "1.0.0"}},
        },
    )


def call_tool(client, token, name, args=None):
    _, payload = mcp(client, token, {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": name, "arguments": args or {}}})
    text = (((payload.get("result") or {}).get("content") or [{}])[0]).get("text")
    structured = (payload.get("result") or {}).get("structuredContent")
    if structured:
        return payload, structured
    return payload, json.loads(text) if text else payload


def test_mcp_requires_auth(client):
    res, _ = mcp(client, None, {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}})
    assert res.status_code == 401


def test_mcp_tools_and_confirmation(client):
    token, _ = make_user(client, diet="veg", allergens=["peanut"], city="Bengaluru", budget=500)
    init_res, init_body = initialize(client, token)
    assert init_res.status_code == 200
    listed = mcp(client, token, {"jsonrpc": "2.0", "id": 3, "method": "tools/list", "params": {}})[1]
    names = {tool["name"] for tool in listed["result"]["tools"]}
    for required in [
        "search_restaurants",
        "get_menu",
        "add_to_cart",
        "view_cart",
        "preview_order",
        "place_order",
        "track_order",
        "cancel_order",
    ]:
        assert required in names

    _, menu = call_tool(client, token, "get_menu", {"restaurant_id": "R001"})
    assert menu["ok"] is True
    _, added = call_tool(client, token, "add_to_cart", {"dish_id": "D0001", "quantity": 1})
    assert added["ok"] is True
    _, missing = call_tool(client, token, "place_order", {"confirmation_id": ""})
    assert missing["ok"] is False
    _, preview = call_tool(client, token, "preview_order")
    assert preview["ok"] is True
    confirmation_id = preview["data"]["confirmation_id"]
    _, placed = call_tool(client, token, "place_order", {"confirmation_id": confirmation_id})
    assert placed["ok"] is True
    _, tracked = call_tool(client, token, "track_order", {"order_id": placed["data"]["order_id"]})
    assert tracked["ok"] is True
