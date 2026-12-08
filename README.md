# AI 工作台 / AI Workbench

一个常驻 macOS 桌面的 AI 用量与 Agent 工作台：**用量看板 + 本机 Agent/会话 + 项目 + 知识**。

原生 Objective-C + WKWebView，无 Electron，体积约 1 MB；所有数据只留在本机。

## 功能

- **桌面便签**：无边框、可拖动、位置记忆、默认置顶；显示今日花费、余额占比、Token/请求、模型分布、实时请求流。
- **菜单栏**：显示/隐藏便签、展开工作台、刷新、连接站点、置顶、开机自启、退出。
- **完整工作台**：单页 Today feed（用量 → Agent 与会话 → 项目 → 知识 → 提醒），⌘K 命令面板，右侧抽屉。
- **数据来源**：
  - OneAPI / New API 兼容站点的用量（登录 Cookie 读 `/api/*`，或 `sk-` 令牌读 `/v1/*` 总额度）；
  - `~/.claude/sessions/*.json` 与 `~/.claude/projects/*/*.jsonl`；
  - 本机含 `.git` 的项目目录；
  - Markdown 知识库（memory / doc / research）。
- 每 5 分钟自动采集一次；数据仅写入 `~/Library/Application Support/AI 工作台/`。

## 构建

要求：macOS 13+、Xcode Command Line Tools。

```bash
git clone https://github.com/Summary22/ai-workbench.git
cd ai-workbench
bash app/build.sh
```

产物：`~/Desktop/AI 工作台.app`。首次启动会请求访问「桌面」文件夹（用于扫描项目），允许一次即可。

## 配置

首次启动会把 `config.example.json` 复制到运行时目录。手动配置：

```bash
mkdir -p "$HOME/Library/Application Support/AI 工作台"
cp config.example.json "$HOME/Library/Application Support/AI 工作台/config.json"
chmod 600 "$HOME/Library/Application Support/AI 工作台/config.json"
```

编辑 `config.json`：

```json
{
  "oneapi": {
    "base_url": "https://your-oneapi.example.com",
    "access_token": "系统访问令牌（可选；留空则只用 Cookie 或演示数据）"
  },
  "scan": {
    "projects_root": "~/Projects",
    "knowledge_roots": ["~/.claude/projects/*/memory", "~/Projects/*/doc"]
  }
}
```

- `oneapi.base_url` 必须带 `http(s)://`，不要带结尾 `/api`。
- 环境变量 `ONEAPI_BASE_URL` / `ONEAPI_ACCESS_TOKEN` 优先级高于配置文件。
- 没有可用凭据时自动使用演示数据，不会伪造真实明细。

### 连接站点

菜单栏 → **连接 OneAPI…** → 在弹出的 WebView 里完成站点登录。登录成功后应用会读取该域名的 Cookie 并复用；Cookie 失效时重新连接即可。

## 隐私

- `config.json`、`data/`、`.oneapi-cookie`、日志都已加入 `.gitignore`，不会被提交。
- 应用只在本机读写数据，不上传任何内容。
- 开源/分享前请确认没有把 `config.json` 或 `data/workbench-data.js` 的真实运行数据带进仓库。

## 目录

```
app/                 Objective-C 壳、菜单栏、便签、登录窗、构建脚本
refactor/            v2 Web 工作台（Today / 便签 / 星云背景）
scripts/             collect.py 采集器、ops_health.py、单测
data/                空种子（真实数据由采集器生成，默认忽略）
config.example.json  配置示例
```

## License

MIT
