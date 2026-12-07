/**
 * 主题配置读取（全站唯一实现）。
 *
 * 契约：Layout.astro 在 head 用 `th:inline="javascript"` 把 `theme.config` 赋给
 * `window.__themeConfig`，之后所有消费者（Vite 模块、esbuild 经典脚本、组件内联脚本）
 * 都只读这一份。这里不再自己解析 DOM JSON——历史上有过「DOM JSON + 模块缓存 +
 * 内联脚本各自 parse」三套读法，导致 setThemeConfig 对经典脚本不生效。
 */
// 配置是运行期 JSON，深层字段由各消费方自行断言（如 config?.post?.actionBar?.rewardSetting），
// 这里用 any 保持既有调用方的深层取值链不必逐层断言。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ThemeConfigRaw = Record<string, any>;

type ThemeConfigWindow = Window & {
  __themeConfig?: ThemeConfigRaw | null;
};

export function getThemeConfig(): ThemeConfigRaw | null {
  return (window as ThemeConfigWindow).__themeConfig ?? null;
}

/** 前端改配置（如在线状态 PUT 写回）后同步缓存，实现同会话内「无需刷新」的热更新 */
export function setThemeConfig(config: ThemeConfigRaw): void {
  (window as ThemeConfigWindow).__themeConfig = config;
}
