import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { redis, usesRedis } from "./auth/tokens.ts";

// The user's food profile (likes, dislikes, targets, training days): short facts, one per line.

const REDIS_KEY = "albert-heijn-mcp:food-profile";

/** The facts, oldest first; empty if none are stored. path is the file to use without Redis. */
export async function loadProfile(path: string): Promise<string[]> {
  let data: string | null;
  if (usesRedis()) {
    data = await redis<string | null>("GET", REDIS_KEY);
  } else {
    try {
      data = await readFile(path, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      data = null;
    }
  }
  return (data ?? "").split("\n").filter(Boolean);
}

/**
 * Removes and adds facts; returns the new profile. Throws, changing nothing, if one to remove isn't there.
 * shortcut: no lock, so of two updates at the same moment one is lost; fine for a single user.
 */
export async function updateProfile(path: string, add: string[], remove: string[], maxFacts: number): Promise<string[]> {
  const clean = (facts: string[]) => facts.map((f) => f.replace(/\s+/g, " ").trim()).filter(Boolean);
  const current = await loadProfile(path);
  const removed = new Set(clean(remove));
  const missing = [...removed].filter((f) => !current.includes(f));
  if (missing.length) throw new Error(`not in the food profile: ${missing.join("; ")}. Copy the facts to remove exactly as listed.`);
  const next = [...new Set([...current.filter((f) => !removed.has(f)), ...clean(add)])];
  if (next.length > maxFacts) throw new Error(`the food profile holds at most ${maxFacts} facts; remove or merge some first`);
  const data = next.join("\n");
  if (usesRedis()) {
    await redis("SET", REDIS_KEY, data);
  } else {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, data, { mode: 0o600 });
  }
  return next;
}
