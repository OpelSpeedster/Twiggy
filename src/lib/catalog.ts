import { getDb } from "./db";
import type { Dish, Restaurant } from "./types";

type Catalog = {
  restaurants: Restaurant[];
  restaurantById: Map<string, Restaurant>;
  dishes: Dish[];
  dishById: Map<string, Dish>;
  dishesByRestaurant: Map<string, Dish[]>;
};

declare global {
  // eslint-disable-next-line no-var
  var __twiggyCatalog: Catalog | undefined;
}

function parseRestaurant(row: Record<string, unknown>): Restaurant {
  return {
    id: String(row.id),
    name: String(row.name),
    city: String(row.city),
    cuisine: String(row.cuisine),
    description: String(row.description),
    lat: Number(row.lat),
    lng: Number(row.lng),
    rating: Number(row.rating),
    open_hours: String(row.open_hours),
    is_open: Boolean(row.is_open),
    price_band: Number(row.price_band),
  };
}

function parseDish(row: Record<string, unknown>): Dish {
  return {
    id: String(row.id),
    restaurant_id: String(row.restaurant_id),
    name: String(row.name),
    veg_type: row.veg_type as Dish["veg_type"],
    jain_friendly: Boolean(row.jain_friendly),
    spice_level: Number(row.spice_level),
    allergens: JSON.parse(String(row.allergens || "[]")),
    price: Number(row.price),
    prep_minutes: Number(row.prep_minutes),
    rating: Number(row.rating),
  };
}

export function getCatalog(): Catalog {
  if (global.__twiggyCatalog) return global.__twiggyCatalog;
  const db = getDb();
  const restaurants = (db.prepare("SELECT * FROM restaurants").all() as Record<string, unknown>[]).map(parseRestaurant);
  const dishes = (db.prepare("SELECT * FROM dishes").all() as Record<string, unknown>[]).map(parseDish);
  const restaurantById = new Map(restaurants.map((restaurant) => [restaurant.id, restaurant]));
  const dishById = new Map(dishes.map((dish) => [dish.id, dish]));
  const dishesByRestaurant = new Map<string, Dish[]>();
  for (const dish of dishes) {
    const list = dishesByRestaurant.get(dish.restaurant_id) || [];
    list.push(dish);
    dishesByRestaurant.set(dish.restaurant_id, list);
  }
  global.__twiggyCatalog = { restaurants, restaurantById, dishes, dishById, dishesByRestaurant };
  return global.__twiggyCatalog;
}

export function clearCatalogCache() {
  global.__twiggyCatalog = undefined;
}
