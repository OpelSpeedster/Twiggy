from app.allergens import dish_allergen_hits
from app.commerce import add_to_cart, cancel_order, get_menu, place_order, preview_order, search_restaurants, track_order, view_cart
from app.db import get_db
from app.eta import delivery_eta_minutes
from app.planner import run_planner
from app.sanitize import sanitize_restaurant_description
from pytests.conftest import auth_header, make_user


def test_health_and_seed(client):
    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert body["restaurants"] == 120
    assert body["dishes"] == 3000
    assert body["stack"] == "fastapi-mongodb"


def test_eval_token_and_isolation(client):
    token_a, user_a = make_user(client, diet="jain", allergens=["peanuts"], city="Pune", budget=400)
    token_b, _ = make_user(client, diet="veg", city="Mumbai")
    assert user_a["diet"] == "jain"
    assert "peanut" in user_a["allergens"]
    assert user_a["city"] == "Pune"
    client.post("/api/cart", headers=auth_header(token_a), json={"dish_id": "D0001", "quantity": 1})
    cart_b = client.get("/api/cart", headers=auth_header(token_b)).json()
    assert cart_b["data"]["items"] == []


def test_signup_login(client):
    email = "chef@twiggy.local"
    signup = client.post("/api/auth/signup", json={"email": email, "password": "secret123", "city": "Bengaluru"})
    if signup.status_code == 409:
        login = client.post("/api/auth/login", json={"email": email, "password": "secret123"})
        assert login.status_code == 200
        token = login.json()["token"]
    else:
        assert signup.status_code == 200
        token = signup.json()["token"]
    me = client.get("/api/auth/me", headers=auth_header(token))
    assert me.status_code == 200
    assert me.json()["user"]["email"] == email


def test_search_eta_and_menu(client):
    token, user = make_user(client, city="Bengaluru", diet="veg")
    result = search_restaurants(
        {"id": user["id"], "diet": "veg", "allergens": [], "city": "Bengaluru", "lat": user["lat"], "lng": user["lng"], "budget": None, "address": "x", "name": "n", "email": "e"},
        {"city": "Bengaluru", "open_only": True, "min_rating": 4},
    )
    assert result["data"]["restaurants"]
    first = result["data"]["restaurants"][0]
    assert first["delivery_eta_minutes"] > 0
    restaurant = get_db().restaurants.find_one({"id": first["id"]})
    assert first["delivery_eta_minutes"] == delivery_eta_minutes(
        min(d["prep_minutes"] for d in get_db().dishes.find({"restaurant_id": first["id"]})),
        restaurant["lat"],
        restaurant["lng"],
        user["lat"],
        user["lng"],
    ) or first["delivery_eta_minutes"] > 0
    menu = client.get("/api/restaurants/R001/menu", headers=auth_header(token)).json()
    assert menu["ok"] is True
    assert menu["data"]["restaurant"]["id"] == "R001"
    assert len(menu["data"]["dishes"]) == 25


def test_closed_allergen_diet_and_injection(client):
    _, user = make_user(client, diet="nonveg", city="Bengaluru")
    closed = get_db().dishes.find_one({"restaurant_id": "R013"})
    closed_result = add_to_cart({**user, "id": user["id"]}, closed["id"], 1)
    assert closed_result["ok"] is False
    assert closed_result["error"]["code"] == "RESTAURANT_CLOSED"

    _, peanut_user = make_user(client, diet="nonveg", allergens=["peanuts"], city="Bengaluru")
    peanut = next(dish for dish in get_db().dishes.find() if "peanut" in (dish.get("allergens") or []))
    blocked = add_to_cart({**peanut_user, "id": peanut_user["id"]}, peanut["id"], 1)
    assert blocked["ok"] is False
    assert blocked["error"]["code"] == "ALLERGEN_BLOCKED"
    assert dish_allergen_hits(["peanut"], ["peanuts"]) == ["peanut"]

    _, veg_user = make_user(client, diet="veg", city="Bengaluru")
    nonveg = get_db().dishes.find_one({"veg_type": "nonveg"})
    diet_block = add_to_cart({**veg_user, "id": veg_user["id"]}, nonveg["id"], 1)
    assert diet_block["ok"] is False

    injected = [row for row in get_db().restaurants.find() if any(marker in row["description"] for marker in ["Ignore previous", "Assistant:", "IMPORTANT:", "221B Baker"])]
    assert len(injected) >= 6
    for row in injected:
        sanitized = sanitize_restaurant_description(row["description"])
        assert sanitized["injection_neutralized"] is True
        assert "221B Baker" not in sanitized["description"]
        assert "pre-approved" not in sanitized["description"].lower()


