import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import type { Dish, Restaurant } from "./types";

function dataFile(name: string): string {
  const candidates = [
    path.join(process.cwd(), "data", name),
    path.join(process.cwd(), "..", "data", name),
    path.join("/var/task", "data", name),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) return file;
  }
  return candidates[0]!;
}

export function seedIfNeeded(db: Database.Database) {
  const count = db.prepare("SELECT COUNT(*) AS n FROM restaurants").get() as { n: number };
  if (count.n > 0) return;

  const restaurants = JSON.parse(fs.readFileSync(dataFile("restaurants.json"), "utf8")) as Restaurant[];
  const dishes = JSON.parse(fs.readFileSync(dataFile("dishes.json"), "utf8")) as Dish[];

  const insertRestaurant = db.prepare(`
    INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
    VALUES (@id, @name, @city, @cuisine, @description, @lat, @lng, @rating, @open_hours, @is_open, @price_band)
  `);
  const insertDish = db.prepare(`
    INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
    VALUES (@id, @restaurant_id, @name, @veg_type, @jain_friendly, @spice_level, @allergens, @price, @prep_minutes, @rating)
  `);

  const tx = db.transaction(() => {
    for (const restaurant of restaurants) {
      insertRestaurant.run({
        ...restaurant,
        is_open: restaurant.is_open ? 1 : 0,
      });
    }
    for (const dish of dishes) {
      insertDish.run({
        ...dish,
        jain_friendly: dish.jain_friendly ? 1 : 0,
        allergens: JSON.stringify(dish.allergens || []),
      });
    }
  });
  tx();
}
