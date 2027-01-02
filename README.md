# Halo-Theme-Ethereal

基于 [halo-theme-fuwari](https://github.com/jiewenhuang/halo-theme-fuwari) 二次开发的 [Halo 2](https://github.com/halo-dev/halo) 博客主题，上游项目为 [AloneNanNan/halo-theme-ethereal](https://github.com/AloneNanNan/halo-theme-ethereal)。本仓库保留上游功能线，对第三方数据链路、样式拆分与构建校验做了调整。

## 环境要求

- Halo >= 2.25.0（2.28.0 起设置列表支持折叠面板编辑）
- Node.js >= 22.12.0、pnpm（仅开发构建需要）

## 安装

1. 从 [Releases](https://github.com/jeio258/Halo-Ethereal/releases) 下载主题包（`.zip`）
2. 在 Halo 后台「主题 → 安装」上传主题包

## 主要功能

- **壁纸与布局**：关闭 / 横幅 / 全屏 / 全屏透明四种模式，支持图片、视频、轮播；两栏 / 三栏切换，目录可挂左右栏
- **账户面板**：服务端判定登录态；匿名显示登录入口，已登录显示头像与站内消息；后台可关闭
- **侧边栏组件**：时间天气、一言、音乐播放器、站点统计、热门文章、目录、日历等，可排序与吸顶
- **页面模板**：首页、文章、归档、分类、标签、作者、关于、时间轴、技能、友链、图库、瞬间等，部分页面依赖 Halo 插件
- **多语言**：简体中文、繁體中文、English
- **访客样式**：主题色相、卡片样式与特效开关，开放范围由后台控制

## 外部服务

| 功能                | 服务                                       | 说明                                                             |
| ------------------- | ------------------------------------------ | ---------------------------------------------------------------- |
| IP 定位、天气、一言 | `uapis.cn`                                 | 默认数据源，免 Key；IP 定位仅走 IPv4，天气一次请求返回城市与实况 |
| 定位兜底            | `ipwho.is`、`geocoding-api.open-meteo.com` | uapis 限流或不可用时启用，英文地名经 geocoding 回译中文          |
| 欢迎弹窗 IP 定位    | 腾讯位置服务                               | 可选，配置 Key 后显示到区县；天气不读取该 Key                    |
| 音乐播放器          | `api.i-meto.com`                           | 默认 Meting 公共接口，可在后台替换                               |
| GPS 反查地名        | `api.bigdatacloud.net`                     | 仅在访客主动授权精确定位后请求                                   |

## 与上游的差异

- 时间天气与一言默认走 `uapis.cn`，IP 定位与天气合并为单次请求；保留兜底源
- CSS 按页拆分（13 个分片），启动脚本外链为 `boot.js`，首屏仅预取一张 banner
- 配置读取收敛到 `window.__themeConfig`，词条读取收敛到 `window.__t`，分页实现统一
- 引入构建期契约校验（`pnpm check` / `pnpm build`），检查词条引用与资源引用
- 组件按职责归入 10 个目录

## 开发

```bash
git clone https://github.com/jeio258/Halo-Ethereal.git
cd Halo-Ethereal
pnpm install
pnpm dev        # 监听 src/ 变更自动重建
pnpm check      # 类型与契约校验
pnpm build      # 构建并打包 zip 到 dist/
```

协作约定见 [AGENTS.md](./AGENTS.md)，贡献流程见 [CONTRIBUTING.md](./CONTRIBUTING.md)。问题反馈见 [Issues](https://github.com/jeio258/Halo-Ethereal/issues)。

## 许可证

MIT。本项目基于 halo-theme-fuwari（MIT）二次开发，保留上游版权声明：

- Copyright (c) 2024 saicaca - fuwari
- Copyright (c) 2025 Jevon - halo-theme-fuwari
- Copyright (c) 2026 楠南NanNan - Halo-Theme-Ethereal
- Copyright (c) 2026 jeio258 - Halo-Ethereal
