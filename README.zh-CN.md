<p align="center">
  <img src="docs/media/wordmark.svg" width="100%" alt="VibeLeaf">
</p>

<p align="center"><strong>在 PDF 上划一句话，和写作助手讨论，再对照 LaTeX 源码看它改了哪里。</strong></p>

<p align="center">
  <a href="README.md">English</a> · 简体中文
  &nbsp; / &nbsp; <a href="#快速开始">快速开始</a>
  &nbsp; / &nbsp; <a href="#客户端兼容性">客户端</a>
  &nbsp; / &nbsp; <a href="#部署">部署</a>
  &nbsp; / &nbsp; <a href="LICENSE">AGPL-3.0</a>
</p>

VibeLeaf 用 MCP 把**自托管的 Overleaf 社区版**接到你的编程助手。选中编译后的 PDF 文字，助手就能拿到原文、页码和对应的源码位置。用 Codex 桌面端打开阅读器时，选区会直接发回打开它的那条会话。

![在 PDF 中划选一句结论，询问措辞，确认建议后查看重新编译的 PDF 和源码差异。](docs/media/zh-CN/reader.gif)

<p align="center"><a href="docs/media/zh-CN/reader.png">查看最终修改对照图</a> · 约 14 秒。动图录自实际阅读器，论文为合成样稿，助手回复和编译回执由本地测试模拟。</p>

## 从一句话改起

摘要里写着 “Longer contexts **always** improve retrieval accuracy.” 实验只测了五种长度，这里能用 *always* 吗？

1. **划选原句。** 选「讨论」并写下问题。当前会话会收到原文和 SyncTeX 给出的源码线索。图中这句话在 `main.tex` 第 18 行。
2. **核对建议。** 助手建议改为 “In our evaluation, longer contexts improved retrieval accuracy.” 你可以继续追问，或点「按建议修改」。
3. **查看结果。** 助手读取最新源码，确认原文只匹配一处再替换，随后重新编译。在「记录」里对照修改前后和新 PDF。源码版本发生变化时，写入会停止。撤回前也会核对文件，保留共同作者后续的改动。

如果已经想好怎么改，选择「直接修改」。发送这条指令就会授权助手改稿。

## 快速开始

