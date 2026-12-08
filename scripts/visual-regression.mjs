#!/usr/bin/env node
/**
 * 视觉回归工具（零依赖）：用系统 Chrome 的 DevTools Protocol 全页截图，并按像素
 * 差异比例判定是否超阈值。供「CSS 拆分 / 布局调整」这类纯搬家改动做部署前后比对。
 *
 * 两种模式：
 *   capture —— 访问 --base 下的每条路由，双视口（1440×900 / 390×844）全页截图，
 *              产物写到 --out（每条路由 × 每个视口一张 PNG + report.json）。
 *   compare —— 逐张比对 --baseline 与 --out（或 --after）里的同名 PNG，输出差异
 *              百分比与失败列表，超阈值时退出码 1。
 *
 * 用法：
 *   node scripts/visual-regression.mjs --base https://blog.kfkf.asia \
 *     --routes /,/archives,/skills,/timeline,/photos,/links,/friends,/portfolio,/about,/archives/hello-halo \
 *     --out /tmp/vis/after --mode capture
 *   node scripts/visual-regression.mjs --baseline /tmp/vis/before --out /tmp/vis/after \
 *     --threshold 0.005 --mode compare
 *
 * 依赖：Node ≥ 22（内置 fetch / WebSocket / zlib），系统 Chrome（--chrome 或 CHROME_PATH，
 * 默认 /usr/bin/google-chrome）。不依赖 playwright / puppeteer / pngjs。
 *
 * 确定性处理（--freeze，默认开启）：禁掉 CSS 动画与过渡、暂停视频、隐藏樱花 Canvas
 * （逐帧随机粒子）；--ignore 默认移出 #canvas_sakura / #hitokoto / #weather /
 * #site-stats / #popular-posts 这五个逐次变化的小组件（随机文本与计数会改行高、
 * 让后续整页错位），需要连同它们一起比对时传 --ignore ""。--threshold 默认
 * 0.005（0.5% 像素）。
 */

import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import zlib from "node:zlib";

const DEFAULT_CHROME = "/usr/bin/google-chrome";
const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900, mobile: false },
  { name: "mobile", width: 390, height: 844, mobile: true },
];

