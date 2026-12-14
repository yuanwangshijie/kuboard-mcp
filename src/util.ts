import type { Config } from "./config.js";

export function text(value: string): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text", text: value }] };
}

export function json(value: unknown): { content: { type: "text"; text: string }[] } {
  return text(JSON.stringify(value, null, 2));
}

export function guardWrite(cfg: Config, action: string): void {
  if (!cfg.allowWrite) {
    throw new Error(`写操作已禁用：${action} 需要设置 MCP_ALLOW_WRITE=true 后才能执行`);
  }
}

export function truncateLines(content: string, maxLines: number): { text: string; truncated: boolean } {
  const lines = content.split(/\r?\n/);
  if (lines.length <= maxLines) return { text: content, truncated: false };
  return { text: lines.slice(-maxLines).join("\n"), truncated: true };
}

// 把 K8s 的纳核/字节量转成人类可读单位
export function formatCpu(value?: string): string {
  if (!value) return "-";
  if (value.endsWith("n")) return `${Math.round(Number(value.slice(0, -1)) / 1e6)}m`;
  if (value.endsWith("u")) return `${Math.round(Number(value.slice(0, -1)) / 1e3)}m`;
  return value;
}

export function formatMemory(value?: string): string {
  if (!value) return "-";
  const matched = /^(\d+)([KMG])i$/.exec(value);
  if (!matched) return value;
  const factor = { K: 1 / 1024, M: 1, G: 1024 }[matched[2] as "K" | "M" | "G"];
  return `${Math.round(Number(matched[1]) * factor)}Mi`;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
