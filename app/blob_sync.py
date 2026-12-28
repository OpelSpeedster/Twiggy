from __future__ import annotations

import os
from pathlib import Path

import httpx

BLOB_PATH = "twiggy.db"


def blob_enabled() -> bool:
    return bool(os.getenv("VERCEL") and os.getenv("BLOB_READ_WRITE_TOKEN"))


def _token() -> str:
    return (os.getenv("BLOB_READ_WRITE_TOKEN") or "").strip()


def _store_id() -> str:
    configured = (os.getenv("BLOB_STORE_ID") or "").strip()
    if configured:
        return configured.removeprefix("store_")
    token = _token()
    parts = token.split("_")
    if len(parts) >= 4 and parts[0] == "vercel" and parts[1] == "blob":
        return parts[3]
    raise RuntimeError("Blob store id is not configured")


def _blob_url() -> str:
    return f"https://{_store_id()}.private.blob.vercel-storage.com/{BLOB_PATH}"


def download_sqlite(path: Path) -> bool:
    if not blob_enabled():
        return False
    response = httpx.get(
        f"{_blob_url()}?cache=0",
        headers={"Authorization": f"Bearer {_token()}"},
        timeout=20.0,
    )
    if response.status_code == 404:
        return False
    response.raise_for_status()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(response.content)
    return True


def upload_sqlite(path: Path) -> None:
    if not blob_enabled() or not path.exists():
        return
    response = httpx.put(
        "https://vercel.com/api/blob",
        params={"pathname": BLOB_PATH},
        headers={
            "Authorization": f"Bearer {_token()}",
            "x-api-version": "13",
            "x-vercel-blob-access": "private",
            "x-add-random-suffix": "0",
            "x-allow-overwrite": "1",
            "x-content-type": "application/octet-stream",
            "x-cache-control-max-age": "60",
        },
        content=path.read_bytes(),
        timeout=30.0,
    )
    response.raise_for_status()
