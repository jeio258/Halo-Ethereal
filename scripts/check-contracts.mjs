#!/usr/bin/env node
/**
 * 主题契约校验：把「配置 / 词条 / 模板 / 经典脚本」之间靠人工记住的约定变成机器检查。
 *
 * 为什么需要：这些约定过去只存在于注释里，已经真实漂移过多轮——
 *   · 设置项改名后遗留旧键读取（style.colorScheme.enable_change_color_scheme）、
 *   · 删除组件后仍有模板引用（ButtonLink / _theme-config）、
 *   · 词条删了但代码还在用（widget.weather.loading → dateFormat）、
 *   · theme.yaml 的 customTemplates 指向不存在的模板文件。
 * 任何一条都只在运行时（Halo 渲染）才炸，构建完全不报错。此脚本把它们前移到 `pnpm check`。
 *
 * 检查项：
 *  1. i18n 三语键集一致；源码里的静态引用都能找到词条（动态前缀显式白名单）。
 *  2. settings.yaml 声明的字段都能被源码读到（防死 UI）；源码读取的字段都已声明（防幽灵键）。
 *  3. theme.yaml 与 settings.yaml 的命名契约一致，customTemplates 指向的模板文件存在。
 *  4. 模板引用的经典脚本都有构建入口（src/scripts/assets 或 vendor）。
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { join, dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** --built：额外校验 templates/ 构建产物（必须在 astro build 之后运行） */
const CHECK_BUILT = process.argv.includes("--built");
const errors = [];
const warnings = [];

const rel = (p) => relative(ROOT, p) || p;

async function walk(dir, exts, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, exts, out);
    else if (exts.some((e) => entry.name.endsWith(e))) out.push(full);
  }
  return out;
}

/* ------------------------------- 源码语料 ------------------------------- */
const sourceFiles = [
  ...(await walk(join(ROOT, "src"), [
    ".astro",
    ".ts",
    ".svelte",
    ".js",
    ".css",
  ])),
  ...(await walk(join(ROOT, "public"), [".html", ".js"])),
];
/** 键 → 出现位置，便于报错定位 */
const source = new Map();
for (const file of sourceFiles) {
  source.set(rel(file), await readFile(file, "utf8"));
}
const corpus = [...source.values()].join("\n");
const corpusByFile = [...source.entries()];

/* ------------------------------- 1. 词条 ------------------------------- */
const LANGS = ["default", "zh_CN", "zh_TW"];
const keysByLang = {};
for (const lang of LANGS) {
  const text = await readFile(join(ROOT, "i18n", `${lang}.properties`), "utf8");
  keysByLang[lang] = new Set(
    [...text.matchAll(/^([A-Za-z0-9_.]+)=/gm)].map((m) => m[1]),
  );
}
const allKeys = keysByLang.default;
for (const lang of LANGS.slice(1)) {
  const missing = [...allKeys].filter((k) => !keysByLang[lang].has(k));
  const extra = [...keysByLang[lang]].filter((k) => !allKeys.has(k));
  if (missing.length)
    errors.push(`i18n/${lang}.properties 缺少键: ${missing.join(", ")}`);
  if (extra.length)
    errors.push(`i18n/${lang}.properties 多出键: ${extra.join(", ")}`);
}

/** 动态拼接键：前缀显式登记，新增动态拼接必须同步登记并说明原因 */
const DYNAMIC_PREFIXES = [
  "widget.calendar.", // Weather 用 widget.calendar.{month,week} 拼星期/月份词条
];

