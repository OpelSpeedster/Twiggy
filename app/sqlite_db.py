from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path
from typing import Any, Iterable

_journal: list[tuple[str, str, Any]] = []
_recording = True


def begin_mutations() -> None:
    _journal.clear()


def take_mutations() -> list[tuple[str, str, Any]]:
    mutations = list(_journal)
    _journal.clear()
    return mutations


def record_upsert(collection: str, doc: dict[str, Any]) -> None:
    if _recording:
        _journal.append(("upsert", collection, dict(doc)))


def record_delete(collection: str, doc_id: str) -> None:
    if _recording:
        _journal.append(("delete", collection, doc_id))


def apply_mutations(db: "SqliteDatabase", mutations: list[tuple[str, str, Any]]) -> None:
    global _recording
    _recording = False
    try:
        for op, collection, payload in mutations:
            if op == "upsert":
                db[collection].update_one({"_id": payload["_id"]}, {"$set": payload}, upsert=True)
            else:
                db[collection].delete_one({"_id": payload})
    finally:
        _recording = True


def _matches(doc: dict[str, Any], query: dict[str, Any] | None) -> bool:
    if not query:
        return True
    for key, expected in query.items():
        actual = doc.get(key)
        if isinstance(expected, dict):
            if "$in" in expected and actual not in expected["$in"]:
                return False
            if "$nin" in expected and actual in expected["$nin"]:
                return False
            continue
        if actual != expected:
            return False
    return True


def _project(doc: dict[str, Any], projection: dict[str, Any] | None) -> dict[str, Any]:
    if not projection:
        return dict(doc)
    include = {key for key, flag in projection.items() if flag and key != "_id"}
    exclude_id = projection.get("_id") == 0
    if include:
        out = {key: doc[key] for key in include if key in doc}
        if not exclude_id and "_id" in doc:
            out["_id"] = doc["_id"]
        return out
    out = dict(doc)
    for key, flag in projection.items():
        if not flag:
            out.pop(key, None)
    return out


def _sort_docs(docs: list[dict[str, Any]], spec: Any) -> list[dict[str, Any]]:
    if not spec:
        return docs
    if isinstance(spec, str):
        pairs = [(spec, 1)]
    elif isinstance(spec, tuple):
        pairs = [spec]
    else:
        pairs = list(spec)
    result = list(docs)
    for key, direction in reversed(pairs):
        result.sort(key=lambda row: (row.get(key) is None, row.get(key)), reverse=direction < 0)
    return result


class Cursor:
    def __init__(self, docs: list[dict[str, Any]]):
        self._docs = docs

    def sort(self, key: Any, direction: int | None = None) -> "Cursor":
        spec = key if direction is None else [(key, direction)]
        self._docs = _sort_docs(self._docs, spec)
        return self

    def __iter__(self):
        return iter(self._docs)


class Collection:
    def __init__(self, db: "SqliteDatabase", name: str):
        self._db = db
        self._name = name

    def _load(self) -> list[dict[str, Any]]:
        rows = self._db.execute("SELECT doc FROM documents WHERE collection = ?", (self._name,))
        return [json.loads(row[0]) for row in rows]

    def find(self, query: dict[str, Any] | None = None, projection: dict[str, Any] | None = None) -> Cursor:
        docs = [_project(doc, projection) for doc in self._load() if _matches(doc, query)]
        return Cursor(docs)

    def find_one(
        self,
        query: dict[str, Any] | None = None,
        projection: dict[str, Any] | None = None,
        sort: Any = None,
    ) -> dict[str, Any] | None:
        cursor = self.find(query, projection)
        if sort:
            cursor = cursor.sort(sort)
        return next(iter(cursor), None)

    def insert_one(self, doc: dict[str, Any]) -> None:
        payload = dict(doc)
        doc_id = str(payload.get("_id") or payload.get("id") or "")
        if not doc_id:
            raise ValueError(f"{self._name} document is missing _id")
        payload["_id"] = doc_id
        self._db.execute(
            "INSERT INTO documents(collection, id, doc) VALUES (?, ?, ?)",
            (self._name, doc_id, json.dumps(payload, default=str)),
        )
        record_upsert(self._name, payload)

    def insert_many(self, docs: Iterable[dict[str, Any]]) -> None:
        rows = []
        payloads = []
        for doc in docs:
            payload = dict(doc)
            doc_id = str(payload.get("_id") or payload.get("id") or "")
            if not doc_id:
                raise ValueError(f"{self._name} document is missing _id")
            payload["_id"] = doc_id
            payloads.append(payload)
            rows.append((self._name, doc_id, json.dumps(payload, default=str)))
        self._db.executemany("INSERT INTO documents(collection, id, doc) VALUES (?, ?, ?)", rows)
        for payload in payloads:
            record_upsert(self._name, payload)

    def update_one(self, query: dict[str, Any], update: dict[str, Any], upsert: bool = False) -> None:
        current = self.find_one(query)
        if current is None:
            if not upsert:
                return
            current = {key: value for key, value in query.items() if not isinstance(value, dict)}
            if "_id" not in current:
                current["_id"] = "|".join(f"{key}={current[key]}" for key in sorted(current))
        next_doc = dict(current)
        for key, value in (update.get("$set") or {}).items():
            next_doc[key] = value
        for key, value in (update.get("$push") or {}).items():
            items = list(next_doc.get(key) or [])
            items.append(value)
            next_doc[key] = items
        doc_id = str(next_doc["_id"])
        self._db.execute(
            "INSERT INTO documents(collection, id, doc) VALUES (?, ?, ?) ON CONFLICT(collection, id) DO UPDATE SET doc = excluded.doc",
            (self._name, doc_id, json.dumps(next_doc, default=str)),
        )
        record_upsert(self._name, next_doc)

    def delete_one(self, query: dict[str, Any]) -> None:
        current = self.find_one(query)
        if current is None:
            return
        self._db.execute("DELETE FROM documents WHERE collection = ? AND id = ?", (self._name, str(current["_id"])))
        record_delete(self._name, str(current["_id"]))

    def delete_many(self, query: dict[str, Any] | None = None) -> None:
        if not query:
            for doc in self._load():
                record_delete(self._name, str(doc["_id"]))
            self._db.execute("DELETE FROM documents WHERE collection = ?", (self._name,))
            return
        for doc in list(self.find(query)):
            self.delete_one({"_id": doc["_id"]})

    def count_documents(self, query: dict[str, Any] | None = None) -> int:
        return sum(1 for _ in self.find(query or {}))

    def estimated_document_count(self) -> int:
        row = self._db.execute("SELECT COUNT(*) FROM documents WHERE collection = ?", (self._name,)).fetchone()
        return int(row[0] if row else 0)

    def create_index(self, *_args: Any, **_kwargs: Any) -> None:
        return None


class SqliteDatabase:
    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.Lock()
        path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(str(path), check_same_thread=False)
        self._conn.execute(
            "CREATE TABLE IF NOT EXISTS documents (collection TEXT NOT NULL, id TEXT NOT NULL, doc TEXT NOT NULL, PRIMARY KEY (collection, id))"
        )
        self._conn.commit()

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> sqlite3.Cursor:
        with self._lock:
            cursor = self._conn.execute(sql, params)
            self._conn.commit()
            return cursor

    def executemany(self, sql: str, rows: list[tuple[Any, ...]]) -> None:
        with self._lock:
            self._conn.executemany(sql, rows)
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def __getattr__(self, name: str) -> Collection:
        if name.startswith("_"):
            raise AttributeError(name)
        return Collection(self, name)

    def __getitem__(self, name: str) -> Collection:
        return Collection(self, name)
