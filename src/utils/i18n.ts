export type I18nWindow = Window & {
  i18nResources?: Record<string, string>;
  __etherealI18n?: (key: string, fallback: string) => string;
};

/**
 * 取一条词条文案；缺失 / 未解析（`#{...}`、`??key_locale??`）时用调用方兜底。
 *
 * 语义单点在 Layout.astro 内联注入的 `window.__etherealI18n`（head 里先于任何经典
 * 脚本执行，内联脚本与打包脚本共用同一份判定）。这里不复制一份资源读取逻辑，
 * 否则两处判定迟早漂移（历史上就出现过只识别 `#{` 不识别 `??` 的分叉）。
 * 万一注入缺失（例如脚本被单独引用），直接回落调用方提供的兜底文案。
 */
export function t(key: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const injected = (window as I18nWindow).__etherealI18n;
  return typeof injected === "function" ? injected(key, fallback) : fallback;
}
