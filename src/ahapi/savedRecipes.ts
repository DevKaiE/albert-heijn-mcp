import { type AhClient, checkMutation, type MutationResult } from "./client.ts";

// The member's saved recipes ("Mijn Favorieten" and their own), and writing the weekplanner.

/** A collection of saved recipes. */
export interface RecipeCollection {
  id: number;
  name: string;
  isDefault: boolean;
  /** Every saved recipe, by id and AH's type: "A" for Allerhande, "O" for the member's own. */
  list: { id: number; type?: string | null }[];
  /** Their details. */
  recipes: ({ id: number; title: string; slug?: string | null } | null)[];
}

export async function getRecipeCollections(c: AhClient): Promise<RecipeCollection[]> {
  const query = `query RecipeCollections {
  recipeCollectionCategories { id name isDefault list { id type } recipes { id title slug } }
}`;
  const data = await c.graphql<{ recipeCollectionCategories: RecipeCollection[] | null }>(query);
  return data.recipeCollectionCategories ?? [];
}

/** Saves an Allerhande recipe in the collection with this name, creating it if needed. */
export async function saveRecipe(c: AhClient, recipeId: number, collection: string): Promise<void> {
  const collections = await getRecipeCollections(c);
  let id = collections.find((x) => x.name.toLowerCase() === collection.toLowerCase())?.id;
  if (id === undefined) {
    const mutation = `mutation CreateRecipeCollection($name: String!) {
  recipeCollectionCreateCategoryV2(name: $name) { status errorMessage result { id } }
}`;
    const data = await c.graphql<{ recipeCollectionCreateCategoryV2: MutationResult & { result?: { id: number } | null } }>(mutation, {
      name: collection,
    });
    checkMutation(data.recipeCollectionCreateCategoryV2);
    id = data.recipeCollectionCreateCategoryV2.result?.id;
    if (id === undefined) throw new Error("AH created the recipe collection but returned no id");
  }
  const current = collections.filter((x) => x.list.some((r) => r.id === recipeId)).map((x) => x.id);
  await setCollections(c, recipeId, [...new Set([...current, id])]);
}

/** Puts a saved recipe in these collections and takes it out of the others. */
async function setCollections(c: AhClient, recipeId: number, categoryIds: number[]): Promise<void> {
  const mutation = `mutation SaveRecipe($recipeId: Int!, $categoryIds: [Int!]!) {
  recipeCollectionAssignRecipeToCategories(recipeId: $recipeId, categoryIds: $categoryIds) { status errorMessage }
}`;
  const data = await c.graphql<{ recipeCollectionAssignRecipeToCategories: MutationResult }>(mutation, { recipeId, categoryIds });
  checkMutation(data.recipeCollectionAssignRecipeToCategories);
}

/** A recipe the member added themselves. */
export interface OwnRecipe {
  id: number;
  title: string;
  description?: string | null;
  ingredients?: ({ text?: string | null } | null)[] | null;
  preparation?: { steps?: string[] | null } | null;
  time?: { cook?: number | null } | null;
}

const OWN_RECIPE_FIELDS = "id title description ingredients { text } preparation { steps } time { cook }";

export async function getOwnRecipe(c: AhClient, id: number): Promise<OwnRecipe | undefined> {
  const query = `query OwnRecipe($id: Int!) { recipeMemberRecipe(id: $id) { ${OWN_RECIPE_FIELDS} } }`;
  const data = await c.graphql<{ recipeMemberRecipe: OwnRecipe | null }>(query, { id });
  return data.recipeMemberRecipe ?? undefined;
}

/** Adds a recipe of the member's own; returns its id. */
export async function createOwnRecipe(
  c: AhClient,
  recipe: { title: string; description: string; ingredients: string[]; preparationSteps: string[]; cookTime?: number },
): Promise<number> {
  const mutation = `mutation SaveOwnRecipe($recipe: MemberRecipeInput!) {
  recipeSaveMemberRecipe(memberRecipe: $recipe) { status errorMessage result { id } }
}`;
  const data = await c.graphql<{ recipeSaveMemberRecipe: MutationResult & { result?: { id: number } | null } }>(mutation, { recipe });
  checkMutation(data.recipeSaveMemberRecipe);
  const id = data.recipeSaveMemberRecipe.result?.id;
  if (!id) throw new Error("AH saved the recipe but returned no id");
  return id;
}

export async function deleteOwnRecipe(c: AhClient, id: number): Promise<void> {
  // AH leaves a deleted recipe in its collections, as an empty entry.
  await setCollections(c, id, []);
  const mutation = `mutation DeleteOwnRecipe($id: Int!) { recipeDeleteMemberRecipe(id: $id) { status errorMessage } }`;
  const data = await c.graphql<{ recipeDeleteMemberRecipe: MutationResult }>(mutation, { id });
  checkMutation(data.recipeDeleteMemberRecipe);
}

/** A weekplanner entry as AH takes it; those already planned have an id. */
export interface PlannerEntry {
  id?: number;
  type: string;
  recipeId?: number;
  recipeTitle?: string;
  productId?: number;
  text?: string;
}

/**
 * Changes days of the weekplanner: edit gets a day's entries and returns the new ones. AH takes a whole
 * day at a time, so this throws, changing nothing, unless everything already planned could be read.
 */
export async function editMealPlan(c: AhClient, dates: string[], edit: (date: string, entries: PlannerEntry[]) => PlannerEntry[]): Promise<void> {
  const query = `query MealPlanEntries {
  recipeWeekPlannerOverview {
    days {
      date
      items {
        id
        type
        ... on WeekPlannerRecipeItem { recipeId recipeTitle }
        ... on WeekPlannerMemberRecipeItem { recipeId recipeTitle }
        ... on WeekPlannerNoteItem { text }
        ... on WeekPlannerProductItem { productId }
      }
    }
  }
}`;
  // graphql throws on any partial error, so nothing planned can go missing unnoticed.
  const data = await c.graphql<{ recipeWeekPlannerOverview: { days: { date: string; items: PlannerEntry[] | null }[] } | null }>(query);
  const planned = new Map((data.recipeWeekPlannerOverview?.days ?? []).map((d) => [d.date, d.items ?? []]));
  const days = [...new Set(dates)].map((date) => {
    const entries = planned.get(date);
    if (!entries) throw new Error(`AH's meal plan has no day ${date}; it runs ${[...planned.keys()].join(", ") || "for no days at all"}`);
    for (const e of entries) {
      if (!e || !["RECIPE", "MEMBER_RECIPE", "NOTE", "PRODUCT"].includes(e.type)) {
        throw new Error(`${date} has an entry this server can't keep; change that day in the AH app`);
      }
    }
    return { date, items: edit(date, entries) };
  });
  const mutation = `mutation UpdateMealPlan($input: UpdateRecipeWeekPlannerInput!) {
  recipeUpdateWeekPlannerItems(updateRecipeWeekPlannerInput: $input) { status errorMessage }
}`;
  const result = await c.graphql<{ recipeUpdateWeekPlannerItems: MutationResult }>(mutation, { input: { days } });
  checkMutation(result.recipeUpdateWeekPlannerItems);
}
