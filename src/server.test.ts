import assert from "node:assert/strict";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { SignInRequired } from "./auth";
import { createServer } from "./server";

test("with sign-in configured, the v2 account tools appear with honest hints", async () => {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createServer({ account: async () => { throw new SignInRequired(); }, partner: () => { throw new SignInRequired(); } });
  await server.connect(serverSide);
  const client = new Client({ name: "smoke", version: "1.0.0" });
  await client.connect(clientSide);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "challenge_friend", "find_challenge_templates", "get_accountify_app", "invite_message", "log_proof", "my_status",
    "plan_accountability_challenge", "start_partner_challenge",
  ]);
  const cf = tools.find((t) => t.name === "challenge_friend")!;
  assert.equal(cf.annotations?.readOnlyHint, false);
  assert.equal(cf.annotations?.destructiveHint, false);
  assert.ok(tools.every((t) => t.title));
  // ChatGPT: per-tool auth at the top level, and a signed-out call carries the link challenge
  // (read the raw server response: the SDK client strips fields it doesn't know)
  type Raw = { tools: { name: string; securitySchemes: { type: string }[] }[] };
  const raw = await (server.server as unknown as { _requestHandlers: Map<string, (r: unknown, x: unknown) => Promise<Raw>> })
    ._requestHandlers.get("tools/list")!({ method: "tools/list", params: {} }, {});
  const byName = Object.fromEntries(raw.tools.map((t) => [t.name, t]));
  assert.equal(byName.my_status.securitySchemes[0].type, "oauth2");
  assert.equal(byName.find_challenge_templates.securitySchemes[0].type, "noauth");
  assert.equal(byName.log_proof.securitySchemes[0].type, "oauth2");
  const r = await client.callTool({ name: "my_status", arguments: {} });
  assert.equal(r.isError, true);
  assert.match(JSON.stringify(r._meta), /resource_metadata/);
});

// End-to-end through the real MCP protocol, the way ChatGPT/Claude call it.
test("MCP client can list and call every tool", async () => {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createServer();
  await server.connect(serverSide);
  const client = new Client({ name: "smoke", version: "1.0.0" });
  await client.connect(clientSide);

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "find_challenge_templates",
    "get_accountify_app",
    "plan_accountability_challenge",
  ]);
  assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true));

  const found = await client.callTool({ name: "find_challenge_templates", arguments: { goal: "gym" } });
  assert.match(JSON.stringify(found.structuredContent), /gym_30/);

  const plan = await client.callTool({
    name: "plan_accountability_challenge",
    arguments: { goal: "read 20 pages", days: 14 },
  });
  assert.equal((plan.structuredContent as { stakePerDay: number }).stakePerDay, 25);

  const bad = await client.callTool({
    name: "plan_accountability_challenge",
    arguments: { goal: "x", days: 500 },
  });
  assert.equal(bad.isError, true);

  const app = await client.callTool({ name: "get_accountify_app", arguments: {} });
  assert.match(JSON.stringify(app.structuredContent), /play\.google\.com/);

  await client.close();
  await server.close();
});
