import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Config } from "../config.js";
import { apiPath, projectEvent, projectObject } from "../k8s.js";
import type { Registry } from "../registry.js";
import { errorMessage, text, truncateLines } from "../util.js";

const clusterParam = z
  .string()
  .optional()
  .describe("集群标识，可写「kuboard名/集群名」或直接写集群名；省略时使用默认集群");

function fmtEvent(event: any): string {
  const item = projectEvent(event);
  return `- [${item.type}] ${item.reason} x${item.count}: ${item.message}`;
}

function podConditionSummary(pod: any): string[] {
  const lines: string[] = [];
  for (const condition of pod.status?.conditions ?? []) {
    lines.push(`- condition ${condition.type}=${condition.status}${condition.reason ? ` (${condition.reason})` : ""}`);
  }
  for (const status of pod.status?.containerStatuses ?? []) {
    const state = status.state ?? {};
    const last = status.lastState ?? {};
    let line = `- container ${status.name}: ready=${status.ready} restarts=${status.restartCount}`;
    if (state.waiting) line += ` waiting=${state.waiting.reason}`;
    if (state.terminated) line += ` terminated=${state.terminated.reason} exitCode=${state.terminated.exitCode}`;
    if (last.terminated) line += ` lastExit=${last.terminated.reason}/${last.terminated.exitCode}`;
    lines.push(line);
  }
  return lines;
}

