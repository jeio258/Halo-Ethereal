// 用户入口（登录 / 账号）：前端探测 Halo 登录态并切换入口形态。
// 设计参照 Firedre 的 UserEntry：SSR 能拿到会话时直接判据，Halo 主题拿不到请求级登录态，
// 故改为「探测 API → 切换 DOM」。三处入口共用本模块：
//   · 导航栏图标（data-user-*）
//   · 移动端抽屉里的一行入口（data-user-mobile）
//   未登录 → 登录链接，点击时把 redirect_uri 填成当前 path+query（Halo 登录页支持该参数，
//   实测登录后会回到原页面）；已登录 → 账号面板（个人中心 / 超管后台 / 退出确认页）。
//
// 本文件是 navbar.js 的共享模块（`_` 前缀 = 非独立入口，见 scripts/build-assets.mjs），
// 由 navbar.ts 在末尾调用 initUserEntry()——用户入口不再单独占一个 <script> 请求，
// 执行时机仍在导航栏脚本之后、首次绘制之前（两者同为 defer，行为与拆分前一致）。
const PROBE_URL = "/apis/api.console.halo.run/v1alpha1/users/-";
const PERM_URL = "/apis/api.console.halo.run/v1alpha1/users/-/permissions";
const ANON_NAME = "anonymousUser";
const ADMIN_ROLE = "super-role";

// 取词函数由 Layout.astro 在 head 注入（window.__t，唯一实现）
const t = window.__t;

interface Who {
  loggedIn: boolean;
  name?: string;
  displayName?: string;
  admin: boolean;
}

/**
 * 站点上下文路径（Halo 部署在子路径时形如 "/blog/"，根路径为 "/"）。
 * 由 Layout 用 Thymeleaf 的 @{/} 注入——客户端拼 Halo 固定路由必须带上它，
 * 否则子路径部署会跳到域根。
 */
function ctxPath(): string {
  const ctx = window.__etherealCtx || "/";
  return ctx.endsWith("/") ? ctx : ctx + "/";
}

/** 站内固定路由（login / uc / console / logout）的绝对路径 */
function routePath(name: string): string {
  return ctxPath() + name;
}

function currentNext(): string {
  return location.pathname + location.search;
}

function loginHref(): string {
  return (
    routePath("login") + "?redirect_uri=" + encodeURIComponent(currentNext())
  );
}

async function probe(): Promise<Who> {
  const who: Who = { loggedIn: false, admin: false };
  try {
    const resp = await fetch(PROBE_URL, {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    const data = resp.ok ? await resp.json() : null;
    const user = data && data.user;
    const name = user && user.metadata && user.metadata.name;
    if (!name || name === ANON_NAME) return who;
    who.loggedIn = true;
    who.name = name;
    who.displayName = (user.spec && user.spec.displayName) || name;
  } catch {
    return who;
  }
  try {
    const resp = await fetch(PERM_URL, {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    const data = resp.ok ? await resp.json() : null;
    const roles: { metadata?: { name?: string } }[] =
      (data && data.roles) || [];
    who.admin = roles.some(
      (r) => r && r.metadata && r.metadata.name === ADMIN_ROLE,
    );
  } catch {
    // 权限探测失败按非管理员处理，不阻断入口展示
  }
  return who;
}

/** 导航栏 + 移动端抽屉：按探测结果切换形态 */
function render(who: Who) {
  const root = document.querySelector<HTMLElement>("[data-user-entry]");
  const login = document.querySelector<HTMLAnchorElement>("[data-user-login]");
  const account = document.querySelector<HTMLButtonElement>(
    "[data-user-account]",
  );
  const panel = document.querySelector<HTMLElement>("[data-user-panel]");
  const nameEl = document.querySelector<HTMLElement>("[data-user-name]");
  const admin = document.querySelector<HTMLAnchorElement>("[data-user-admin]");
  const mobile =
    document.querySelector<HTMLAnchorElement>("[data-user-mobile]");

  if (login) {
    login.href = loginHref();
    login.classList.toggle("hidden", who.loggedIn);
  }
  if (account) account.classList.toggle("hidden", !who.loggedIn);
  if (root) root.dataset.state = who.loggedIn ? "in" : "out";
  if (nameEl)
    nameEl.textContent = who.loggedIn ? who.displayName || who.name || "" : "";
  if (admin) admin.classList.toggle("hidden", !who.admin);
  if (panel && !who.loggedIn) panel.classList.add("hidden");

  if (mobile) {
    // 抽屉里只有一行位置：未登录=登录，已登录=个人中心（退出等操作在 /uc 内）
    mobile.href = who.loggedIn ? routePath("uc") : loginHref();
    mobile.textContent = who.loggedIn
      ? t("nav.userCenter", "个人中心")
      : t("nav.login", "登录");
  }
}

function bind() {
  const account = document.querySelector<HTMLButtonElement>(
    "[data-user-account]",
  );
  const panel = document.querySelector<HTMLElement>("[data-user-panel]");
  const login = document.querySelector<HTMLAnchorElement>("[data-user-login]");
  const mobile =
    document.querySelector<HTMLAnchorElement>("[data-user-mobile]");

  if (account && panel && !account.dataset.bound) {
    account.dataset.bound = "1";
    account.addEventListener("click", () => {
      const open = panel.classList.toggle("hidden");
      account.setAttribute("aria-expanded", open ? "false" : "true");
    });
    document.addEventListener("click", (e) => {
      const target = e.target as Node;
      if (!panel.contains(target) && !account.contains(target)) {
        panel.classList.add("hidden");
        account.setAttribute("aria-expanded", "false");
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      panel.classList.add("hidden");
      account.setAttribute("aria-expanded", "false");
    });
  }

  // 登录链接在点击瞬间补 redirect_uri：入口常驻于 Swup 容器外，URL 变化不会重渲染，
  // 若在渲染时写死 href，换页后回跳目标会停在上一页
  if (login && !login.dataset.bound) {
    login.dataset.bound = "1";
    login.addEventListener("click", () => {
      login.href = loginHref();
    });
  }
  if (mobile && !mobile.dataset.bound) {
    mobile.dataset.bound = "1";
    mobile.addEventListener("click", () => {
      if (mobile.dataset.state === "out") mobile.href = loginHref();
    });
  }
}

let ready = false;

function refresh() {
  bind();
  probe().then((who) => {
    render(who);
    const mobile =
      document.querySelector<HTMLAnchorElement>("[data-user-mobile]");
    if (mobile) mobile.dataset.state = who.loggedIn ? "in" : "out";
    ready = true;
  });
}

/**
 * 启动用户入口：首次调用绑定 Swup 钩子（换页后刷新登录态与回跳目标），
 * 之后每次调用只刷新一次（与拆分前「标志位 + 立即刷新」的语义一致）。
 */
export function initUserEntry(): void {
  if (!window.__etherealUserEntry) {
    window.__etherealUserEntry = true;
    refresh();
    // Swup 换页后刷新一次：登录态可能已在别的标签页变化，另外把移动端入口的
    // redirect_uri 目标对齐到当前页（入口在容器外，不会随换页重建）
    document.addEventListener("swup:page:view", () => refresh());
    document.addEventListener("swup:enable", () => {
      if (!ready) refresh();
    });
  } else {
    refresh();
  }
}
