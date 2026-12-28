from __future__ import annotations

import os
import time
from pathlib import Path

import httpx

BLOB_PATH = "twiggy.db"


class BlobConflict(RuntimeError):
    pass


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


def download_sqlite(path: Path) -> str | None:
    if not blob_enabled():
        return None
    last_error: Exception | None = None
    for attempt in range(5):
        try:
            response = httpx.get(
                f"{_blob_url()}?cache=0",
                headers={"Authorization": f"Bearer {_token()}"},
                timeout=20.0,
            )
            if response.status_code == 404:
                return None
            if response.status_code in {429, 500, 502, 503, 504}:
                raise httpx.HTTPStatusError("blob download retry", request=response.request, response=response)
            response.raise_for_status()
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(response.content)
            etag = response.headers.get("etag")
            if etag and etag.startswith("W/"):
                etag = etag[2:]
            return etag
        except Exception as error:
            last_error = error
            time.sleep(0.2 * (attempt + 1))
    raise RuntimeError(f"Blob download failed: {last_error}")


def upload_sqlite(path: Path, etag: str | None = None) -> str | None:
    if not blob_enabled() or not path.exists():
        return etag
    headers = {
        "Authorization": f"Bearer {_token()}",
        "x-api-version": "13",
        "x-vercel-blob-access": "private",
        "x-add-random-suffix": "0",
        "x-allow-overwrite": "1",
        "x-content-type": "application/octet-stream",
        "x-cache-control-max-age": "60",
    }
    if etag:
        headers["x-if-match"] = etag
    last_error: Exception | None = None
    for attempt in range(5):
        try:
            response = httpx.put(
                "https://vercel.com/api/blob",
                params={"pathname": BLOB_PATH},
                headers=headers,
                content=path.read_bytes(),
                timeout=30.0,
            )
            if response.status_code in {409, 412}:
                raise BlobConflict("Blob was updated by another request")
            if response.status_code in {429, 500, 502, 503, 504}:
                raise httpx.HTTPStatusError("blob upload retry", request=response.request, response=response)
            response.raise_for_status()
            body = response.json() if response.content else {}
            return body.get("etag") or etag
        except BlobConflict:
            raise
        except Exception as error:
            last_error = error
            time.sleep(0.25 * (attempt + 1))
    raise RuntimeError(f"Blob upload failed: {last_error}")