export function registerDiagnoseTools(server: McpServer, registry: Registry, cfg: Config): void {
  server.registerTool(
    "k8s_diagnose_pod",
    {
      title: "诊断 Pod",
      description:
        "一次调用聚合 Pod 的完整排查素材：状态与容器状态、事件、当前日志尾部、上次崩溃日志。" +
        "遇到 CrashLoopBackOff / ImagePullBackOff / Pending / 探针失败时优先用它，而不是逐个查。",
      inputSchema: {
        pod: z.string().describe("Pod 名称"),
        namespace: z.string().default("default"),
        cluster: clusterParam,
        tailLines: z.number().int().min(10).max(1000).optional().describe("当前日志行数，默认 80"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ pod, namespace, cluster, tailLines }) => {
      try {
        const target = registry.resolve(cluster);
        const client = target.client;
        const tail = tailLines ?? 80;

        const detail = await client.api<any>(apiPath(target.cluster, "pods", { namespace, name: pod }));
        const eventsData = await client
          .api<any>(
            apiPath(target.cluster, "events", { namespace }) +
              `?fieldSelector=involvedObject.name=${encodeURIComponent(pod)}`,
          )
          .catch(() => ({ items: [] }));
        const events: any[] = (eventsData.items ?? []).sort((a: any, b: any) => {
          const at = new Date(a.lastTimestamp ?? 0).getTime();
          const bt = new Date(b.lastTimestamp ?? 0).getTime();
          return bt - at;
        });

        const containers: string[] = (detail.spec?.containers ?? []).map((c: any) => c.name);
        const primary = containers[0];
        const restarts = (detail.status?.containerStatuses ?? []).reduce(
          (sum: number, c: any) => sum + (c.restartCount ?? 0),
          0,
        );

        const sections: string[] = [];
        const summary = projectObject("pods", detail);
        sections.push(
          `## Pod 概况\n- ${target.label} ${namespace}/${pod}\n- phase=${detail.status?.phase} status=${summary.status} ready=${summary.ready} restarts=${restarts}\n- node=${detail.spec?.nodeName ?? "-"}\n- images=${(summary.images as string[] | undefined)?.join(", ") ?? "-"}`,
        );

        const conditions = podConditionSummary(detail);
        if (conditions.length > 0) sections.push(`## 状态条件\n${conditions.join("\n")}`);

        sections.push(
          events.length > 0
            ? `## 事件（最近 ${Math.min(events.length, 15)} 条）\n${events.slice(0, 15).map(fmtEvent).join("\n")}`
            : "## 事件\n（无相关事件）",
        );

        if (primary) {
          const logPath = apiPath(target.cluster, "pods", {
            namespace,
            name: pod,
            subresource: "log",
          });
          const current = await client
            .api<string>(`${logPath}?container=${encodeURIComponent(primary)}&tailLines=${tail}`)
            .catch((error) => `(读取当前日志失败：${errorMessage(error)})`);
          const currentText = truncateLines(String(current), tail);
          sections.push(
            `## 当前日志 (${primary})\n\`\`\`\n${currentText.text.trim() || "(空)"}\n\`\`\`${currentText.truncated ? "\n(已截断，仅保留尾部)" : ""}`,
          );

          if (restarts > 0) {
            const previous = await client
              .api<string>(`${logPath}?container=${encodeURIComponent(primary)}&previous=true&tailLines=${tail}`)
              .catch(() => "");
            if (String(previous).trim()) {
              sections.push(
                `## 上次崩溃日志 (${primary}, previous)\n\`\`\`\n${truncateLines(String(previous), tail).text.trim()}\n\`\`\``,
              );
            }
          }
        }

        if (containers.length > 1) {
          sections.push(`## 其他容器\n${containers.slice(1).map((c) => `- ${c}`).join("\n")}`);
        }

        return text(sections.join("\n\n"));
      } catch (error) {
        return text(`诊断 Pod 失败：${errorMessage(error)}`);
      }
    },
  );

  server.registerTool(
    "k8s_diagnose_workload",
    {
      title: "诊断工作负载",
      description:
        "一次调用聚合工作负载的排查素材：期望/就绪副本、状态条件、所属 Pod 列表（含未就绪原因）、Pod 与工作负载的事件。" +
        "用于副本不齐、滚动更新卡住、Pod 反复重启等场景。",
      inputSchema: {
        name: z.string().describe("工作负载名称"),
        namespace: z.string().default("default"),
        kind: z.enum(["deployments", "statefulsets", "daemonsets"]).default("deployments"),
        cluster: clusterParam,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ name, namespace, kind, cluster }) => {
      try {
        const target = registry.resolve(cluster);
        const client = target.client;

        const workload = await client.api<any>(apiPath(target.cluster, kind, { namespace, name }));
        const summary = projectObject(kind, workload);
        const labels = workload.spec?.selector?.matchLabels ?? {};
        const labelSelector = Object.entries(labels)
          .map(([key, value]) => `${key}=${value}`)
          .join(",");

        const podsData = await client
          .api<any>(
            apiPath(target.cluster, "pods", { namespace }) +
              (labelSelector ? `?labelSelector=${encodeURIComponent(labelSelector)}` : ""),
          )
          .catch(() => ({ items: [] }));
        const pods: any[] = podsData.items ?? [];

        const eventsData = await client
          .api<any>(
            apiPath(target.cluster, "events", { namespace }) +
              `?fieldSelector=involvedObject.name=${encodeURIComponent(name)}`,
          )
          .catch(() => ({ items: [] }));
        const events: any[] = eventsData.items ?? [];

        const sections: string[] = [];
        sections.push(
          `## ${target.label} ${kind}/${name}\n- namespace=${namespace}\n- ready=${summary.ready} updated=${summary.updated ?? "-"} available=${summary.available ?? "-"}\n- images=${(summary.images as string[] | undefined)?.join(", ") ?? "-"}`,
        );

        const conditions = (workload.status?.conditions ?? []).map(
          (c: any) => `- ${c.type}=${c.status}${c.reason ? ` (${c.reason})` : ""}${c.message ? `: ${c.message}` : ""}`,
        );
        if (conditions.length > 0) sections.push(`## 状态条件\n${conditions.join("\n")}`);

        const podLines = pods.map((pod) => {
          const p = projectObject("pods", pod);
          return `- ${pod.metadata?.name} ready=${p.ready} status=${p.status} restarts=${p.restarts} node=${p.node ?? "-"}`;
        });
        sections.push(
          podLines.length > 0
            ? `## Pod 列表 (${pods.length})\n${podLines.join("\n")}`
            : "## Pod 列表\n（无匹配 Pod，选择器可能不匹配或副本为 0）",
        );

        if (events.length > 0) {
          sections.push(`## 工作负载事件\n${events.slice(0, 10).map(fmtEvent).join("\n")}`);
        }

        const unhealthy = pods.filter((pod) => {
          const p = projectObject("pods", pod);
          if (p.status !== "Running") return true;
          const [ready, total] = String(p.ready ?? "").split("/");
          return ready !== total;
        });
        for (const pod of unhealthy.slice(0, 3)) {
          const podName = pod.metadata?.name;
          const podEvents = await client
            .api<any>(
              apiPath(target.cluster, "events", { namespace }) +
                `?fieldSelector=involvedObject.name=${encodeURIComponent(podName)}`,
            )
            .catch(() => ({ items: [] }));
          const lines = (podEvents.items ?? []).slice(0, 8).map(fmtEvent);
          if (lines.length > 0) {
            sections.push(`## 异常 Pod 事件：${podName}\n${lines.join("\n")}`);
          }
        }

        return text(sections.join("\n\n"));
      } catch (error) {
        return text(`诊断工作负载失败：${errorMessage(error)}`);
      }
    },
  );
}
