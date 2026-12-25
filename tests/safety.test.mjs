import assert from "node:assert/strict";
import test from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { maskSecret } from "../dist/k8s.js";
import { Registry } from "../dist/registry.js";
import { registerTools } from "../dist/tools/index.js";

function config(clusters) {
  return {
    kuboard: [{ name: "test", url: "http://127.0.0.1:1", clusters }],
    allowWrite: false,
    allowSecretRead: false,
    maxListItems: 50,
    maxLogLines: 200,
    timeoutMs: 1000,
  };
}

test("configured clusters restrict every cluster resolution path", () => {
  const registry = new Registry(config(["dev"]));
  assert.equal(registry.resolve("test/dev").cluster, "dev");
  assert.throws(() => registry.resolve("test/prod"), /允许列表/);
  assert.throws(() => registry.resolve("prod"), /允许列表/);
  assert.equal(new Registry(config(undefined)).resolve("test/prod").cluster, "prod");
});

test("Secret masking also removes data from last-applied annotations", () => {
  const applied = {
    apiVersion: "v1",
    kind: "Secret",
    data: { password: "c2VjcmV0" },
    metadata: { name: "demo" },
  };
  const secret = {
    kind: "Secret",
    data: { password: "c2VjcmV0" },
    metadata: {
      annotations: {
        owner: "ops",
        "kubectl.kubernetes.io/last-applied-configuration": JSON.stringify(applied),
      },
    },
  };
  const masked = maskSecret(secret);
  assert.equal(masked.data.password, "<masked>");
  assert.equal(masked.metadata.annotations.owner, "ops");
  const lastApplied = JSON.parse(masked.metadata.annotations["kubectl.kubernetes.io/last-applied-configuration"]);
  assert.equal(lastApplied.data.password, "<masked>");
});

test("all tool schemas register with the current MCP SDK", () => {
  const server = new McpServer({ name: "test", version: "1.0.0" });
  assert.doesNotThrow(() =>
    registerTools(server, {}, {
      kuboard: [],
      allowWrite: true,
      allowSecretRead: false,
      maxListItems: 50,
      maxLogLines: 200,
      timeoutMs: 1000,
    }),
  );
});
