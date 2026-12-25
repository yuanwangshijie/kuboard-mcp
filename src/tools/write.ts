import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Config } from "../config.js";
import { apiPath } from "../k8s.js";
import type { Registry } from "../registry.js";
import { errorMessage, guardWrite, json, text } from "../util.js";

const PATCH_HEADERS = { "content-type": "application/merge-patch+json" };
// containers 是数组，strategic merge patch 按 name 合并，避免整体替换容器列表
const STRATEGIC_PATCH_HEADERS = { "content-type": "application/strategic-merge-patch+json" };

const clusterParam = z
  .string()
  .optional()
  .describe("集群标识，可写「kuboard名/集群名」或直接写集群名；省略时使用默认集群");

export function registerWriteTools(server: McpServer, registry: Registry, cfg: Config): void {
  const workloadKind = z.enum(["deployments", "statefulsets"]).describe("工作负载类型");

  server.registerTool(
    "k8s_scale_workload",
    {
      title: "调整工作负载副本数",
      description:
        "修改 Deployment / StatefulSet 的副本数。写操作（可写模式自动允许）。执行前请先向用户说明将要变更的副本数。",
      inputSchema: {
        name: z.string().describe("工作负载名称"),
        replicas: z.number().int().min(0).max(1000).describe("目标副本数"),
        namespace: z.string().default("default"),
        kind: workloadKind.default("deployments"),
        cluster: clusterParam,
      },
      annotations: { destructiveHint: true },
    },
    async ({ name, replicas, namespace, kind, cluster }) => {
      try {
        guardWrite(cfg, "调整副本数");
        const target = registry.resolve(cluster);
        const result = await target.client.api<any>(
          apiPath(target.cluster, kind, { namespace, name }),
          {
            method: "PATCH",
            headers: PATCH_HEADERS,
            body: JSON.stringify({ spec: { replicas } }),
          },
        );
        return json({
          ok: true,
          cluster: target.label,
          namespace,
          resource: `${kind}/${name}`,
          requestedReplicas: replicas,
          currentSpecReplicas: result?.spec?.replicas,
        });
      } catch (error) {
        return text(`调整副本数失败：${errorMessage(error)}`);
      }
    },
  );

  server.registerTool(
    "k8s_restart_workload",
    {
      title: "滚动重启工作负载",
      description:
        "通过更新 Pod 模板注解触发滚动重启（等价 kubectl rollout restart）。写操作（可写模式自动允许）。",
      inputSchema: {
        name: z.string().describe("工作负载名称"),
        namespace: z.string().default("default"),
        kind: workloadKind.default("deployments"),
        cluster: clusterParam,
      },
      annotations: { destructiveHint: true },
    },
    async ({ name, namespace, kind, cluster }) => {
      try {
        guardWrite(cfg, "重启工作负载");
        const target = registry.resolve(cluster);
        const restartedAt = new Date().toISOString();
        await target.client.api(apiPath(target.cluster, kind, { namespace, name }), {
          method: "PATCH",
          headers: PATCH_HEADERS,
          body: JSON.stringify({
            spec: { template: { metadata: { annotations: { "kubectl.kubernetes.io/restartedAt": restartedAt } } } },
          }),
        });
        return json({ ok: true, cluster: target.label, resource: `${kind}/${name}`, namespace, restartedAt });
      } catch (error) {
        return text(`重启失败：${errorMessage(error)}`);
      }
    },
  );

  server.registerTool(
    "k8s_set_image",
    {
      title: "更新容器镜像",
      description:
        "修改工作负载中某个容器的镜像（常用于回滚/升级）。写操作（可写模式自动允许）。" +
        "不确定容器名时先用 k8s_get_resource 查看 spec.containers。",
      inputSchema: {
        name: z.string().describe("工作负载名称"),
        container: z.string().describe("容器名"),
        image: z.string().describe("完整镜像地址，如 registry.local/app:v1.2.3"),
        namespace: z.string().default("default"),
        kind: workloadKind.default("deployments"),
        cluster: clusterParam,
      },
      annotations: { destructiveHint: true },
    },
    async ({ name, container, image, namespace, kind, cluster }) => {
      try {
        guardWrite(cfg, "更新镜像");
        const target = registry.resolve(cluster);
        const resourcePath = apiPath(target.cluster, kind, { namespace, name });
        const workload = await target.client.api<any>(resourcePath);
        const containers = Array.isArray(workload?.spec?.template?.spec?.containers)
          ? workload.spec.template.spec.containers
          : [];
        if (!containers.some((item: any) => item?.name === container)) {
          const names = containers.map((item: any) => String(item?.name ?? "")).filter(Boolean);
          throw new Error(`容器 "${container}" 不存在。现有容器：${names.join(", ") || "无"}`);
        }
        await target.client.api(resourcePath, {
          method: "PATCH",
          headers: STRATEGIC_PATCH_HEADERS,
          body: JSON.stringify({
            metadata: { resourceVersion: workload.metadata?.resourceVersion },
            spec: { template: { spec: { containers: [{ name: container, image }] } } },
          }),
        });
        return json({ ok: true, cluster: target.label, resource: `${kind}/${name}`, namespace, container, image });
      } catch (error) {
        return text(`更新镜像失败：${errorMessage(error)}`);
      }
    },
  );
}
