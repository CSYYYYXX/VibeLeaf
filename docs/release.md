# VibeLeaf 0.6.0

## 这次更新

- 论文列表、PDF 阅读器、连接设置、手机协作和投稿工作区支持简体中文与英文。在页面上点「EN」或「中文」可切换。网站和本机阅读器分别记住偏好。
- 选区默认指令、排队消息和提醒预览使用发起时的语言。切换语言不会更改论文内容、已有记录或投稿阶段的存储值。
- [英文首页](../README.md) 和 [中文首页](../README.zh-CN.md) 各自使用对应语言的操作动图与截图。

## 构建和验证

从干净目录解压源码包，使用 Node.js 24 和 pnpm 11.25.0。构建需要操作系统提供 tar。

```sh
pnpm install --frozen-lockfile
pnpm release
cd dist
shasum -a 256 -c SHA256SUMS
```

Linux 也可使用 `sha256sum -c SHA256SUMS`。输出的 `vibeleaf-source.tar.gz` 是可重新构建的项目源码，`vibeleaf-connector.tar.gz` 供用户在本机安装。两份包都解压到 `vibeleaf/`，请使用不同的父目录。镜像构建使用这两份包，详见 [部署说明](../README.zh-CN.md#部署)。

在隔离站点使用空白测试项目完成 [验收表](../CONTRIBUTING.md#验收)。核对站点用户可下载对应源码，下载包和本地的 SHA-256 一致。发布时附两份压缩包和 SHA256SUMS，保留上游署名和许可证。不要上传部署变量、账号、论文、浏览器缓存或真实会话日志。

## 从旧版升级

在原 Toolkit 的 Compose 覆盖文件中更换 Web 镜像并设置 `OVERLEAF_APP_NAME=VibeLeaf`。已有项目卷、数据库和连接 ID 可继续使用。客户端如果要沿用现有 MCP 配置，将连接程序解压到新目录、安装依赖，再把客户端配置里的启动脚本路径指向新的 `mcp.mjs`，保留原有的环境变量和登录状态目录。重新加载 MCP，关闭旧阅读器，再打开论文并重新配对。

需要回滚时恢复原 Compose 覆盖文件和旧连接程序，重新创建 Web 容器，保留数据卷。
