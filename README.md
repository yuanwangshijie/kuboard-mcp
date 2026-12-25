# kuboard-mcp

[Model Context Protocol](https://modelcontextprotocol.io) 服务器，把 **Kuboard v3** 管理的 Kubernetes 集群接给 AI 客户端（Claude Code、Cursor、CodeBuddy、VS Code 等）。

一个进程可同时接入**多个 Kuboard 实例**，每个实例下**多个集群**。

## 特性

- **复用 Kuboard 的集群接入** —— agent 方式导入的集群（apiserver 不可直连）同样可用，不必给人发 kubeconfig
- **多实例多集群** —— `cluster` 传 `实例名/集群名` 精确路由，重名时直接报错而不是猜
- **为 AI 设计** —— 列表返回精简字段而不是整份 JSON；`diagnose_pod` / `diagnose_workload` 一次调用聚合状态、事件、日志、崩溃前日志
- **纯环境变量配置** —— 无需配置文件，密码里的 `@`、`|`、`;` 都能正常使用
- **两级权限** —— 默认只读（只注册只读工具，Secret 默认脱敏）；`MCP_ALLOW_WRITE=true` 进入可写（管理员）模式，注册全部写工具并自动允许所有操作

## 为什么走 Kuboard 而不是直连 apiserver

| | 直连 kubeconfig | 本方案 |
|---|---|---|
| agent 方式接入的集群 | 不可用 | 可用（复用 Kuboard 隧道） |
| 账号体系 | 要给人发 kubeconfig | 复用 Kuboard 登录 |
| 多集群切换 | 换 kubeconfig context | 一个 `cluster` 参数 |

## 环境要求

- Node.js >= 18.17
- Kuboard v3（登录方式为内建用户库）
- 集群已部署 metrics-server 时 `k8s_top` 才可用，其余功能不受影响

## 安装

```bash
npx -y @yuanwangshijie/kuboard-mcp        # 免安装
npm i -g @yuanwangshijie/kuboard-mcp      # 或全局安装
```

从源码运行（在仓库目录内）：

```bash
npm install               # 自动 build
node dist/index.js doctor
```

## 快速开始

**第一步**，在 MCP 客户端的配置里填入 Kuboard 地址和账号：

```json
{
  "mcpServers": {
    "kuboard": {
      "command": "npx",
      "args": ["-y", "@yuanwangshijie/kuboard-mcp"],
      "env": {
        "KUBOARD_TEST_URL": "http://your-kuboard:8888",
        "KUBOARD_TEST_USERNAME": "readonly",
        "KUBOARD_TEST_PASSWORD": "your-password",
        "KUBOARD_TEST_CLUSTERS": "k8s-test"
      }
    }
  }
}
```

**第二步**，先跑自检确认链路通畅（不用等客户端报错）：

```bash
KUBOARD_TEST_URL=http://your-kuboard:8888 \
KUBOARD_TEST_USERNAME=readonly \
KUBOARD_TEST_PASSWORD=your-password \
KUBOARD_TEST_CLUSTERS=k8s-test \
npx -y @yuanwangshijie/kuboard-mcp doctor
```

依次验证：登录 → 命名空间 → default 命名空间 Pod → metrics 可用性。

**第三步**，在对话里让 AI 调用 `k8s_list_namespaces`，能返回结果就接通了。

## 配置

全部走环境变量，一个实例一组变量，中间那段就是实例名：

```json
"env": {
  "KUBOARD_TEST_URL": "http://your-kuboard:8888",
  "KUBOARD_TEST_USERNAME": "admin",
  "KUBOARD_TEST_PASSWORD": "密码",
  "KUBOARD_TEST_CLUSTERS": "k8s-test",

  "KUBOARD_PROD_URL": "http://another-kuboard:8888",
  "KUBOARD_PROD_USERNAME": "admin",
  "KUBOARD_PROD_PASSWORD": "密码",
  "KUBOARD_PROD_CLUSTERS": "prod-a,prod-b",

  "MCP_ALLOW_WRITE": "false"
}
```

| 变量 | 必填 | 说明 |
|---|---|---|
| `KUBOARD_<名称>_URL` | 是 | Kuboard **后端**根地址。`/kubernetes` 只是前端路由，不要拼进去 |
| `KUBOARD_<名称>_USERNAME` / `_PASSWORD` | 是 | 内建用户库账号；也可用 `_TOKEN` 直接给已有登录 Cookie |
| `KUBOARD_<名称>_CLUSTERS` | 否 | 该实例允许访问的集群 ID，逗号分隔；配置后只允许列表内集群，省略则不限制访问范围 |

名称规则：

- 任意字符串，如 `TEST`、`prod`、`k8s_1`，会出现在集群标识里（`test/k8s-test`）
- 变量名大小写都能读（Linux 上也一样），实例名统一小写
- 纯数字会自动规范成 `kuboard1`，避免集群标识变成 `1/k8s-test`

单实例简写：`KUBOARD_URL` + `KUBOARD_USERNAME` + `KUBOARD_PASSWORD` + `KUBOARD_CLUSTER`。

### 其他开关

| 变量 | 默认 | 说明 |
|---|---|---|
| `KUBOARD_CLUSTER` | 第一个实例的第一个集群 | 省略 `cluster` 参数时的目标 |
| `MCP_ALLOW_WRITE` | `false` | 是否注册写工具 |
| `MCP_ALLOW_SECRET_READ` | `false` | 是否返回 Secret 明文 |
| `MCP_TIMEOUT_MS` | `20000` | 单次请求超时 |
| `MCP_MAX_LIST_ITEMS` | `50` | 列表默认返回条数 |
| `MCP_MAX_LOG_LINES` | `200` | 日志默认行数 |

## 多集群怎么用

所有工具的 `cluster` 参数接受三种写法：

| 写法 | 场景 |
|---|---|
| `prod/prod-a` | 精确指定，多实例时推荐 |
| `k8s-test` | 该集群名在已配置的实例里唯一时可用 |
| 省略 | 走 `KUBOARD_CLUSTER` |

集群名重复时不会猜，直接报错并列出候选：

```
集群 "k8s-test" 同时存在于多个 kuboard 下，请写成「kuboard名/集群名」，
例如：test/k8s-test 或 prod/k8s-test
```

不确定有哪些集群时先调 `k8s_list_clusters`。

## 工具清单

只读（默认全部可用）：

| 工具 | 用途 |
|---|---|
| `k8s_list_clusters` | 列出已接入的 Kuboard 与集群 |
| `k8s_list_namespaces` | 命名空间列表 |
| `k8s_list_resources` | 按类型列资源，返回精简字段和 `continueToken`；省略 namespace 即全命名空间；`resource=events` 按时间倒序并支持 `kind` 过滤；省略 `resource` 列出支持的资源类型（含 CRD 的 group/version） |
| `k8s_get_resource` | 单个对象完整 JSON（Secret 默认脱敏） |
| `k8s_pod_logs` | 容器日志，支持 `previous` 取崩溃前日志 |
| `k8s_top` | 节点 / Pod 实时用量 |
| `k8s_diagnose_pod` | 一次调用聚合：状态条件 + 事件 + 当前日志 + 崩溃前日志 |
| `k8s_diagnose_workload` | 一次调用聚合：副本/条件 + Pod 列表 + 异常 Pod 事件 |

写操作（`MCP_ALLOW_WRITE=true` 才注册，可写模式自动允许）：

| 工具 | 用途 |
|---|---|
| `k8s_scale_workload` | 改副本数 |
| `k8s_restart_workload` | 滚动重启 |
| `k8s_set_image` | 更新容器镜像 |

## 安全提示

MCP 拿到的是你 Kuboard 账号的权限，`/k8s-api` 底层用的是 Kuboard 保存的集群凭证。所以：

- 给 MCP 单独建一个**只读角色**的 Kuboard 账号，不要共用 admin
- 写操作默认不注册；确需开启时配 `MCP_ALLOW_WRITE=true`（管理员级别，所有写操作自动允许），请提醒使用者该模式下 AI 可直接调整副本数、重启工作负载、更新镜像
- Secret 的 `data`、`stringData` 以及 `last-applied-configuration` 内的对应字段默认脱敏为 `<masked>`，除非显式设置 `MCP_ALLOW_SECRET_READ=true`

## 实现要点

Kuboard v3 登录不是一步 `POST /login/password`——那个接口只做密码预校验、**不下发 token**。真正的 Cookie 在 SSO 回调里：

```
GET  /login?state=/                → 303 /sso/auth?...&connector_id=default
GET  /sso/auth?...                 → 302 /sso/auth/default?req=<REQ>
GET  /sso/auth/default?req=<REQ>   → 200 登录表单（建会话）
POST /sso/auth/default?req=<REQ>   → 303 /sso/approval?req=<REQ>
      form: login=<用户名> & password=<JSON.stringify({password, passcode})>
GET  /sso/approval?req=<REQ>       → 303 /callback?code=<CODE>&state=/
GET  /callback?code=<CODE>         → 303 /  +  Set-Cookie: KuboardToken
```

K8s 资源统一走 `/k8s-api/{clusterId}/api/v1/...` 与 `/apis/{group}/{version}/...`；登录态失效（`code: 407`）会自动重登一次。

## 常见问题

| 现象 | 原因与处理 |
|---|---|
| `缺少配置` | 一个 `KUBOARD_<名称>_URL` 都没设 |
| `Kuboard "x" 缺少凭据` | 只填了 `_URL`，没填 `_USERNAME` + `_PASSWORD`（或 `_TOKEN`） |
| `code: 407` | 密码错误或 Cookie 过期 |
| `未能从登录页解析出 SSO 请求标识` | 该实例不是内建用户库登录（LDAP / OIDC / GitHub），可改用 `_TOKEN` 传已有 Cookie |
| `同时存在于多个 kuboard 下` | 集群名重复，改用 `实例名/集群名` |
| `未找到集群的信息` | 集群 ID 写错，先跑 `k8s_list_clusters` |
| `k8s_top` 报错 | 集群未装 metrics-server |
| 客户端里工具列表为空 | 检查 `command` / `args` 是否可执行，`npx` 首次运行需要联网 |

## 已知限制

- 仅支持 Kuboard **v3**；v4 的接口结构与登录方式不同，未适配
- 登录方式限内建用户库；LDAP / OIDC / GitHub 环境需借助 `_TOKEN`
- 未实现 Pod exec、PortForward、Helm 相关能力

## License

MIT
