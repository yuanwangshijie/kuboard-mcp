import { formatMemory } from "./util.js";

export type GVR = { group?: string; version: string; namespaced: boolean };

// 常用资源的内置映射，未命中的走 group/version 显式参数（CRD）
export const RESOURCES: Record<string, GVR> = {
  pods: { version: "v1", namespaced: true },
  services: { version: "v1", namespaced: true },
  endpoints: { version: "v1", namespaced: true },
  configmaps: { version: "v1", namespaced: true },
  secrets: { version: "v1", namespaced: true },
  events: { version: "v1", namespaced: true },
  serviceaccounts: { version: "v1", namespaced: true },
  persistentvolumeclaims: { version: "v1", namespaced: true },
  resourcequotas: { version: "v1", namespaced: true },
  namespaces: { version: "v1", namespaced: false },
  nodes: { version: "v1", namespaced: false },
  persistentvolumes: { version: "v1", namespaced: false },
  deployments: { group: "apps", version: "v1", namespaced: true },
  statefulsets: { group: "apps", version: "v1", namespaced: true },
  daemonsets: { group: "apps", version: "v1", namespaced: true },
  replicasets: { group: "apps", version: "v1", namespaced: true },
  jobs: { group: "batch", version: "v1", namespaced: true },
  cronjobs: { group: "batch", version: "v1", namespaced: true },
  ingresses: { group: "networking.k8s.io", version: "v1", namespaced: true },
  networkpolicies: { group: "networking.k8s.io", version: "v1", namespaced: true },
  storageclasses: { group: "storage.k8s.io", version: "v1", namespaced: false },
  poddisruptionbudgets: { group: "policy", version: "v1", namespaced: true },
  horizontalpodautoscalers: { group: "autoscaling", version: "v2", namespaced: true },
  customresourcedefinitions: { group: "apiextensions.k8s.io", version: "v1", namespaced: false },
  clusterroles: { group: "rbac.authorization.k8s.io", version: "v1", namespaced: false },
  clusterrolebindings: { group: "rbac.authorization.k8s.io", version: "v1", namespaced: false },
  roles: { group: "rbac.authorization.k8s.io", version: "v1", namespaced: true },
  rolebindings: { group: "rbac.authorization.k8s.io", version: "v1", namespaced: true },
};

export type ResourcePathOptions = {
  namespace?: string;
  name?: string;
  allNamespaces?: boolean;
  group?: string;
  version?: string;
  subresource?: string;
};

