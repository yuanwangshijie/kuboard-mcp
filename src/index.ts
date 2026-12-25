#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { runDoctor } from "./doctor.js";
import { log } from "./kuboard.js";
import { Registry } from "./registry.js";
import { registerTools } from "./tools/index.js";

const INSTRUCTIONS = [
  "本服务通过 Kuboard v3 的 /k8s-api 代理访问多个 Kubernetes 集群。",
  "cluster 参数可写「kuboard名/集群名」或直接写集群名；不确定时先调用 k8s_list_clusters。",
  "排查顺序建议：k8s_list_namespaces → k8s_list_resources → k8s_diagnose_pod / k8s_diagnose_workload → k8s_list_resources(resource=events)。",
  "权限只有两级：只读（默认，只注册只读工具，Secret 默认脱敏）与可写（MCP_ALLOW_WRITE=true，管理员级别，注册全部写工具并自动允许所有操作）。",
].join("\n");

async function main(): Promise<void> {
  if (process.argv[2] === "doctor") {
    await runDoctor();
    return;
  }

  const cfg = loadConfig();
  const registry = new Registry(cfg);

  const server = new McpServer({ name: "kuboard", version: "0.2.0" }, { instructions: INSTRUCTIONS });
  registerTools(server, registry, cfg);

  await server.connect(new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 16 * 1024 * 1024 }));
  log(
    `ready -> ${cfg.kuboard.map((k) => `${k.name}:${k.url}`).join(", ")} write=${cfg.allowWrite ? "on" : "off"}`,
  );
}

main().catch((error: unknown) => {
  log("启动失败：", error instanceof Error ? error.message : error);
  process.exit(1);
});
