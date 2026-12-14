import process from "node:process";

export function log(...args: unknown[]): void {
  // stdio 模式下 stdout 属于协议通道，日志一律走 stderr
  console.error("[kuboard-mcp]", ...args);
}

export class KuboardError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
  ) {
    super(message);
    this.name = "KuboardError";
  }
}

export type KuboardClientOptions = {
  baseUrl: string;
  username?: string;
  password?: string;
  token?: string;
  timeoutMs: number;
};

type Json = Record<string, any>;

export class KuboardClient {
  private cookies = new Map<string, string>();
  private loggedIn = false;
  private loginPromise?: Promise<void>;

  constructor(private readonly options: KuboardClientOptions) {
    if (options.token) {
      this.cookies.set("KuboardToken", options.token);
      this.loggedIn = true;
    }
  }

  get baseUrl(): string {
    return this.options.baseUrl;
  }

  private cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  private async fetchRaw(path: string, init: RequestInit = {}): Promise<Response> {
    const headers: Record<string, string> = {
      accept: "application/json, */*",
      ...(init.headers as Record<string, string> | undefined),
    };
    if (this.cookies.size > 0) headers.cookie = this.cookieHeader();
    return fetch(`${this.options.baseUrl}${path}`, {
      ...init,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(this.options.timeoutMs),
    });
  }

  async login(): Promise<void> {
    if (this.loggedIn) return;
    if (this.loginPromise) return this.loginPromise;
    this.loginPromise = this.doLogin().finally(() => {
      this.loginPromise = undefined;
    });
    return this.loginPromise;
  }

  private absorbCookies(res: Response): void {
    for (const cookie of res.headers.getSetCookie?.() ?? []) {
      const pair = cookie.split(";")[0] ?? "";
      const idx = pair.indexOf("=");
      if (idx > 0) this.cookies.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
    }
  }

  // Kuboard v3 走 SSO：/login → /sso/auth → /sso/auth/default → /sso/approval → /callback 换 Cookie
  private async doLogin(): Promise<void> {
    const { username, password } = this.options;
    if (!username || !password) {
      throw new KuboardError(
        "未配置凭据：请设置 KUBOARD_USERNAME + KUBOARD_PASSWORD，或直接提供 KUBOARD_TOKEN",
        0,
      );
    }

    let step = "/login";
    let res = await this.fetchRaw("/login?state=%2F");
    this.absorbCookies(res);
    let req: string | null = null;

    // 跟随到登录表单页，从中取本次的 SSO 请求标识
    for (let hop = 0; hop < 5 && res.status >= 300 && res.status < 400; hop += 1) {
      const location = res.headers.get("location");
      if (!location) break;
      const url = new URL(location, this.options.baseUrl);
      step = url.pathname;
      if (url.pathname.endsWith("/sso/auth/default")) req = url.searchParams.get("req");
      res = await this.fetchRaw(`${url.pathname}${url.search}`);
      this.absorbCookies(res);
    }

    if (this.cookies.has("KuboardToken")) {
      this.loggedIn = true;
      return;
    }
    if (!req) {
      const body = await res.text().catch(() => "");
      throw new KuboardError(
        `SSO 登录初始化失败（${step} 返回 HTTP ${res.status}）：${body.slice(0, 160) || "无响应内容"}`,
        res.status,
      );
    }

    const form = new URLSearchParams();
    form.set("login", username);
    form.set("password", JSON.stringify({ password, passcode: "" }));

    step = "POST /sso/auth/default";
    res = await this.fetchRaw(`/sso/auth/default?req=${encodeURIComponent(req)}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    this.absorbCookies(res);

    // /sso/approval → /callback，token 在 callback 的 Set-Cookie 中下发
    for (let hop = 0; hop < 6 && res.status >= 300 && res.status < 400; hop += 1) {
      const location = res.headers.get("location");
      if (!location) break;
      if (this.cookies.has("KuboardToken")) break;
      const url = new URL(location, this.options.baseUrl);
      step = url.pathname;
      res = await this.fetchRaw(`${url.pathname}${url.search}`);
      this.absorbCookies(res);
    }

    if (!this.cookies.has("KuboardToken")) {
      const body = await res.text().catch(() => "");
      throw new KuboardError(
        `Kuboard 登录失败（${step} 返回 HTTP ${res.status}）：${body.slice(0, 160) || "无响应内容"}`,
        res.status,
      );
    }
    this.loggedIn = true;
  }

  private async readBody(res: Response): Promise<any> {
    const text = await res.text();
    if (!text) return undefined;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  private isAuthError(status: number, body: any): boolean {
    if (status === 401) return true;
    if (body && typeof body === "object" && body.code === 407) return true;
    return false;
  }

  private errorText(status: number, body: any, path: string): string {
    const message =
      (body && typeof body === "object" && (body.message || body.reason)) ||
      (typeof body === "string" ? body.slice(0, 300) : "");
    if (status === 403) {
      return `权限不足 (403)：当前 Kuboard 账号在 ${path} 上没有对应权限。${message ? `服务端提示：${message}` : ""}`;
    }
    if (status === 404) {
      return `资源不存在 (404)：${path}。请检查集群、命名空间、资源类型和名称是否正确。${message ? `服务端提示：${message}` : ""}`;
    }
    return `Kuboard 请求失败 (HTTP ${status}) ${path}${message ? `：${message}` : ""}`;
  }

  // 调用 /k8s-api 代理，鉴权失效时自动重登一次
  async api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
    await this.login();

    let res = await this.fetchRaw(path, init);
    let body = await this.readBody(res);

    if (this.isAuthError(res.status, body)) {
      if (this.options.token) {
        throw new KuboardError("Kuboard 拒绝了 KUBOARD_TOKEN，请重新获取", res.status, body?.code);
      }
      log("登录态失效，重新登录");
      this.loggedIn = false;
      this.cookies.clear();
      await this.login();
      res = await this.fetchRaw(path, init);
      body = await this.readBody(res);
    }

    if (!res.ok) {
      throw new KuboardError(this.errorText(res.status, body, path), res.status, body?.code);
    }
    return body as T;
  }
}
