import process from "node:process";

export type KuboardEntry = {
  name: string;
  url: string;
  username?: string;
  password?: string;
  token?: string;
  clusters?: string[];
};

export type Config = {
  kuboard: KuboardEntry[];
  defaultCluster?: string;
  allowWrite: boolean;
  allowSecretRead: boolean;
  maxListItems: number;
  maxLogLines: number;
  timeoutMs: number;
};

// 环境变量名大小写不敏感，兼容 Linux 上写小写的情况
function env(key: string): string | undefined {
  const direct = process.env[key] ?? process.env[key.toUpperCase()];
  if (direct !== undefined && direct.trim() !== "") return direct.trim();

  const target = key.toUpperCase();
  for (const [name, value] of Object.entries(process.env)) {
    if (name.toUpperCase() !== target || value === undefined) continue;
    const trimmed = value.trim();
    if (trimmed !== "") return trimmed;
  }
  return undefined;
}

function num(key: string, fallback: number): number {
  const value = env(key);
  const parsed = value === undefined ? NaN : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(key: string, fallback = false): boolean {
  const value = env(key)?.toLowerCase();
  if (value === undefined) return fallback;
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

function normalizeUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

function clustersFrom(value?: string): string[] | undefined {
  if (!value) return undefined;
  const list = value.split(",").map((item) => item.trim()).filter(Boolean);
  return list.length > 0 ? list : undefined;
}

// KUBOARD_<名称>_URL / _USERNAME / _PASSWORD / _TOKEN / _CLUSTERS
const KEY_SUFFIXES = ["_URL", "_USERNAME", "_PASSWORD", "_TOKEN", "_CLUSTERS"];
const ENV_PREFIX = "KUBOARD_";

function toName(raw: string): string {
  return /^\d+$/.test(raw) ? `kuboard${raw}` : raw.toLowerCase();
}

function namedFromEnv(): KuboardEntry[] {
  const rawNames = new Set<string>();
  for (const key of Object.keys(process.env)) {
    const upperKey = key.toUpperCase();
    if (!upperKey.startsWith(ENV_PREFIX)) continue;
    const rest = upperKey.slice(ENV_PREFIX.length);
    const suffix = KEY_SUFFIXES.find((item) => rest.endsWith(item));
    if (!suffix) continue;
    const raw = rest.slice(0, -suffix.length);
    if (raw) rawNames.add(raw);
  }

  return [...rawNames].sort().map((raw) => {
    const url = env(`${ENV_PREFIX}${raw}_URL`);
    if (!url) {
      throw new Error(`KUBOARD_${raw}_* 缺少 KUBOARD_${raw}_URL`);
    }
    return {
      name: toName(raw),
      url: normalizeUrl(url),
      username: env(`${ENV_PREFIX}${raw}_USERNAME`),
      password: env(`${ENV_PREFIX}${raw}_PASSWORD`),
      token: env(`${ENV_PREFIX}${raw}_TOKEN`),
      clusters: clustersFrom(env(`${ENV_PREFIX}${raw}_CLUSTERS`)),
    };
  });
}

function singleFromEnv(): KuboardEntry | undefined {
  const url = env("KUBOARD_URL");
  if (!url) return undefined;
  return {
    name: env("KUBOARD_NAME") ?? "default",
    url: normalizeUrl(url),
    username: env("KUBOARD_USERNAME"),
    password: env("KUBOARD_PASSWORD"),
    token: env("KUBOARD_TOKEN"),
    clusters: clustersFrom(env("KUBOARD_CLUSTER")),
  };
}

function assertValid(entries: KuboardEntry[]): void {
  const names = new Set<string>();
  for (const entry of entries) {
    if (names.has(entry.name)) throw new Error(`Kuboard 实例名重复：${entry.name}`);
    names.add(entry.name);
    if (!entry.token && (!entry.username || !entry.password)) {
      throw new Error(`Kuboard "${entry.name}" 缺少凭据：需要用户名 + 密码，或 token`);
    }
  }
}

export function loadConfig(): Config {
  let entries = namedFromEnv();

  if (entries.length === 0) {
    const single = singleFromEnv();
    if (!single) {
      throw new Error(
        "缺少配置：按 KUBOARD_<名称>_URL / _USERNAME / _PASSWORD / _CLUSTERS 设置，如 KUBOARD_TEST_URL",
      );
    }
    entries = [single];
  }

  assertValid(entries);

  const first = entries[0];
  const defaultCluster =
    env("KUBOARD_CLUSTER") ??
    (first?.clusters?.[0] ? `${first.name}/${first.clusters[0]}` : undefined);

  return {
    kuboard: entries,
    defaultCluster,
    allowWrite: bool("MCP_ALLOW_WRITE"),
    allowSecretRead: bool("MCP_ALLOW_SECRET_READ"),
    maxListItems: num("MCP_MAX_LIST_ITEMS", 50),
    maxLogLines: num("MCP_MAX_LOG_LINES", 200),
    timeoutMs: num("MCP_TIMEOUT_MS", 20000),
  };
}
