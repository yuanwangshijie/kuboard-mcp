import type { Config } from "./config.js";
import { loadConfig } from "./config.js";
import { apiPath } from "./k8s.js";
import { Registry } from "./registry.js";
import { errorMessage } from "./util.js";

function line(label: string, value: string): void {
  console.log(`  ${label}: ${value}`);
}

async function checkCluster(
  cfg: Config,
  registry: Registry,
  kuboard: string,
  cluster: string,
): Promise<boolean> {
  const client = registry.clientOf(kuboard);
  let ok = true;

  try {
    const namespaces = await client.api<any>(apiPath(cluster, "namespaces"));
    const names: string[] = (namespaces.items ?? []).map((item: any) => item.metadata?.name);
    line("命名空间", `${names.length} 个 ${names.slice(0, 8).join(", ")}${names.length > 8 ? " ..." : ""}`);
  } catch (error) {
    ok = false;
    line("命名空间", `✗ ${errorMessage(error)}`);
  }

  try {
    const pods = await client.api<any>(apiPath(cluster, "pods", { namespace: "default" }) + "?limit=10");
    const items: any[] = pods.items ?? [];
    line("default Pod", `${items.length} 个（${items.slice(0, 3).map((p) => p.metadata?.name).join(", ") || "无"}）`);
  } catch (error) {
    ok = false;
    line("default Pod", `✗ ${errorMessage(error)}`);
  }

  try {
    const metrics = await client.api<any>(
      `/k8s-api/${encodeURIComponent(cluster)}/apis/metrics.k8s.io/v1beta1/nodes`,
    );
    line("metrics", `${(metrics.items ?? []).length} 个节点`);
  } catch {
    line("metrics", "不可用（k8s_top 会失败，其余不受影响）");
  }

  return ok;
}

export async function runDoctor(): Promise<void> {
  console.log("== Kuboard MCP 自检 ==\n");

  let cfg: Config;
  try {
    cfg = loadConfig();
  } catch (error) {
    console.log(`✗ 配置错误：${errorMessage(error)}`);
    process.exitCode = 1;
    return;
  }

  const registry = new Registry(cfg);
  const list = registry.list();
  line("Kuboard 实例", `${list.length} 个`);
  line("默认集群", cfg.defaultCluster ?? "(取第一个)");
  line("写操作", cfg.allowWrite ? "开启" : "关闭");
  console.log("");

  let allOk = true;
  for (const item of list) {
    console.log(`[${item.name}] ${item.url}`);
    const client = registry.clientOf(item.name);
    const started = Date.now();
    try {
      await client.login();
      line("登录", `✓ ${Date.now() - started}ms`);
    } catch (error) {
      line("登录", `✗ ${errorMessage(error)}`);
      allOk = false;
      console.log("");
      continue;
    }

    if (item.clusters.length === 0) {
      line("集群", "未配置 clusters，不限制访问范围，可显式传 cluster");
    }
    for (const cluster of item.clusters) {
      if (item.clusters.length > 1) console.log(`  -- 集群 ${cluster}`);
      const ok = await checkCluster(cfg, registry, item.name, cluster);
      if (!ok) allOk = false;
    }
    console.log("");
  }

  if (allOk) {
    console.log("自检通过，可以接入 MCP 客户端。");
  } else {
    console.log("自检未完全通过，请按上面的 ✗ 项排查。");
    process.exitCode = 1;
  }
}
