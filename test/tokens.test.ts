import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deleteTokens, loadTokens, saveTokens } from "../src/auth/tokens.ts";

const tokens = { access_token: "a", refresh_token: "r" };

async function roundTrip(path: string) {
  assert.equal(await loadTokens(path), undefined);
  await saveTokens(path, tokens);
  assert.deepEqual(await loadTokens(path), tokens);
  assert.equal(await deleteTokens(path), true);
  assert.equal(await deleteTokens(path), false);
}

test("tokens are stored in the file, or in Upstash when it is set", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "ah-test-")), "tokens.json");
  delete process.env.UPSTASH_REDIS_REST_URL;
  await roundTrip(path);

  const db = new Map<string, string>();
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer secret") return void res.writeHead(401).end();
    let body = "";
    for await (const chunk of req) body += chunk;
    const [cmd, key, value] = JSON.parse(body);
    let result: unknown = "OK";
    if (cmd === "GET") result = db.get(key) ?? null;
    else if (cmd === "SET") db.set(key, value);
    else result = db.delete(key) ? 1 : 0;
    res.end(JSON.stringify({ result }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    process.env.UPSTASH_REDIS_REST_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret";
    await roundTrip(path);
    assert.equal(existsSync(path), false);
    // An unreachable store must not look like being logged out.
    process.env.UPSTASH_REDIS_REST_TOKEN = "wrong";
    await assert.rejects(loadTokens(path), /HTTP 401/);
  } finally {
    server.close();
  }
});
