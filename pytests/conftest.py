import os
from pathlib import Path

os.environ["SQLITE_PATH"] = str(Path(__file__).resolve().parent / "twiggy_genie_test.db")
os.environ["TWIGGY_DISABLE_SIMULATOR"] = "1"
os.environ["TWIGGY_FORCE_PLANNER"] = "1"
os.environ.pop("VERCEL", None)

import pytest
from fastapi.testclient import TestClient

from app.db import get_db, init_db, reset_client
from app.main import app


@pytest.fixture(scope="session", autouse=True)
def _db():
    reset_client()
    init_db()
    db = get_db()
    for name in ("users", "tokens", "carts", "confirmations", "orders", "groups", "group_members", "group_items"):
        db[name].delete_many({})
    yield
    reset_client()


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as test_client:
        yield test_client


def auth_header(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def make_user(client: TestClient, **profile):
    payload = {"diet": "veg", "allergens": [], "city": "Bengaluru", **profile}
    res = client.post("/api/eval/token", json=payload)
    assert res.status_code == 200
    body = res.json()
    return body["token"], body["user"]
