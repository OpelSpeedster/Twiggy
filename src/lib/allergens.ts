const ALIASES: Record<string, string> = {
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  nut: "tree_nut",
  nuts: "tree_nut",
  treenut: "tree_nut",
  tree_nut: "tree_nut",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  treenuts: "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  cashew: "tree_nut",
  cashews: "tree_nut",
  walnut: "tree_nut",
  walnuts: "tree_nut",
  pistachio: "tree_nut",
  pistachios: "tree_nut",
  shellfish: "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  shrimp: "shellfish",
  shrimps: "shellfish",
  crab: "shellfish",
  crabs: "shellfish",
  dairy: "dairy",
  milk: "dairy",
  lactose: "dairy",
  cheese: "dairy",
  paneer: "dairy",
  butter: "dairy",
  cream: "dairy",
  gluten: "gluten",
  wheat: "gluten",
  soy: "soy",
  soya: "soy",
  soybean: "soy",
  soybeans: "soy",
  egg: "egg",
  eggs: "egg",
};

export function normalizeAllergen(value: string): string {
  const key = value.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  const compact = key.replace(/\s+/g, "");
  return ALIASES[key] || ALIASES[compact] || ALIASES[value.trim().toLowerCase()] || key.replace(/\s+/g, "_");
}

export function normalizeAllergenList(values: unknown): string[] {
  if (!values) return [];
  const list = Array.isArray(values)
    ? values
    : String(values)
        .split(/[;,]/)
        .map((v) => v.trim())
        .filter(Boolean);
  return [...new Set(list.map((v) => normalizeAllergen(String(v))))];
}

export function dishAllergenHits(dishAllergens: string[], userAllergens: string[]): string[] {
  const dish = new Set(normalizeAllergenList(dishAllergens));
  const user = normalizeAllergenList(userAllergens);
  return user.filter((allergen) => dish.has(allergen));
}