需要已部署 [VibeLeaf Web 镜像](#部署) 的站点、论文编辑权限、Node.js 22.13 或更高版本。登录时使用 Chrome、Chromium、Edge 或 Brave。单独安装连接程序无法给 overleaf.com 添加这些功能。

**界面语言**默认跟随浏览器。中文浏览器显示简体中文，其他浏览器显示英文。点击「EN」或「中文」切换，站点和本机阅读器分别记住选择。内嵌 MCP 面板跟随浏览器。切换时论文原文和作者留言保持原样。

1. 从账号菜单进入「连接设置」，或在站点打开 `/user/agent-connections`。选择客户端，下载连接程序。
2. 解压后在目录中运行页面给出的命令。按浏览器提示登录同一账号，保留解压目录。
3. 刷新 MCP 或新开会话，让助手调用 `paper_projects`。核对项目名称和链接再打开论文。

<details>
<summary>以 Codex 为例，在终端连接站点</summary>

确保终端能找到 Codex CLI。在解压后的连接程序目录中运行以下命令，将示例地址换成自己的站点根地址。

```sh
npm install --omit=dev --ignore-scripts
OVERLEAF_BASE_URL='https://papers.example.org' node connect.mjs codex
```

在连接命令末尾加 `--print-config` 可生成手动导入的本地配置。浏览器安装在自定义位置时，设置 `OVERLEAF_BROWSER_PATH` 指向可执行文件。请妥善保管登录文件和生成的配置。

</details>

**用 Codex 桌面端**时，在准备讨论论文的会话中试试这条指令。

> 用 `paper_open` 在内置浏览器打开我的论文列表。我划选文字后，先和我讨论，等我确认再改。

**用 Overleaf 编辑器**时，编译 PDF，选中文字，指定一个连接，再点「加入待办」。让对应客户端调用 `paper_workbench` 或 `pending_pdf_tasks`。编辑器待办按连接分发，Codex 阅读器的选区则留在原会话。

## 客户端兼容性

| 客户端 | 连接参数 | 接收选区的位置 |
| --- | --- | --- |
| Codex 桌面端 | `codex` | 当前会话、编辑器待办、配对手机 |
| Claude Code | `claude-code` | 编辑器待办 |
| Antigravity | `antigravity` | 编辑器待办 |
| OpenCode 2 | `opencode` | 编辑器待办 |
| 其他 stdio MCP 客户端 | `other` | 手动导入配置后读取编辑器待办 |

每个账号可以登记多台设备、指定默认连接。支持 MCP Apps 的客户端可显示交互面板。纯文本客户端可按 ID 读取同一组待办。

Codex 阅读器需要本机 App Server 支持 `thread/read` 和实验性的 `thread/queue/*`。消息入队后，原会话已加载且空闲时才会处理，仍受原会话工具审批设置约束。Codex 已完成讨论、改稿、编译和撤回的端到端测试。其他客户端已提供配置支持，尚未逐个完成端到端验证。

## 从手机继续

<p align="center">
  <img src="docs/media/zh-CN/mobile-compose.png" width="36%" alt="在手机上划选原句并输入问题">
  &nbsp;&nbsp;
  <img src="docs/media/zh-CN/mobile.png" width="36%" alt="收到原会话的回复，核对后可确认改稿">
</p>

在电脑阅读器开启「手机协作」，手机登录同一 HTTPS 站点并打开 `/mobile`。请保持电脑唤醒、联网，让 Codex 和阅读器持续运行。

| 模式 | 发出一条留言之后 |
| --- | --- |
| 仅收集待办 | 留言在阅读器中等待，回到电脑点「发到会话」后才会投递。 |
| 原会话自动处理 | 输入电脑显示的 8 位配对码后，指令会进入原会话队列，沿用已有上下文、权限和模型额度。 |

每次开启最长 8 小时，最多自动处理 20 次。整篇论文只支持讨论。手机改稿限于能在 `.tex` 文件中唯一定位的纯文本。自动处理模式下，也可以选「自己改」，输入最终文字后直接替换并编译，无需调用模型。电脑上的阅读器只监听本机回环地址。

## 和共同作者协作

![示例论文的投稿日历、任务负责人、倒计时和本地截止时间。](docs/media/zh-CN/workspace.png)

- **投稿日历**按会议时区记录各阶段截止时间，支持 AoE，也可以导出 iCalendar 文件。
- **作者分工**把章节分给共同作者，写明验收要求，跟踪完成情况。
- **论据与出处**把结论或图表关联到参考文献、实验版本和复核说明。助手可用 `paper_workspace` 读取记录。

默认使用站内提醒。邮件和飞书需要维护者配置投递渠道，再由项目所有者启用。开发新插件时，可参考[现有模块](image/research/plugins)，声明字段后重新构建镜像。插件以受信任的服务端代码运行。详见[插件开发与通知配置](image/research/README.md)。

## 部署

VibeLeaf 为现有的 **Overleaf CE 6.3.4** 部署构建定制 Web 镜像。准备 Docker、Node.js 24 和 pnpm 11.25.0。先备份项目数据、数据库和配置，在隔离站点测试。

```sh
git clone https://github.com/CSYYYYXX/VibeLeaf.git
cd VibeLeaf
pnpm install --frozen-lockfile
pnpm release
docker build -f image/Dockerfile -t vibeleaf:0.6.0 .
```

`pnpm release` 运行测试、构建浏览器资源，在 `dist/` 下生成源码包、连接程序和 `SHA256SUMS`。登录用户可以从站点下载两个包。

<details>
<summary>可选的 TeX Live 宏包和中文排版支持</summary>

用以下两条命令替换上面的最后一条构建命令。

```sh
docker build -f image/texlive.Dockerfile -t overleaf-tex:6.3.4 .
docker build --build-arg RUNTIME_IMAGE=overleaf-tex:6.3.4 -f image/Dockerfile -t vibeleaf:0.6.0 .
```

</details>

使用 Overleaf Toolkit 时，将下列配置合并到 `config/docker-compose.override.yml`。保留原有 MongoDB、Redis 和项目数据卷。

```yaml
services:
  sharelatex:
    image: vibeleaf:0.6.0
    environment:
      OVERLEAF_APP_NAME: VibeLeaf
```

在 Toolkit 目录运行 `bin/docker-compose up -d --no-deps sharelatex`。邀请作者前，先验证登录、编译和一次选区往返。升级后请更新本机连接程序、刷新 MCP 并重新打开阅读器。

## 项目结构

| 模块 | 入口 |
| --- | --- |
| 客户端登记和 MCP 工具 | [connect.mjs](connect.mjs) · [mcp.mjs](mcp.mjs) |
| 本机 PDF 阅读和会话投递 | [reader](reader/) · [companion.mjs](companion.mjs) · [codex-queue.mjs](codex-queue.mjs) |
| 版本检查、写入与撤回 | [tasks.mjs](tasks.mjs) · [服务端处理](image/agent-tasks.mjs) |
| 编辑器划选和 MCP Apps | [PDF 选区](image/pdf-agent-task.tsx) · [workbench](workbench/) |
| 手机配对和指令转发 | [手机网页](image/mobile/) · [转发程序](mobile-relay.mjs) |

**隐私。** 选区、回复和改动记录保存在你的站点。发送给助手的内容可能进入模型上下文。请核对团队对未发表论文的使用规定，使用 HTTPS，并保留阅读器端口的本机访问限制。

[使用指南](docs/usage.md) · [发行与升级](docs/release.md) · [参与开发和验收](CONTRIBUTING.md) · [安全与隐私](SECURITY.md)

VibeLeaf 是基于 [Overleaf Community Edition](https://github.com/overleaf/overleaf) 的独立扩展，使用 [AGPL-3.0-only](LICENSE)。详见[上游与第三方声明](NOTICE.md)。