const num = (v, fallback) => (v === undefined ? fallback : Number(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const HELP = `视觉回归工具（capture / compare）

  --mode <capture|compare>   默认 capture
  --base <url>               capture：站点根地址（如 https://blog.kfkf.asia）
  --routes <a,b,c>           capture：逗号分隔路由；缺省为 /
  --out <dir>                capture：截图输出目录；compare：被测站点截图目录（after）
  --baseline <dir>           compare：基准截图目录（before）
  --threshold <ratio>        差异像素占比阈值，默认 0.005（0.5%）
  --pixel-tolerance <0-255>  单像素通道差超过该值才算「不同」，默认 12（吸收抗锯齿噪声）
  --viewport <w>x<h,...>     覆盖默认双视口（1440x900,390x844）
  --ignore <sel,sel>         截图前隐藏的元素选择器（动态内容 / 广告位等）；默认
                             #canvas_sakura,#hitokoto,#weather,#site-stats,#popular-posts
  --ignore-mode <v|d>        隐藏方式：display（移出布局，默认）/ visibility（保留占位）
  --freeze <true|false>      禁用 CSS 动画与过渡、暂停视频、隐藏樱花 Canvas，默认 true
  --delay <ms>               网络空闲后的额外等待，默认 800
  --idle <ms>                网络空闲判定窗口（无在途请求持续该时长），默认 600
  --stable <ms>              DOM 稳定判定窗口（无结构变化持续该时长），默认 400
  --timeout <ms>             单页导航超时，默认 30000
  --chrome <path>            Chrome 可执行文件（也可用 CHROME_PATH 环境变量）
  --full-page <true|false>   是否整页截图，默认 true（false 只截视口）
  --json                     仅输出 JSON 报告
  -h, --help                 显示本帮助
`;

main().catch((err) => {
  console.error("[visual-regression] 失败:", err?.message || err);
  process.exit(2);
});

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }
  const mode = String(args.mode ?? "capture");
  const threshold = num(args.threshold, 0.005);
  const pixelTolerance = num(args["pixel-tolerance"], 12);
  const delay = num(args.delay, 800);
  const idle = num(args.idle, 600);
  const stable = num(args.stable, 400);
  const timeout = num(args.timeout, 30000);
  const freeze =
    args.freeze === undefined ? true : String(args.freeze) !== "false";
  const fullPage =
    args["full-page"] === undefined
      ? true
      : String(args["full-page"]) !== "false";
  const DEFAULT_IGNORE = [
    "#canvas_sakura",
    "#hitokoto",
    "#weather",
    "#site-stats",
    "#popular-posts",
  ];
  const ignore = (
    args.ignore === undefined ? DEFAULT_IGNORE : String(args.ignore).split(",")
  )
    .map((s) => s.trim())
    .filter(Boolean);
  const ignoreMode =
    String(args["ignore-mode"] ?? "visibility") === "display"
      ? "display"
      : "visibility";

  const outDir = args.out ? resolve(String(args.out)) : null;
  if (!outDir) throw new Error("缺少 --out");

  if (mode === "compare") {
    const baselineDir = args.baseline ? resolve(String(args.baseline)) : null;
    if (!baselineDir) throw new Error("compare 模式缺少 --baseline");
    const report = await compare({
      baselineDir,
      afterDir: outDir,
      threshold,
      pixelTolerance,
    });
    printCompare(report, threshold, Boolean(args.json));
    process.exitCode = report.failed.length === 0 ? 0 : 1;
    return;
  }
  if (mode !== "capture") throw new Error(`未知 --mode: ${mode}`);

  const base = args.base ? String(args.base).replace(/\/+$/, "") : null;
  if (!base) throw new Error("capture 模式缺少 --base");
  const routes = args.routes
    ? String(args.routes)
        .split(",")
        .map((r) => r.trim())
        .filter(Boolean)
    : ["/"];
  const viewports = args.viewport
    ? String(args.viewport)
        .split(",")
        .map((s, i) => {
          const [w, h] = s.trim().split("x").map(Number);
          if (!w || !h) throw new Error(`--viewport 格式错误: ${s}`);
          return {
            name: i === 0 ? "desktop" : `vp${i}`,
            width: w,
            height: h,
            mobile: w < 768,
          };
        })
    : VIEWPORTS;

  const report = await capture({
    base,
    routes,
    viewports,
    outDir,
    ignore,
    ignoreMode,
    freeze,
    delay,
    idle,
    stable,
    timeout,
    fullPage,
    chromePath: String(
      args.chrome || process.env.CHROME_PATH || DEFAULT_CHROME,
    ),
    quiet: Boolean(args.json),
  });
  await mkdir(outDir, { recursive: true });
  await writeFile(
    join(outDir, "report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const failed = report.shots.filter((s) => s.error);
    console.log(`\n截图目录: ${outDir}`);
    console.log(
      `完成 ${report.shots.length - failed.length}/${report.shots.length} 张，失败 ${failed.length} 张。`,
    );
    for (const f of failed)
      console.log(`  ✗ ${f.route} @ ${f.viewport}: ${f.error}`);
  }
  process.exitCode = report.shots.every((s) => !s.error) ? 0 : 1;
}

/* ────────────────────────── capture ────────────────────────── */

async function capture(opts) {
  const browser = await launchChrome(opts.chromePath);
  const startedAt = new Date().toISOString();
  const shots = [];
  try {
    for (const viewport of opts.viewports) {
      const page = await browser.newPage();
      try {
        await page.setDeviceMetrics(viewport);
        for (const route of opts.routes) {
          const file = join(
            opts.outDir,
            shotName(route) + `@${viewport.width}x${viewport.height}.png`,
          );
          const entry = {
            route,
            viewport: `${viewport.width}x${viewport.height}`,
            width: viewport.width,
            height: viewport.height,
            file,
          };
          try {
            await mkdir(opts.outDir, { recursive: true });
            const url =
              opts.base +
              (route === "/"
                ? "/"
                : route.startsWith("/")
                  ? route
                  : "/" + route);
            const png = await page.shoot(url, {
              timeout: opts.timeout,
              delay: opts.delay,
              idle: opts.idle,
              stable: opts.stable,
              freeze: opts.freeze,
              ignore: opts.ignore,
              ignoreMode: opts.ignoreMode,
              fullPage: opts.fullPage,
            });
            await writeFile(file, png);
            entry.bytes = png.length;
          } catch (err) {
            entry.error = String(err?.message || err);
          }
          shots.push(entry);
          if (!opts.quiet) {
            const tail = entry.error
              ? `✗ ${entry.error}`
              : `${(entry.bytes / 1024).toFixed(0)}K`;
            console.log(`[capture] ${route} @ ${entry.viewport} ${tail}`);
          }
        }
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  return {
    mode: "capture",
    base: opts.base,
    startedAt,
    finishedAt: new Date().toISOString(),
    shots,
  };
}

/* ────────────────────────── compare ────────────────────────── */

async function compare({ baselineDir, afterDir, threshold, pixelTolerance }) {
  if (!existsSync(baselineDir))
    throw new Error(`基准目录不存在: ${baselineDir}`);
  const files = (await readdir(baselineDir))
    .filter((f) => f.endsWith(".png"))
    .sort();
  if (files.length === 0) throw new Error(`基准目录没有 PNG: ${baselineDir}`);
  const results = [];
  for (const name of files) {
    const before = join(baselineDir, name);
    const after = join(afterDir, name);
    const result = {
      name,
      ...(await compareOne(before, after, pixelTolerance)),
    };
    result.passed = !result.error && result.ratio <= threshold;
    results.push(result);
  }
  const failed = results.filter((r) => !r.passed);
  return {
    mode: "compare",
    baseline: baselineDir,
    after: afterDir,
    threshold,
    pixelTolerance,
    comparedAt: new Date().toISOString(),
    total: results.length,
    passedCount: results.length - failed.length,
    failed,
    results,
  };
}

async function compareOne(beforePath, afterPath, pixelTolerance) {
  if (!existsSync(afterPath))
    return { error: `缺少被测截图 ${afterPath}`, ratio: 1 };
  let a;
  let b;
  try {
    a = decodePng(await readFile(beforePath));
    b = decodePng(await readFile(afterPath));
  } catch (err) {
    return { error: `PNG 解析失败: ${err?.message || err}`, ratio: 1 };
  }
  const width = Math.min(a.width, b.width);
  const height = Math.min(a.height, b.height);
  const maxArea = Math.max(a.width * a.height, b.width * b.height);
  let diff = maxArea - width * height; // 尺寸不一致的条带按「全差」计
  for (let y = 0; y < height; y++) {
    let ia = y * a.width * 4;
    let ib = y * b.width * 4;
    const end = ia + width * 4;
    for (; ia < end; ia += 4, ib += 4) {
      const dr = Math.abs(a.data[ia] - b.data[ib]);
      const dg = Math.abs(a.data[ia + 1] - b.data[ib + 1]);
      const db = Math.abs(a.data[ia + 2] - b.data[ib + 2]);
      const da = Math.abs(a.data[ia + 3] - b.data[ib + 3]);
      if (
        dr > pixelTolerance ||
        dg > pixelTolerance ||
        db > pixelTolerance ||
        da > pixelTolerance
      )
        diff++;
    }
  }
  return {
    before: beforePath,
    after: afterPath,
    beforeSize: `${a.width}x${a.height}`,
    afterSize: `${b.width}x${b.height}`,
    sizeMismatch: a.width !== b.width || a.height !== b.height,
    diffPixels: diff,
    totalPixels: maxArea,
    ratio: maxArea === 0 ? 0 : diff / maxArea,
  };
}

function printCompare(report, threshold, asJson) {
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(`\n基准: ${report.baseline}`);
  console.log(`被测: ${report.after}`);
  console.log(
    `阈值: ${(threshold * 100).toFixed(2)}%  像素容差: ±${report.pixelTolerance}\n`,
  );
  const width = Math.max(...report.results.map((r) => r.name.length), 10);
  console.log(`${"截图".padEnd(width)}  差异      判定  (基准 / 被测尺寸)`);
  for (const r of report.results) {
    const pct = r.error ? "  —   " : `${(r.ratio * 100).toFixed(3)}%`;
    const verdict = r.error ? "ERROR" : r.passed ? "PASS " : "FAIL ";
    const size = r.error ? r.error : `${r.beforeSize} / ${r.afterSize}`;
    console.log(
      `${r.name.padEnd(width)}  ${pct.padStart(7)}  ${verdict}  ${size}`,
    );
  }
  const failed = report.failed;
  console.log(
    `\n${report.passedCount}/${report.total} 通过${failed.length ? `，${failed.length} 条超阈值` : ""}。`,
  );
  if (failed.length) {
    console.log("失败列表:");
    for (const f of failed) {
      const pct = f.error
        ? f.error
        : `${(f.ratio * 100).toFixed(3)}% > ${(threshold * 100).toFixed(2)}%`;
      console.log(`  ✗ ${f.name}: ${pct}`);
    }
  }
}

/* ────────────────────────── Chrome / CDP ────────────────────────── */

async function launchChrome(chromePath) {
  if (!existsSync(chromePath)) {
    throw new Error(
      `找不到 Chrome: ${chromePath}（用 --chrome 或 CHROME_PATH 指定可执行文件）`,
    );
  }
  const userDataDir = join(tmpdir(), `vis-reg-${process.pid}-${Date.now()}`);
  const args = [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-extensions",
    "--disable-sync",
    "--hide-scrollbars",
    "--mute-audio",
    "--force-color-profile=srgb",
    "--font-render-hinting=none",
    "--window-size=1440,900",
    "about:blank",
  ];
  if (typeof process.getuid === "function" && process.getuid() === 0)
    args.unshift("--no-sandbox");

  const child = spawn(chromePath, args, { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  let wsUrl = null;
  const endpoint = await new Promise((resolvePromise, reject) => {
    const timer = setTimeout(
      () =>
        reject(new Error(`Chrome 启动超时（stderr: ${stderr.slice(-800)}）`)),
      30000,
    );
    const onData = (chunk) => {
      stderr += chunk.toString();
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
      if (m && !wsUrl) {
        wsUrl = m[1];
        clearTimeout(timer);
        resolvePromise(wsUrl);
      }
    };
    child.stderr.on("data", onData);
    child.stdout.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(
        new Error(`Chrome 提前退出（code=${code}）: ${stderr.slice(-800)}`),
      );
    });
  });

  const cdp = await connectCdp(endpoint);
  // 拿到页面 target 的临时上下文：每条视口一个独立页面，保证状态不串
  return {
    async newPage() {
      const { targetId } = await cdp.send("Target.createTarget", {
        url: "about:blank",
      });
      const { sessionId } = await cdp.send("Target.attachToTarget", {
        targetId,
        flatten: true,
      });
      const page = new Page(cdp, targetId, sessionId);
      await page.init();
      return page;
    },
    async close() {
      try {
        cdp.ws.close();
      } catch {}
      try {
        child.kill("SIGKILL");
      } catch {}
      await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

function connectCdp(url) {
  return new Promise((resolvePromise, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(
      () => reject(new Error("CDP WebSocket 连接超时")),
      15000,
    );
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolvePromise(new Cdp(ws));
    });
    ws.addEventListener("error", (ev) => {
      clearTimeout(timer);
      reject(new Error(`CDP WebSocket 连接失败: ${ev?.message || "error"}`));
    });
  });
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(
        typeof ev.data === "string" ? ev.data : ev.data.toString(),
      );
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error)
          p.reject(
            new Error(
              `${msg.error.message}${msg.error.data ? " — " + msg.error.data : ""}`,
            ),
          );
        else p.resolve(msg.result);
        return;
      }
      const key = `${msg.sessionId || ""}|${msg.method}`;
      for (const fn of this.listeners.get(key) || []) fn(msg.params);
    });
  }

  send(method, params = {}, sessionId = undefined) {
    const id = ++this.seq;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolvePromise, reject) => {
      this.pending.set(id, { resolve: resolvePromise, reject });
      this.ws.send(JSON.stringify(payload));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP 命令超时: ${method}`));
        }
      }, 60000);
    });
  }

  on(method, sessionId, fn) {
    const key = `${sessionId || ""}|${method}`;
    if (!this.listeners.has(key)) this.listeners.set(key, new Set());
    this.listeners.get(key).add(fn);
    return () => this.listeners.get(key)?.delete(fn);
  }

  once(method, sessionId, timeout) {
    return new Promise((resolvePromise, reject) => {
      const off = this.on(method, sessionId, (params) => {
        off();
        clearTimeout(timer);
        resolvePromise(params);
      });
      const timer = setTimeout(() => {
        off();
        reject(new Error(`等待 CDP 事件超时: ${method}`));
      }, timeout);
    });
  }
}

class Page {
  constructor(cdp, targetId, sessionId) {
    this.cdp = cdp;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.injectScriptId = null;
  }

  send(method, params) {
    return this.cdp.send(method, params, this.sessionId);
  }

  async init() {
    await this.send("Page.enable");
    await this.send("Runtime.enable");
    await this.send("Network.enable");
    this.inflight = 0;
    this.lastActivity = Date.now();
    this.cdp.on("Network.requestWillBeSent", this.sessionId, () => {
      this.inflight++;
      this.lastActivity = Date.now();
    });
    const done = () => {
      this.inflight = Math.max(0, this.inflight - 1);
      this.lastActivity = Date.now();
    };
    this.cdp.on("Network.loadingFinished", this.sessionId, done);
    this.cdp.on("Network.loadingFailed", this.sessionId, done);
    await this.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
  }

  async waitForIdle(idleMs, maxMs) {
    const deadline = Date.now() + maxMs;
    while (Date.now() < deadline) {
      if (this.inflight === 0 && Date.now() - this.lastActivity >= idleMs)
        return;
      await sleep(100);
    }
  }

  async setDeviceMetrics(viewport) {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: Boolean(viewport.mobile),
      screenWidth: viewport.width,
      screenHeight: viewport.height,
    });
    await this.send("Emulation.setTouchEmulationEnabled", {
      enabled: Boolean(viewport.mobile),
      maxTouchPoints: viewport.mobile ? 5 : 1,
    });
  }

  async shoot(
    url,
    { timeout, delay, idle, stable, freeze, ignore, ignoreMode, fullPage },
  ) {
    if (this.injectScriptId) {
      await this.send("Page.removeScriptToEvaluateOnNewDocument", {
        identifier: this.injectScriptId,
      });
      this.injectScriptId = null;
    }
    if (freeze || ignore.length) {
      const script = `(() => {
        const css = ${JSON.stringify(
          freeze
            ? "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}"
            : "",
        )};
        const ignore = ${JSON.stringify(ignore)};
        const ignoreMode = ${JSON.stringify(ignoreMode)};
        const apply = () => {
          if (css) {
            const s = document.createElement("style");
            s.setAttribute("data-visual-regression", "freeze");
            s.textContent = css;
            (document.head || document.documentElement).appendChild(s);
          }
          if (ignore.length) {
            const s = document.createElement("style");
            s.setAttribute("data-visual-regression", "ignore");
            s.textContent = ignore
              .map((sel) => sel + "{" + (ignoreMode === "display" ? "display:none" : "visibility:hidden") + "!important}")
              .join("\\n");
            (document.head || document.documentElement).appendChild(s);
          }
          if (${freeze ? "true" : "false"}) {
            document.querySelectorAll("video").forEach((v) => { try { v.pause(); } catch (e) {} });
            document.querySelectorAll("canvas[id*='sakura'], canvas[class*='sakura']").forEach((c) => {
              c.style.visibility = "hidden";
            });
          }
        };
        if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", apply, { once: true });
        else apply();
      })();`;
      const { identifier } = await this.send(
        "Page.addScriptToEvaluateOnNewDocument",
        { source: script },
      );
      this.injectScriptId = identifier;
    }

    this.inflight = 0;
    this.lastActivity = Date.now();
    const loaded = this.cdp.once(
      "Page.loadEventFired",
      this.sessionId,
      timeout,
    );
    const nav = await this.send("Page.navigate", { url });
    if (nav.errorText) throw new Error(`导航失败: ${nav.errorText}`);
    await loaded;
    await this.waitForIdle(idle, Math.min(timeout, 15000));
    // 客户端 hydration / 侧栏克隆 / 小组件异步渲染会让同一页面在不同次截图里处于
    // 不同完成度：等 DOM 结构静默一段时间再截，避免「同一版本两次截图互相不同」。
    await this.send("Runtime.evaluate", {
      awaitPromise: true,
      returnByValue: true,
      expression: `(() => new Promise((resolve) => {
        const stable = ${Number(stable)};
        const cap = setTimeout(() => done(false), 8000);
        let timer = setTimeout(() => done(true), stable);
        function done(ok) {
          clearTimeout(timer);
          clearTimeout(cap);
          obs.disconnect();
          resolve(ok);
        }
        const obs = new MutationObserver(() => {
          clearTimeout(timer);
          timer = setTimeout(() => done(true), stable);
        });
        obs.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
      }))()`,
    });
    // 字体就绪 + 图片解码 + 回到顶部：懒加载与字体替换都会改变整页高度
    await this.send("Runtime.evaluate", {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch (e) {} }
        const imgs = [...document.images];
        await Promise.all(imgs.map((img) => (img.complete ? null : new Promise((res) => {
          img.addEventListener("load", res, { once: true });
          img.addEventListener("error", res, { once: true });
          setTimeout(res, 4000);
        }))));
        window.scrollTo(0, 0);
        await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        return true;
      })()`,
    });
    await sleep(delay);

    let clip;
    if (fullPage) {
      const metrics = await this.send("Page.getLayoutMetrics");
      const size = metrics.cssContentSize || metrics.contentSize;
      clip = {
        x: 0,
        y: 0,
        width: Math.ceil(size.width),
        height: Math.ceil(size.height),
        scale: 1,
      };
    }
    const shot = await this.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: Boolean(fullPage),
      ...(clip ? { clip } : {}),
    });
    if (!shot.data) throw new Error("截图返回为空");
    return Buffer.from(shot.data, "base64");
  }

  async close() {
    await this.cdp
      .send("Target.closeTarget", { targetId: this.targetId })
      .catch(() => {});
  }
}

