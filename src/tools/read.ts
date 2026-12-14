import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Config } from "../config.js";
import { RESOURCES, apiPath, maskSecret, projectEvent, projectItems, projectObject } from "../k8s.js";
import type { Registry } from "../registry.js";
import { errorMessage, formatCpu, formatMemory, json, text } from "../util.js";

const clusterParam = z
  .string()
  .optional()
  .describe("集群标识，可写「kuboard名/集群名」或直接写集群名；省略时使用默认集群");

function qs(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

export function registerReadTools(server: McpServer, registry: Registry, cfg: Config): void {
  server.registerTool(
    "k8s_list_clusters",
    {
      title: "列出集群",
      description:
        "列出已接入的 Kuboard 实例及其集群。其他工具的 cluster 参数取值为「kuboard名/集群名」，只写集群名也可（唯一时）。",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () =>
      json({
        defaultCluster: cfg.defaultCluster ?? "(未设置，取第一个)",
        usage: "cluster 传「kuboard名/集群名」或集群名",
        kuboard: registry.list(),
      }),
  );

  server.registerTool(
    "k8s_list_namespaces",
    {
      title: "列出命名空间",
      description: "列出集群中的全部命名空间及其状态。做任何其他查询前先用它确认命名空间名称。",
      inputSchema: { cluster: clusterParam },
      annotations: { readOnlyHint: true },
    },
    async ({ cluster }) => {
      try {
        const target = registry.resolve(cluster);
        const data = await target.client.api<any>(apiPath(target.cluster, "namespaces"));
        const items = (data.items ?? [])
          .map((item: any) => ({
            name: item.metadata?.name,
            status: item.status?.phase,
            age: projectObject("namespaces", item).age,
          }))
          .sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)));
        return json({ cluster: target.label, count: items.length, items });
      } catch (error) {
        return text(`查询命名空间失败：${errorMessage(error)}`);
      }
    },
  );

  server.registerTool(
    "k8s_list_resources",
    {
      title: "列出 Kubernetes 资源",
      description:
        "按资源类型列出对象，返回精简字段（name/status/ready/restarts/age 等），不是完整 JSON。省略 namespace 时查询所有命名空间。" +
        "常用 resource：pods, deployments, statefulsets, daemonsets, services, ingresses, configmaps, secrets, nodes, jobs, cronjobs, persistentvolumeclaims, events。",
      inputSchema: {
        resource: z.string().describe("资源类型复数名，如 pods / deployments"),
        cluster: clusterParam,
        namespace: z.string().optional().describe("命名空间，省略表示所有命名空间"),
        labelSelector: z.string().optional().describe("标签选择器，如 app=nginx,tier=web"),
        fieldSelector: z.string().optional().describe("字段选择器，如 spec.nodeName=node1"),
        limit: z.number().int().min(1).max(500).optional().describe("返回条数上限，默认 50"),
        group: z.string().optional().describe("自定义资源的 API 组，如 argoproj.io"),
        version: z.string().optional().describe("自定义资源的版本，如 v1alpha1"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ resource, cluster, namespace, labelSelector, fieldSelector, limit, group, version }) => {
      try {
        const target = registry.resolve(cluster);
        const path =
          apiPath(target.cluster, resource, { namespace, allNamespaces: !namespace, group, version }) +
          qs({ labelSelector, fieldSelector });
        const data = await target.client.api<any>(path);
        const rawItems: any[] = data.items ?? [];
        const max = limit ?? cfg.maxListItems;
        const items = projectItems(resource, rawItems.slice(0, max));
        return json({
          cluster: target.label,
          resource,
          namespace: namespace ?? "(all)",
          total: rawItems.length,
          returned: items.length,
          truncated: rawItems.length > items.length,
          items,
        });
      } catch (error) {
        return text(`查询资源失败：${errorMessage(error)}`);
      }
    },
  );

  server.registerTool(
    "k8s_get_resource",
    {
      title: "获取资源详情",
      description:
        "获取单个对象的完整 JSON（用于查看 YAML 级别的字段、探针、挂载、状态条件等）。Secret 的 data 默认被脱敏为 <masked>。",
      inputSchema: {
        resource: z.string().describe("资源类型复数名"),
        name: z.string().describe("对象名称"),
        cluster: clusterParam,
        namespace: z.string().optional(),
        group: z.string().optional(),
        version: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ resource, name, cluster, namespace, group, version }) => {
      try {
        const target = registry.resolve(cluster);
        const path = apiPath(target.cluster, resource, { namespace, name, group, version });
        const data = await target.client.api<any>(path);
        const value = resource === "secrets" && !cfg.allowSecretRead ? maskSecret(data) : data;
        return json(value);
      } catch (error) {
        return text(`获取资源失败：${errorMessage(error)}`);
      }
    },
  );

  server.registerTool(
    "k8s_pod_logs",
    {
      title: "查看 Pod 日志",
      description:
        "拉取容器日志。排查崩溃循环时把 previous 设为 true 可以拿到上一次容器实例的日志（通常才是真正的报错）。",
      inputSchema: {
        pod: z.string().describe("Pod 名称"),
        namespace: z.string().default("default").describe("命名空间"),
        cluster: clusterParam,
        container: z.string().optional().describe("容器名，省略时取第一个容器"),
        previous: z.boolean().optional().describe("是否读取上一个已终止容器的日志"),
        tailLines: z.number().int().min(1).max(5000).optional().describe("末尾行数，默认 200"),
        sinceSeconds: z.number().int().min(1).optional().describe("只取最近 N 秒的日志"),
        timestamps: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ pod, namespace, cluster, container, previous, tailLines, sinceSeconds, timestamps }) => {
      try {
        const target = registry.resolve(cluster);
        let containerName = container;
        if (!containerName) {
          const detail = await target.client.api<any>(
            apiPath(target.cluster, "pods", { namespace, name: pod }),
          );
          containerName = detail.spec?.containers?.[0]?.name;
        }
        const path =
          apiPath(target.cluster, "pods", { namespace, name: pod, subresource: "log" }) +
          qs({
            container: containerName,
            previous: previous ? "true" : undefined,
            tailLines: String(tailLines ?? cfg.maxLogLines),
            sinceSeconds: sinceSeconds ? String(sinceSeconds) : undefined,
            timestamps: timestamps ? "true" : undefined,
          });
        const raw = await target.client.api<string>(path);
        const body = typeof raw === "string" ? raw : JSON.stringify(raw);
        if (!body.trim()) {
          return text(`Pod ${namespace}/${pod} 容器 ${containerName} 暂无日志输出。`);
        }
        return text(`# ${target.label} ${namespace}/${pod} [${containerName}]${previous ? " (previous)" : ""}\n${body}`);
      } catch (error) {
        return text(`获取日志失败：${errorMessage(error)}`);
      }
    },
  );

  server.registerTool(
    "k8s_list_events",
    {
      title: "查看事件",
      description:
        "列出事件，按时间倒序。排查对象异常时优先看这里。可按对象名过滤（如某个 Pod 或 Deployment）。",
      inputSchema: {
        namespace: z.string().optional().describe("命名空间，省略表示所有命名空间"),
        cluster: clusterParam,
        name: z.string().optional().describe("只看与该对象相关的事件"),
        kind: z.string().optional().describe("对象类型，如 Pod / Deployment"),
        limit: z.number().int().min(1).max(500).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ namespace, cluster, name, kind, limit }) => {
      try {
        const target = registry.resolve(cluster);
        const fieldSelector = name ? `involvedObject.name=${name}` : undefined;
        const path =
          apiPath(target.cluster, "events", { namespace, allNamespaces: !namespace }) +
          qs({ fieldSelector });
        const data = await target.client.api<any>(path);
        let rawItems: any[] = data.items ?? [];
        if (kind) rawItems = rawItems.filter((item) => item.involvedObject?.kind === kind);
        rawItems.sort((a, b) => {
          const at = new Date(a.lastTimestamp ?? a.metadata?.creationTimestamp ?? 0).getTime();
          const bt = new Date(b.lastTimestamp ?? b.metadata?.creationTimestamp ?? 0).getTime();
          return bt - at;
        });
        const max = limit ?? cfg.maxListItems;
        return json({
          cluster: target.label,
          namespace: namespace ?? "(all)",
          total: rawItems.length,
          returned: Math.min(rawItems.length, max),
          items: rawItems.slice(0, max).map(projectEvent),
        });
      } catch (error) {
        return text(`查询事件失败：${errorMessage(error)}`);
      }
    },
  );

  server.registerTool(
    "k8s_top",
    {
      title: "查看资源用量",
      description: "查询节点或 Pod 的 CPU / 内存实时用量，依赖集群已部署 metrics-server。",
      inputSchema: {
        scope: z.enum(["nodes", "pods"]).describe("nodes 看节点用量，pods 看 Pod 用量"),
        cluster: clusterParam,
        namespace: z.string().optional().describe("scope=pods 时的命名空间，省略表示所有命名空间"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ scope, cluster, namespace }) => {
      try {
        const target = registry.resolve(cluster);
        const prefix = `/k8s-api/${encodeURIComponent(target.cluster)}/apis/metrics.k8s.io/v1beta1`;
        const path =
          scope === "nodes"
            ? `${prefix}/nodes`
            : namespace
              ? `${prefix}/namespaces/${encodeURIComponent(namespace)}/pods`
              : `${prefix}/pods`;
        const data = await target.client.api<any>(path);
        const items = (data.items ?? []).map((item: any) => ({
          name: item.metadata?.name,
          namespace: item.metadata?.namespace,
          cpu: formatCpu(item.usage?.cpu),
          memory: formatMemory(item.usage?.memory),
        }));
        return json({ cluster: target.label, scope, count: items.length, items });
      } catch (error) {
        const message = errorMessage(error);
        const hint = /metrics/i.test(message)
          ? "\n提示：该功能依赖集群内的 metrics-server；若未安装，请改用 k8s_list_resources 查看 requests/limits。"
          : "";
        return text(`查询用量失败：${message}${hint}`);
      }
    },
  );

  server.registerTool(
    "k8s_api_resources",
    {
      title: "列出集群支持的资源类型",
      description: "列出集群内置与自定义资源（含 CRD）的 API 组、版本、是否命名空间级，用于确认 resource 参数该怎么写。",
      inputSchema: { cluster: clusterParam },
      annotations: { readOnlyHint: true },
    },
    async ({ cluster }) => {
      try {
        const target = registry.resolve(cluster);
        const prefix = `/k8s-api/${encodeURIComponent(target.cluster)}`;
        const core = await target.client.api<any>(`${prefix}/api/v1`).catch(() => ({ resources: [] }));
        const groups = await target.client.api<any>(`${prefix}/apis`).catch(() => ({ groups: [] }));

        const builtin = (core.resources ?? [])
          .filter((r: any) => !String(r.name).includes("/"))
          .map((r: any) => ({
            resource: r.name,
            kind: r.kind,
            group: "",
            version: "v1",
            namespaced: r.namespaced,
          }));
        const custom = (groups.groups ?? []).flatMap((group: any) =>
          (group.versions ?? []).flatMap((version: any) =>
            (version.resources ?? [])
              .filter((r: any) => !String(r.name).includes("/"))
              .map((r: any) => ({
                resource: r.name,
                kind: r.kind,
                group: group.name,
                version: version.version,
                namespaced: r.namespaced,
              })),
          ),
        );
        return json({ cluster: target.label, known: Object.keys(RESOURCES), builtin, custom });
      } catch (error) {
        return text(`查询资源类型失败：${errorMessage(error)}`);
      }
    },
  );
}
