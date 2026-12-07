/**
 * 站点绝对地址的 Thymeleaf 表达式生成（canonical / og:url 等需要完整 URL 的位置）。
 *
 * 为什么需要：`site.url` 取自后台「站点地址」，管理员常填成带尾斜杠的
 * `https://example.com/`，而页面 permalink（`/archives/xxx`）本身以 `/` 开头。
 * 直接拿 `site.url` 与页面 permalink 相加，会得到 `https://example.com//archives/xxx`，
 * 即线上 canonical 的双斜杠缺陷——canonical 是搜索引擎判重的依据，
 * 多一个斜杠就会被当成另一个 URL。
 *
 * 为什么不能逐页拼：14 个模板各拼一次，规则就有 14 份副本，任何一处漏改都会
 * 让缺陷复现；尾斜杠/前导斜杠的归一必须只有一个实现，页面只负责传路径表达式。
 */

/**
 * 去掉 `site.url` 末尾 `/` 的 SpEL 片段。
 *
 * 只用 `#strings.endsWith` + `#strings.substring`：Thymeleaf 3.1 已移除
 * `#strings.replaceAll`，且正则替换会把 `https://` 里的双斜杠一起吃掉。
 * 返回的片段可直接作为 `${...}` 内的操作数。
 */
export function siteBaseExpr(): string {
  return "#strings.endsWith(site.url, '/') ? #strings.substring(site.url, 0, #strings.length(site.url) - 1) : site.url";
}

/**
 * 生成完整绝对 URL 的 Thymeleaf 链接表达式，返回值可直接塞进 `th:href`。
 *
 * `pathExpr` 传裸表达式（如 `post.status.permalink`、`site.routes.tagsUri`、
 * 字符串字面量 `'/reward'`），不要自带 `${}`。站点 base 与 path 之间恰好
 * 一个 `/`：base 去尾斜杠，path 缺前导斜杠时补一个。
 *
 * 自检用例（等价规则：base 去尾 `/`，path 缺头 `/` 则补，然后相加）：
 *
 * | site.url                | pathExpr               | 结果                          |
 * | ----------------------- | ---------------------- | ----------------------------- |
 * | `https://a.com/`        | `/archives/x`          | `https://a.com/archives/x`    |
 * | `https://a.com/`        | `archives/x`           | `https://a.com/archives/x`    |
 * | `https://a.com`         | `/archives/x`          | `https://a.com/archives/x`    |
 * | `https://a.com`         | `archives/x`           | `https://a.com/archives/x`    |
 *
 * 即四种尾/前导斜杠组合都恰好得到一个 `/`；`site.url` 为 `/` 时 base 变空串，
 * path 仍以 `/` 开头，结果为站内绝对路径（部署在根路径时等价）。
 */
export function absoluteUrlExpr(pathExpr: string): string {
  // 不用把整串 `//` 折叠成 `/` 的写法：那会改坏 `https://` 协议部分。
  // 这里只在前导斜杠缺失时补一个，天然不会产生双斜杠。
  const pathPrefix = `(#strings.startsWith(${pathExpr}, '/') ? '' : '/')`;
  return `@{$\{(${siteBaseExpr()}) + ${pathPrefix} + (${pathExpr})}}`;
}
