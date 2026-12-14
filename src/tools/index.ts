import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "../config.js";
import type { Registry } from "../registry.js";
import { registerDiagnoseTools } from "./diagnose.js";
import { registerReadTools } from "./read.js";
import { registerWriteTools } from "./write.js";

export function registerTools(server: McpServer, registry: Registry, cfg: Config): void {
  registerReadTools(server, registry, cfg);
  registerDiagnoseTools(server, registry, cfg);
  if (cfg.allowWrite) registerWriteTools(server, registry, cfg);
}
