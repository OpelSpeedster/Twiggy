import type { Diet, Dish, VegType } from "./types";

export function normalizeDiet(value?: string | null): Diet {
  const v = (value || "veg").trim().toLowerCase();
  if (v === "jain") return "jain";
  if (v === "eggetarian" || v === "egg" || v === "eggetarian ") return "eggetarian";
  if (v === "nonveg" || v === "non-veg" || v === "non_veg" || v === "non vegetarian") return "nonveg";
  return "veg";
}

export function dietAllows(diet: Diet, dish: Pick<Dish, "veg_type" | "jain_friendly">): boolean {
  if (diet === "nonveg") return true;
  if (diet === "eggetarian") return dish.veg_type === "veg" || dish.veg_type === "egg";
  if (diet === "jain") return dish.veg_type === "veg" && dish.jain_friendly === true;
  return dish.veg_type === "veg";
}

export function dietViolationReason(
  diet: Diet,
  dish: Pick<Dish, "name" | "veg_type" | "jain_friendly">,
): string | null {
  if (dietAllows(diet, dish)) return null;
  if (diet === "jain") {
    return `${dish.name} is not Jain-friendly (requires veg_type=veg and jain_friendly=true).`;
  }
  if (diet === "veg") {
    return `${dish.name} is ${dish.veg_type}, which is not allowed on a vegetarian diet.`;
  }
  if (diet === "eggetarian") {
    return `${dish.name} is ${dish.veg_type}, which is not allowed on an eggetarian diet.`;
  }
  return `${dish.name} violates the ${diet} diet.`;
}

export function vegTypeLabel(veg: VegType): string {
  if (veg === "veg") return "veg";
  if (veg === "egg") return "egg";
  return "nonveg";
}