const referenced = new Set();
const addRef = (key, file) => {
  referenced.add(key);
  if (!allKeys.has(key) && !DYNAMIC_PREFIXES.some((p) => key.startsWith(p))) {
    errors.push(`词条缺失: ${key}（引用自 ${file}）`);
  }
};
for (const [file, text] of corpusByFile) {
  // 词条键一律是「命名空间.名」形式；要求至少一个点，避免把注释占位符与本地标识符算成键
  const KEY = "([a-z][A-Za-z0-9_]*(?:\\.[A-Za-z0-9_]+)+)";
  // Thymeleaf #{key} / #{key(${arg})}
  for (const m of text.matchAll(new RegExp(`#\\{${KEY}`, "g")))
    addRef(m[1], file);
  // #messages.msg('key')
  for (const m of text.matchAll(
    new RegExp(`#messages\\.msg\\(\\s*'${KEY}'`, "g"),
  ))
    addRef(m[1], file);
  // t("key", ...) / window.__t("key", ...)
  for (const m of text.matchAll(new RegExp(`\\bt\\(\\s*"${KEY}"`, "g")))
    addRef(m[1], file);
  // WidgetLayout 的 nameKey="widget.xxx.title"（模板里再拼成 #{${nameKey}}）
  for (const m of text.matchAll(/nameKey="([A-Za-z0-9_.]+)"/g))
    addRef(m[1], file);
  // Svelte 组件里 key: "display.xxx" 这类字面量（DisplaySettings 的标签键）；
  // 只查 .svelte，避免把配置文件里的 key: "wallpaperOpacity" 之类当成词条
  if (file.endsWith(".svelte")) {
    for (const m of text.matchAll(/\bkey:\s*"([a-z][A-Za-z0-9_.]+)"/g))
      addRef(m[1], file);
  }
  // i18nResources["key"]（同样要求命名空间）
  for (const m of text.matchAll(new RegExp(`i18nResources\\["${KEY}"\\]`, "g")))
    addRef(m[1], file);
  // Layout 的 i18n 映射表 "key": `[(#{...})]`
  for (const m of text.matchAll(/"([a-z][A-Za-z0-9_.]*)"\s*:\s*`\[\(#\{/g))
    addRef(m[1], file);
}
const unusedKeys = [...allKeys]
  .filter(
    (k) => !referenced.has(k) && !DYNAMIC_PREFIXES.some((p) => k.startsWith(p)),
  )
  .sort();
if (unusedKeys.length)
  warnings.push(
    `未被引用的词条 ${unusedKeys.length} 个: ${unusedKeys.join(", ")}`,
  );

/* ---------------------------- 2. 设置项契约 ---------------------------- */
/**
 * 解析 settings.yaml（用 yaml 库，避免手写缩进解析器在嵌套 children 上出错）。
 * 返回 声明路径 -> "settings.yaml:行号"：
 *   · `$formkit: group` 的 name 以及其 children 里的字段；
 *   · 每个 group 的 value 里声明的默认键；
 *   · `$formkit: array` 的 children 是数组项结构，不是配置路径，跳过。
 */
async function parseSettings() {
  const text = await readFile(join(ROOT, "settings.yaml"), "utf8");
  const doc = parseYaml(text);
  const declared = new Map();
  const walk = (node, prefix) => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child, prefix);
      return;
    }
    if (!node || typeof node !== "object") return;
    const kind = node.$formkit;
    const name = typeof node.name === "string" ? node.name : null;
    if (kind === "group" && name) {
      const path = prefix ? `${prefix}.${name}` : name;
      declared.set(path, "settings.yaml");
      if (node.value && typeof node.value === "object") {
        for (const key of Object.keys(node.value))
          declared.set(`${path}.${key}`, "settings.yaml");
      }
      for (const child of node.children ?? []) walk(child, path);
      return;
    }
    if (kind === "array") {
      // 数组是数据结构：登记容器路径（源码会读 .items / 元素字段），不下钻子字段
      if (name && prefix) declared.set(`${prefix}.${name}`, "settings.yaml");
      return;
    }
    if (name && prefix) declared.set(`${prefix}.${name}`, "settings.yaml");
    for (const child of node.children ?? []) walk(child, prefix);
  };
  for (const form of doc?.spec?.forms ?? [])
    walk(form.formSchema ?? [], form.group ?? "");
  return declared;
}

const declared = await parseSettings();
const readPaths = new Set();
for (const [, text] of corpusByFile) {
  for (const m of text.matchAll(/theme\.config((?:\?\.\w+)+)/g)) {
    readPaths.add(m[1].replace(/\?\./g, ".").replace(/^\./, ""));
  }
}
/** 读取的路径必须在声明里（group 级或被更细的声明覆盖都算合法） */
for (const path of readPaths) {
  const ok =
    declared.has(path) ||
    [...declared.keys()].some((d) => d.startsWith(`${path}.`));
  if (!ok)
    errors.push(
      `settings.yaml 未声明却被读取: theme.config?.${path.split(".").join("?.")}`,
    );
}
/** 声明的字段必须在源码里出现过叶子名（group 级字段可能是容器，跳过） */
for (const [path, line] of declared) {
  const leaf = path.split(".").pop();
  const isContainer = [...declared.keys()].some((d) =>
    d.startsWith(`${path}.`),
  );
  if (isContainer) continue;
  const rx = new RegExp(`(?<![A-Za-z0-9_])${leaf}(?![A-Za-z0-9_])`);
  if (!rx.test(corpus)) {
    errors.push(
      `settings.yaml:${line} 的字段 "${path}" 在源码里从未被读取（死设置）`,
    );
  }
}

/* --------------------------- 3. theme.yaml 契约 --------------------------- */
const themeYaml = await readFile(join(ROOT, "theme.yaml"), "utf8");
const settingName = themeYaml.match(/^ {2}settingName:\s*"([^"]+)"/m)?.[1];
const configMapName = themeYaml.match(/^ {2}configMapName:\s*"([^"]+)"/m)?.[1];
const themeVersion = themeYaml.match(/^ {2}version:\s*"([^"]+)"/m)?.[1];
const settingsYamlHead = await readFile(join(ROOT, "settings.yaml"), "utf8");
const settingsMetaName = settingsYamlHead.match(
  /^metadata:\n {2}name:\s*(\S+)/m,
)?.[1];
if (!settingName) errors.push("theme.yaml 缺少 settingName");
if (!configMapName) errors.push("theme.yaml 缺少 configMapName");
if (!themeVersion)
  errors.push("theme.yaml 缺少 version（构建期 ASSET_VERSION 依赖它）");
if (settingName && settingsMetaName && settingName !== settingsMetaName) {
  errors.push(
    `theme.yaml settingName(${settingName}) 与 settings.yaml metadata.name(${settingsMetaName}) 不一致`,
  );
}
const customFiles = [...themeYaml.matchAll(/^ {8}file:\s*"([^"]+)"/gm)].map(
  (m) => m[1],
);
// 源码级：customTemplates 指向的模板必须有同名页面 src/pages/<name>.astro，
// 否则主题包安装后「自定义模板」下拉里会出现一个永远渲染不出来的项。
for (const file of customFiles) {
  const pageName = file.replace(/\.html$/, ".astro");
  const pageExists = await stat(join(ROOT, "src/pages", pageName)).then(
    () => true,
    () => false,
  );
  if (!pageExists) {
    errors.push(
      `theme.yaml customTemplates 的 "${file}" 没有对应页面 src/pages/${pageName}`,
    );
  }
}

const templateDir = join(ROOT, "templates");
// 产物级校验只在 --built 下做：`pnpm check` 在 build 之前运行，此时 templates/ 是上一次的
// 陈旧产物（历史故障：删掉入口后，旧模板里的引用会让 check 误报/漏报）。
const hasTemplates =
  CHECK_BUILT &&
  (await stat(templateDir).then(
    () => true,
    () => false,
  ));
if (CHECK_BUILT && !hasTemplates) {
  errors.push("--built 模式下 templates/ 不存在，请先执行 astro build");
}
if (hasTemplates) {
  for (const file of customFiles) {
    const builtExists = await stat(join(templateDir, file)).then(
      () => true,
      () => false,
    );
    if (!builtExists) {
      errors.push(`theme.yaml customTemplates 指向不存在的构建产物: ${file}`);
    }
  }
}

/* ------------------------- 4. 模板 → 经典脚本入口 ------------------------- */
if (hasTemplates) {
  const templateFiles = await walk(templateDir, [".html"]);
  const assetEntries = new Set(
    (await readdir(join(ROOT, "src/scripts/assets")))
      .filter((f) => /\.(ts|js)$/.test(f) && !f.startsWith("_"))
      .map((f) => f.replace(/\.(ts|js)$/, ".js")),
  );
  const vendorEntries = new Set(
    (await readdir(join(ROOT, "src/scripts/vendor"))).map((f) =>
      f.replace(/.*?\.(ts|js)$/, (m) => m),
    ),
  );
  const referencedAssets = new Set();
  for (const file of templateFiles) {
    const text = await readFile(file, "utf8");
    for (const m of text.matchAll(/assets\/([A-Za-z0-9_.-]+\.js)/g))
      referencedAssets.add(m[1]);
  }
  for (const name of referencedAssets) {
    // 只校验经典脚本（无 hash 的固定文件名）；Vite/Astro 产出的 module chunk
    // 形如 page.DsaWZpem.js / Search.CTqNwzOo.js，入口在 src 里由 Astro 解析，不在此列
    const isViteChunk =
      /\.[A-Za-z0-9_-]{8}\.js$/.test(name) ||
      name.includes("astro_type_script");
    if (isViteChunk) continue;
    if (!assetEntries.has(name) && !vendorEntries.has(name)) {
      errors.push(`模板引用了没有构建入口的经典脚本: assets/${name}`);
    }
  }
}

/* ----------------------- 5. Halo 模板/设置契约 ----------------------- */
// Halo 2.26 用 Thymeleaf 3.1：请求对象不再暴露，出现即运行时炸
const FORBIDDEN_THYMELEAF = [
  "#httpServletRequest",
  "#httpServletResponse",
  "#request",
  "#response",
  "#session",
  "#servletContext",
];
for (const [file, text] of corpusByFile) {
  for (const token of FORBIDDEN_THYMELEAF) {
    // 只查模板内联表达式与 th:* 属性，注释里的说明不算
    if (new RegExp(`\\$\\{[^}]*${token.replace("#", "#")}`).test(text)) {
      errors.push(
        `Halo 2.26(Thymeleaf 3.1) 不提供 ${token}，但 ${file} 仍在表达式里使用`,
      );
    }
  }
}

// settings.yaml 的 $get(<id>) 是 FormKit 联动条件：引用的 id 必须真实存在，否则表单条件永不生效
const settingsText = await readFile(join(ROOT, "settings.yaml"), "utf8");
const declaredIds = new Set(
  [...settingsText.matchAll(/^\s*id:\s*([A-Za-z0-9_]+)\s*$/gm)].map(
    (m) => m[1],
  ),
);
const referencedIds = new Set(
  [...settingsText.matchAll(/\$get\(([A-Za-z0-9_]+)\)/g)].map((m) => m[1]),
);
for (const id of referencedIds) {
  if (!declaredIds.has(id))
    errors.push(
      `settings.yaml 的 $get(${id}) 引用了不存在的 id（表单联动条件不会生效）`,
    );
}

// annotation-setting.yaml 声明的字段必须真被模板读取（否则后台填了不生效）
const annotationText = await readFile(
  join(ROOT, "annotation-setting.yaml"),
  "utf8",
).catch(() => "");
for (const m of annotationText.matchAll(/^\s*name:\s*([A-Za-z0-9_]+)\s*$/gm)) {
  const field = m[1];
  if (!new RegExp(`#annotations\\.get\\([^)]*'${field}'`).test(corpus)) {
    warnings.push(
      `annotation-setting.yaml 声明的字段 "${field}" 没有任何模板读取`,
    );
  }
}

/* --------------------------------- 输出 --------------------------------- */
for (const w of warnings) console.warn(`[contracts] 警告: ${w}`);
if (errors.length) {
  for (const e of errors) console.error(`[contracts] 失败: ${e}`);
  console.error(`[contracts] 共 ${errors.length} 项不满足契约`);
  process.exit(1);
}
console.log(
  `[contracts] 通过：词条 ${allKeys.size} 条（${unusedKeys.length} 条未引用）、设置字段 ${declared.size} 个、模板 ${customFiles.length} 个、资源引用 ${hasTemplates ? "已校验" : "跳过（先构建）"}`,
);