const RESOURCE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const GROUP_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// 禁止路径段中出现路径穿越、查询/片段注入等字符
function assertPathValue(label: string, value: string): void {
  if (
    !value ||
    value === "." ||
    value === ".." ||
    value.includes("..") ||
    /[/\\?#%\u0000-\u001f]/.test(value)
  ) {
    throw new Error(`非法的 ${label}：${value}`);
  }
}

function assertResource(resource: string): void {
  if (!RESOURCE_RE.test(resource) || resource.includes("..")) {
    throw new Error(`非法的资源类型：${resource}`);
  }
}

function assertGroup(group?: string): void {
  if (group && !GROUP_RE.test(group)) throw new Error(`非法的 API 组：${group}`);
}

function assertVersion(version: string): void {
  if (!VERSION_RE.test(version) || version.includes("..")) {
    throw new Error(`非法的 API 版本：${version}`);
  }
}

export function resolveResource(
  resource: string,
  overrides: { group?: string; version?: string } = {},
): GVR {
  assertResource(resource);
  assertGroup(overrides.group);
  if (overrides.version) assertVersion(overrides.version);
  const built = RESOURCES[resource];
  if (!built && !overrides.version) {
    throw new Error(
      `未知资源类型 "${resource}"。已知类型：${Object.keys(RESOURCES).join(", ")}；自定义资源请同时传 group 和 version。`,
    );
  }
  return {
    group: overrides.group ?? built?.group,
    version: overrides.version ?? built?.version ?? "v1",
    namespaced: built?.namespaced ?? Boolean(overrides.group),
  };
}

export function apiPath(cluster: string, resource: string, opts: ResourcePathOptions = {}): string {
  assertPathValue("cluster", cluster);
  const gvr = resolveResource(resource, { group: opts.group, version: opts.version });
  const prefix = `/k8s-api/${encodeURIComponent(cluster)}`;
  const root = gvr.group
    ? `${prefix}/apis/${encodeURIComponent(gvr.group)}/${encodeURIComponent(gvr.version)}`
    : `${prefix}/api/${encodeURIComponent(gvr.version)}`;

  let path = root;
  if (gvr.namespaced && opts.namespace && !opts.allNamespaces) {
    assertPathValue("namespace", opts.namespace);
    path += `/namespaces/${encodeURIComponent(opts.namespace)}`;
  }
  path += `/${encodeURIComponent(resource)}`;
  if (opts.name) {
    assertPathValue("name", opts.name);
    path += `/${encodeURIComponent(opts.name)}`;
  }
  if (opts.subresource) {
    assertResource(opts.subresource);
    path += `/${encodeURIComponent(opts.subresource)}`;
  }
  return path;
}

export function ageOf(creationTimestamp?: string): string {
  if (!creationTimestamp) return "-";
  const created = new Date(creationTimestamp).getTime();
  if (Number.isNaN(created)) return "-";
  const seconds = Math.max(0, Math.floor((Date.now() - created) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d${hours % 24}h`;
}

function imagesOf(spec: any): string[] {
  const containers = [
    ...(spec?.containers ?? []),
    ...(spec?.initContainers ?? []),
  ];
  const images = containers.map((c: any) => String(c.image ?? "")).filter(Boolean);
  return [...new Set(images)];
}

function podStatus(pod: any): string {
  const status = pod.status ?? {};
  if (status.phase === "Succeeded" || status.phase === "Failed") return status.phase;
  const waiting = (status.containerStatuses ?? []).find((c: any) => c.state?.waiting?.reason);
  if (waiting) return waiting.state.waiting.reason;
  const terminated = (status.containerStatuses ?? []).find((c: any) => c.state?.terminated?.reason);
  if (terminated && !terminated.state.running) return terminated.state.terminated.reason;
  if (status.phase === "Pending") return "Pending";
  return status.phase ?? "Unknown";
}

function readyOf(item: any): string | undefined {
  if (Array.isArray(item.status?.containerStatuses)) {
    const list = item.status.containerStatuses;
    const ready = list.filter((c: any) => c.ready).length;
    return `${ready}/${list.length}`;
  }
  const desired = item.spec?.replicas ?? item.status?.replicas;
  if (desired !== undefined) {
    const ready = item.status?.readyReplicas ?? 0;
    return `${ready}/${desired}`;
  }
  return undefined;
}

function restartsOf(item: any): number | undefined {
  const list = [
    ...(item.status?.containerStatuses ?? []),
    ...(item.status?.initContainerStatuses ?? []),
  ];
  if (list.length === 0) return undefined;
  return list.reduce((sum: number, c: any) => sum + (c.restartCount ?? 0), 0);
}

// 把原始 K8s 对象投影成精简结构，避免把整份 JSON 塞进模型上下文
export function projectObject(resource: string, item: any): Record<string, unknown> {
  const meta = item.metadata ?? {};
  const base: Record<string, unknown> = {
    name: meta.name,
    ...(meta.namespace ? { namespace: meta.namespace } : {}),
    age: ageOf(meta.creationTimestamp),
  };

  if (resource === "pods") {
    return {
      ...base,
      status: podStatus(item),
      ready: readyOf(item),
      restarts: restartsOf(item),
      node: item.spec?.nodeName,
      images: imagesOf(item.spec),
    };
  }

  if (resource === "deployments" || resource === "statefulsets" || resource === "daemonsets" || resource === "replicasets") {
    return {
      ...base,
      ready: readyOf(item),
      updated: item.status?.updatedReplicas ?? undefined,
      available: item.status?.availableReplicas ?? undefined,
      images: imagesOf(item.spec?.template?.spec),
    };
  }

  if (resource === "nodes") {
    const conditions = item.status?.conditions ?? [];
    const ready = conditions.find((c: any) => c.type === "Ready");
    const addresses = item.status?.addresses ?? [];
    const internal = addresses.find((a: any) => a.type === "InternalIP");
    const roles = Object.keys(meta.labels ?? {})
      .filter((k) => k.startsWith("node-role.kubernetes.io/"))
      .map((k) => k.replace("node-role.kubernetes.io/", ""));
    return {
      ...base,
      status: ready?.status === "True" ? "Ready" : "NotReady",
      roles: roles.length > 0 ? roles.join(",") : "worker",
      internalIP: internal?.address,
      version: item.status?.nodeInfo?.kubeletVersion,
      cpu: item.status?.capacity?.cpu,
      memory: formatMemory(item.status?.capacity?.memory),
      unschedulable: item.spec?.unschedulable === true ? true : undefined,
    };
  }

  if (resource === "services") {
    return {
      ...base,
      type: item.spec?.type,
      clusterIP: item.spec?.clusterIP,
      ports: (item.spec?.ports ?? [])
        .map((p: any) => `${p.port}${p.nodePort ? `:${p.nodePort}` : ""}/${p.protocol ?? "TCP"}`)
        .join(","),
      externalIPs: item.spec?.externalIPs,
    };
  }

  if (resource === "ingresses") {
    const rules = item.spec?.rules ?? [];
    return {
      ...base,
      hosts: rules.map((r: any) => r.host).filter(Boolean),
      paths: rules.flatMap((r: any) => r.http?.paths ?? []).map((p: any) => p.path),
      class: item.spec?.ingressClassName,
    };
  }

  if (resource === "secrets" || item.kind === "Secret") {
    return {
      ...base,
      type: item.type,
      keys: Object.keys(item.data ?? {}),
    };
  }

  if (resource === "configmaps") {
    return {
      ...base,
      type: item.type,
      keys: Object.keys(item.data ?? {}),
    };
  }

  if (resource === "persistentvolumeclaims") {
    return {
      ...base,
      status: item.status?.phase,
      capacity: item.status?.capacity?.storage,
      storageClass: item.spec?.storageClassName,
      accessModes: item.spec?.accessModes,
    };
  }

  if (resource === "jobs" || resource === "cronjobs") {
    return {
      ...base,
      schedule: item.spec?.schedule,
      active: item.status?.active,
      succeeded: item.status?.succeeded,
      failed: item.status?.failed,
      lastScheduleTime: item.status?.lastScheduleTime,
    };
  }

  if (resource === "events") {
    return projectEvent(item);
  }

  return base;
}

export function projectEvent(event: any): Record<string, unknown> {
  return {
    type: event.type,
    reason: event.reason,
    object: `${event.involvedObject?.kind ?? ""}/${event.involvedObject?.name ?? ""}`,
    message: String(event.message ?? "").split("\n")[0],
    count: event.count ?? 1,
    lastSeen: event.lastTimestamp ?? event.eventTime ?? event.metadata?.creationTimestamp,
  };
}

export function projectItems(resource: string, items: any[]): Record<string, unknown>[] {
  return items.map((item) => projectObject(resource, item));
}

// Secret 默认脱敏，只回 key 名
export function maskSecret(secret: any): any {
  if (!secret || typeof secret !== "object") return secret;
  const out: any = { ...secret };
  for (const field of ["data", "stringData"]) {
    const value = out[field];
    if (value && typeof value === "object") {
      out[field] = Object.fromEntries(Object.keys(value).map((k) => [k, "<masked>"]));
    }
  }
  const annotations = out.metadata?.annotations;
  const lastAppliedKey = "kubectl.kubernetes.io/last-applied-configuration";
  if (annotations && typeof annotations === "object" && lastAppliedKey in annotations) {
    const next = { ...annotations };
    try {
      const applied = JSON.parse(next[lastAppliedKey]);
      if (applied && typeof applied === "object") {
        for (const field of ["data", "stringData"]) {
          const value = applied[field];
          if (value && typeof value === "object") {
            applied[field] = Object.fromEntries(Object.keys(value).map((k) => [k, "<masked>"]));
          }
        }
        next[lastAppliedKey] = JSON.stringify(applied);
      } else {
        delete next[lastAppliedKey];
      }
    } catch {
      delete next[lastAppliedKey];
    }
    out.metadata = { ...out.metadata, annotations: next };
  }
  return out;
}
