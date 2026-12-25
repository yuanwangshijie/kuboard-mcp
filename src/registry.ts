import type { Config, KuboardEntry } from "./config.js";
import { KuboardClient } from "./kuboard.js";

export type Target = {
  kuboard: string;
  cluster: string;
  label: string;
  client: KuboardClient;
};

type Entry = { cfg: KuboardEntry; client: KuboardClient };

// 管理多个 Kuboard 实例，并把 cluster 参数解析成 (实例, 集群)
export class Registry {
  private entries: Entry[];

  constructor(private readonly config: Config) {
    this.entries = config.kuboard.map((cfg) => ({
      cfg,
      client: new KuboardClient({
        baseUrl: cfg.url,
        username: cfg.username,
        password: cfg.password,
        token: cfg.token,
        timeoutMs: config.timeoutMs,
      }),
    }));
  }

  private describe(): string {
    return this.entries
      .map((entry) => {
        const clusters = entry.cfg.clusters?.join(",") ?? "未限制";
        return `${entry.cfg.name}(${clusters})`;
      })
      .join("; ");
  }

  private build(entry: Entry, cluster: string): Target {
    if (
      !cluster ||
      cluster === "." ||
      cluster === ".." ||
      cluster.includes("..") ||
      /[/\\?#%\u0000-\u001f]/.test(cluster)
    ) {
      throw new Error(`非法的集群标识 "${cluster}"`);
    }
    if (entry.cfg.clusters?.length && !entry.cfg.clusters.includes(cluster)) {
      throw new Error(
        `集群 "${cluster}" 不在 ${entry.cfg.name} 的允许列表中。已允许：${entry.cfg.clusters.join(", ")}`,
      );
    }
    return {
      kuboard: entry.cfg.name,
      cluster,
      label: `${entry.cfg.name}/${cluster}`,
      client: entry.client,
    };
  }

  list(): { name: string; url: string; clusters: string[] }[] {
    return this.entries.map((entry) => ({
      name: entry.cfg.name,
      url: entry.cfg.url,
      clusters: entry.cfg.clusters ?? [],
    }));
  }

  clientOf(name: string): KuboardClient {
    const entry = this.entries.find((item) => item.cfg.name === name);
    if (!entry) throw new Error(`未知的 kuboard "${name}"。已配置：${this.describe()}`);
    return entry.client;
  }

  // 支持 "kuboard名/集群名"、"集群名"、或省略走默认
  resolve(input?: string): Target {
    const raw = (input ?? this.config.defaultCluster ?? "").trim();

    if (raw.includes("/")) {
      const [name, ...rest] = raw.split("/");
      const cluster = rest.join("/");
      const wanted = /^\d+$/.test(name) ? `kuboard${name}` : name.toLowerCase();
      const entry = this.entries.find((item) => item.cfg.name === wanted);
      if (!entry) {
        throw new Error(`未知的 kuboard "${name}"。已配置：${this.describe()}`);
      }
      return this.build(entry, cluster);
    }

    if (raw) {
      const matched = this.entries.filter((entry) => entry.cfg.clusters?.includes(raw));
      if (matched.length === 1) return this.build(matched[0]!, raw);
      if (matched.length > 1) {
        throw new Error(
          `集群 "${raw}" 同时存在于多个 kuboard 下，请写成「kuboard名/集群名」，例如：${matched.map((e) => `${e.cfg.name}/${raw}`).join(" 或 ")}`,
        );
      }
      if (this.entries.length === 1) {
        return this.build(this.entries[0]!, raw);
      }
      throw new Error(`无法定位集群 "${raw}"，请写成「kuboard名/集群名」。已配置：${this.describe()}`);
    }

    const first = this.entries[0]!;
    const cluster = first.cfg.clusters?.[0];
    if (!cluster) {
      throw new Error(`未指定集群，且 kuboard "${first.cfg.name}" 没有配置 clusters。请传 cluster，如：${first.cfg.name}/集群名`);
    }
    return this.build(first, cluster);
  }
}
