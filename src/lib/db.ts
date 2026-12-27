import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { seedIfNeeded } from "./seed";
import { clearCatalogCache } from "./catalog";

declare global {
  // eslint-disable-next-line no-var
  var __twiggyDb: Database.Database | undefined;
}

export function sqlitePath(): string {
  const configured = process.env.SQLITE_PATH?.trim();
  // Vercel’s app directory is read-only. A local SQLITE_PATH such as
  // ./data/twiggy.sqlite cannot be created there, which crashes signup/login.
  if (process.env.VERCEL) {
    if (configured && path.resolve(configured).replace(/\\/g, "/").startsWith("/tmp/")) {
      return path.resolve(configured);
    }
    return "/tmp/twiggy.sqlite";
  }
  if (configured) return path.resolve(configured);
  return path.join(process.cwd(), "data", "twiggy.sqlite");
}

function migrate(db: Database.Database) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      cuisine TEXT NOT NULL,
      description TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      rating REAL NOT NULL,
      open_hours TEXT NOT NULL,
      is_open INTEGER NOT NULL,
      price_band INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dishes (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
      name TEXT NOT NULL,
      veg_type TEXT NOT NULL,
      jain_friendly INTEGER NOT NULL,
      spice_level INTEGER NOT NULL,
      allergens TEXT NOT NULL,
      price INTEGER NOT NULL,
      prep_minutes INTEGER NOT NULL,
      rating REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      diet TEXT NOT NULL,
      allergens TEXT NOT NULL,
      city TEXT NOT NULL,
      budget INTEGER,
      address TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tokens (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL,
      expires_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS carts (
      user_id TEXT PRIMARY KEY REFERENCES users(id),
      restaurant_id TEXT,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cart_items (
      user_id TEXT NOT NULL REFERENCES users(id),
      dish_id TEXT NOT NULL REFERENCES dishes(id),
      quantity INTEGER NOT NULL,
      PRIMARY KEY (user_id, dish_id)
    );

    CREATE TABLE IF NOT EXISTS confirmations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      cart_hash TEXT NOT NULL,
      grand_total INTEGER NOT NULL,
      requires_high_value INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      restaurant_id TEXT NOT NULL,
      status TEXT NOT NULL,
      items_json TEXT NOT NULL,
      subtotal INTEGER NOT NULL,
      delivery_fee INTEGER NOT NULL,
      taxes INTEGER NOT NULL,
      grand_total INTEGER NOT NULL,
      eta_minutes INTEGER NOT NULL,
      address TEXT NOT NULL,
      confirmation_id TEXT NOT NULL,
      high_value_confirmed INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS order_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL REFERENCES orders(id),
      status TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS groups (
      code TEXT PRIMARY KEY,
      host_user_id TEXT NOT NULL REFERENCES users(id),
      restaurant_id TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS group_members (
      code TEXT NOT NULL REFERENCES groups(code),
      user_id TEXT NOT NULL REFERENCES users(id),
      display_name TEXT NOT NULL,
      PRIMARY KEY (code, user_id)
    );

    CREATE TABLE IF NOT EXISTS group_items (
      code TEXT NOT NULL REFERENCES groups(code),
      user_id TEXT NOT NULL,
      dish_id TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      PRIMARY KEY (code, user_id, dish_id)
    );

    CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);
    CREATE INDEX IF NOT EXISTS idx_dishes_name ON dishes(name);
    CREATE INDEX IF NOT EXISTS idx_restaurants_city ON restaurants(city);
    CREATE INDEX IF NOT EXISTS idx_restaurants_city_open ON restaurants(city, is_open);
    CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
    CREATE INDEX IF NOT EXISTS idx_tokens_user ON tokens(user_id);
  `);
}

export function getDb(): Database.Database {
  if (global.__twiggyDb) return global.__twiggyDb;
  const file = sqlitePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  migrate(db);
  seedIfNeeded(db);
  global.__twiggyDb = db;
  return db;
}

export function resetDbForTests() {
  if (global.__twiggyDb) {
    global.__twiggyDb.close();
    global.__twiggyDb = undefined;
  }
  clearCatalogCache();
}
