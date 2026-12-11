import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { editMealPlan } from "../src/ahapi/savedRecipes.ts";
import type { AhClient } from "../src/ahapi/client.ts";
import { loadProfile, updateProfile } from "../src/profile.ts";

test("food profile facts are added, replaced and never half-applied", async () => {
  delete process.env.UPSTASH_REDIS_REST_URL;
  const path = join(await mkdtemp(join(tmpdir(), "ah-test-")), "food-profile.txt");
  assert.deepEqual(await loadProfile(path), []);
  await updateProfile(path, ["Loves: steak", "Loves:  steak\n", "Weight: 80 kg"], [], 3);
  assert.deepEqual(await loadProfile(path), ["Loves: steak", "Weight: 80 kg"]);
  await updateProfile(path, ["Weight: 79 kg"], ["Weight: 80 kg"], 3);
  await assert.rejects(updateProfile(path, ["x"], ["not there"], 3), /not in the food profile/);
  await assert.rejects(updateProfile(path, ["x", "y"], [], 3), /at most 3/);
  assert.deepEqual(await loadProfile(path), ["Loves: steak", "Weight: 79 kg"]);
});

test("editing the meal plan keeps what is planned, or refuses", async () => {
  const sent: unknown[] = [];
  const client = (items: unknown[]) =>
    ({
      graphql: async (_q: string, variables?: unknown) => {
        if (!variables) return { recipeWeekPlannerOverview: { days: [{ date: "2026-01-01", items }] } };
        sent.push(variables);
        return { recipeUpdateWeekPlannerItems: { status: "SUCCESS" } };
      },
    }) as unknown as AhClient;
  const add = (_d: string, planned: object[]) => [...planned, { type: "NOTE", text: "sushi" }] as never;
  await editMealPlan(client([{ id: 1, type: "RECIPE", recipeId: 2 }]), ["2026-01-01", "2026-01-01"], add);
  assert.deepEqual(sent, [
    { input: { days: [{ date: "2026-01-01", items: [{ id: 1, type: "RECIPE", recipeId: 2 }, { type: "NOTE", text: "sushi" }] }] } },
  ]);
  await assert.rejects(editMealPlan(client([null]), ["2026-01-01"], add), /can't keep/);
  await assert.rejects(editMealPlan(client([]), ["2026-02-01"], add), /no day 2026-02-01/);
  assert.equal(sent.length, 1);
});