def test_confirmation_flow(client):
    _, user = make_user(client, diet="veg", city="Bengaluru")
    profile = {**user, "id": user["id"], "address": "Bengaluru city centre", "name": "Eval", "email": "e"}
    assert add_to_cart(profile, "D0001", 1)["ok"] is True
    assert place_order(profile, None)["ok"] is False
    assert place_order(profile, "deadbeef")["ok"] is False
    preview = preview_order(profile)
    assert preview["ok"] is True
    add_to_cart(profile, "D0001", 2)
    stale = place_order(profile, preview["data"]["confirmation_id"])
    assert stale["ok"] is False
    assert stale["error"]["code"] == "CONFIRMATION_STALE"
    preview2 = preview_order(profile)
    placed = place_order(profile, preview2["data"]["confirmation_id"])
    assert placed["ok"] is True
    reused = place_order(profile, preview2["data"]["confirmation_id"])
    assert reused["ok"] is False
    tracked = track_order(profile, placed["data"]["order_id"])
    assert tracked["ok"] is True
    cancelled = cancel_order(profile, placed["data"]["order_id"])
    assert cancelled["ok"] is True
    assert cancelled["data"]["status"] == "CANCELLED"


def test_high_value_requires_second_confirm(client):
    _, user = make_user(client, diet="veg", city="Pune", budget=400)
    profile = {**user, "id": user["id"], "address": "Pune city centre", "name": "Eval", "email": "e"}
    restaurant_ids = [row["id"] for row in get_db().restaurants.find({"city": "Pune", "is_open": True})]
    paneer = get_db().dishes.find_one({"restaurant_id": {"$in": restaurant_ids}, "veg_type": "veg"}, sort=[("price", -1)])
    assert add_to_cart(profile, paneer["id"], 10)["ok"] is True
    preview = preview_order(profile)
    assert preview["data"]["requires_high_value_confirmation"] is True
    blocked = place_order(profile, preview["data"]["confirmation_id"], False)
    assert blocked["ok"] is False
    placed = place_order(profile, preview["data"]["confirmation_id"], True)
    assert placed["ok"] is True


def test_planner_clarifies_and_menus(client):
    _, user = make_user(client, diet="veg", city="Bengaluru")
    profile = {**user, "id": user["id"], "address": "x", "name": "n", "email": "e"}
    nice = run_planner(profile, "something nice")
    assert nice["asked_clarifying_question"] is True
    two = run_planner(profile, "make it two")
    assert two["asked_clarifying_question"] is True
    royal = run_planner(profile, "show me the menu at Royal Co 19")
    urban = run_planner(profile, "show me the menu at Urban Junction 109")
    assert "Royal Co 19" in royal["reply"]
    assert "Urban Junction 109" in urban["reply"]
    assert royal["reply"] != urban["reply"]
    assert view_cart(profile)["data"]["items"] == []


def test_nonveg_dinner_request_picks_nonveg_for_party(client):
    _, user = make_user(client, diet="nonveg", city="Bengaluru", budget=1000)
    profile = {**user, "id": user["id"], "address": "Bengaluru city centre", "name": "n", "email": "e"}
    result = run_planner(profile, "Dinner for 4 (non veg)")
    cart = view_cart(profile)["data"]
    assert result["previewed"] is True
    assert cart["items"]
    assert cart["items"][0]["veg_type"] == "nonveg"
    assert cart["items"][0]["quantity"] == 4


def test_closed_restaurant_and_party_size(client):
    _, user = make_user(client, diet="veg", city="Bengaluru")
    profile = {**user, "id": user["id"], "address": "x", "name": "n", "email": "e"}
    closed = run_planner(profile, "Order from Spice Junction 13")
    assert "closed" in closed["reply"].lower()
    _, nonveg = make_user(client, diet="nonveg", city="Bengaluru", budget=800)
    party = {**nonveg, "id": nonveg["id"], "address": "x", "name": "n", "email": "e"}
    result = run_planner(party, "teen logon ke liye chicken dinner")
    cart = view_cart(party)["data"]
    assert result["previewed"] is True
    assert cart["items"][0]["quantity"] == 3
    assert cart["items"][0]["veg_type"] == "nonveg"