/* ────────────────────────── PNG 解码（零依赖） ────────────────────────── */

/**
 * 解码 8bit / 非隔行 PNG（Chrome 截图固定输出这种），返回 RGBA 数据。
 * @param {Buffer} buf
 * @returns {{width:number,height:number,data:Uint8Array}}
 */
function decodePng(buf) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++)
    if (buf[i] !== sig[i]) throw new Error("不是 PNG");
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  let interlace = 0;
  let palette = null;
  let trns = null;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "PLTE") palette = data;
    else if (type === "tRNS") trns = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
  }
  if (bitDepth !== 8) throw new Error(`不支持的位深: ${bitDepth}`);
  if (interlace !== 0) throw new Error("不支持隔行 PNG");
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`不支持的颜色类型: ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = channels;
  const stride = width * bpp;
  const out = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  let offset = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[offset++];
    const line = new Uint8Array(raw.subarray(offset, offset + stride));
    offset += stride;
    switch (filter) {
      case 0:
        break;
      case 1:
        for (let i = bpp; i < stride; i++)
          line[i] = (line[i] + line[i - bpp]) & 0xff;
        break;
      case 2:
        for (let i = 0; i < stride; i++) line[i] = (line[i] + prev[i]) & 0xff;
        break;
      case 3:
        for (let i = 0; i < stride; i++) {
          const left = i >= bpp ? line[i - bpp] : 0;
          line[i] = (line[i] + ((left + prev[i]) >> 1)) & 0xff;
        }
        break;
      case 4:
        for (let i = 0; i < stride; i++) {
          const a = i >= bpp ? line[i - bpp] : 0;
          const b = prev[i];
          const c = i >= bpp ? prev[i - bpp] : 0;
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          line[i] =
            (line[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
        }
        break;
      default:
        throw new Error(`未知 PNG 行滤镜: ${filter}`);
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const i = x * bpp;
      if (colorType === 6) {
        out[o] = line[i];
        out[o + 1] = line[i + 1];
        out[o + 2] = line[i + 2];
        out[o + 3] = line[i + 3];
      } else if (colorType === 2) {
        out[o] = line[i];
        out[o + 1] = line[i + 1];
        out[o + 2] = line[i + 2];
        out[o + 3] = 255;
      } else if (colorType === 0) {
        out[o] = out[o + 1] = out[o + 2] = line[i];
        out[o + 3] = 255;
      } else if (colorType === 4) {
        out[o] = out[o + 1] = out[o + 2] = line[i];
        out[o + 3] = line[i + 1];
      } else {
        const p = line[i] * 3;
        out[o] = palette[p];
        out[o + 1] = palette[p + 1];
        out[o + 2] = palette[p + 2];
        out[o + 3] = trns && line[i] < trns.length ? trns[line[i]] : 255;
      }
    }
    prev = line;
  }
  return { width, height, data: out };
}

/* ────────────────────────── 小工具 ────────────────────────── */

function shotName(route) {
  const clean = String(route)
    .replace(/^https?:\/\/[^/]+/, "")
    .replace(/^\/+|\/+$/g, "");
  return clean === ""
    ? "index"
    : clean.replace(/[\\/?#&=]+/g, "__").replace(/[^\w.@-]+/g, "_");
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("-")) continue;
    if (arg === "-h" || arg === "--help") {
      out.help = true;
      continue;
    }
    const name = arg.replace(/^--/, "");
    if (name === "json") {
      out.json = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--"))
      throw new Error(`参数 ${arg} 缺少值`);
    out[name] = value;
    i++;
  }
  return out;
}
