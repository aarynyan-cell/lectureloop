# Ollama 本地模型

## 本地版（推荐）

安装 https://ollama.com/download ，启动 Ollama，然后运行：

```sh
ollama pull qwen3:8b
# 可选：较小的实时翻译模型
ollama pull qwen3:4b
```

运行本仓库的启动脚本，进入“设置 → AI 与模型 → Ollama 本地模型”，检测、选模型、测试并启用。
笔记与翻译可以选择不同模型。本地笔记使用简洁的概览、主题分段和要点结构，不生成额外公式/概念栏目；复杂内容请回听原文核对。8B 下载约 5.2GB；4B 约 2.5GB。内存较少的机器先试 4B，模型切换和并行运行其它程序也会影响速度。不要把内存数字当作性能保证。

本地版默认从同源 `/api/ollama/tags`、`/api/ollama/chat` 访问固定的 `127.0.0.1:11434`，不需要 API key。只提供发现和对话，不提供远程下载、删除模型等管理操作。推理使用 8K 上下文和受控输出长度；长课文自动分段。仅列出本地模型，过滤 cloud 模型。

## 从在线版连接本机

先退出已经占用 11434 端口的 Ollama 服务，再启动一个只允许自己的站点来源的服务。macOS / Linux：

```sh
OLLAMA_HOST=127.0.0.1:11434 OLLAMA_NO_CLOUD=1 OLLAMA_ORIGINS=https://lt.multape.workers.dev ollama serve
```

PowerShell：

```powershell
$env:OLLAMA_HOST = '127.0.0.1:11434'
$env:OLLAMA_NO_CLOUD = '1'
$env:OLLAMA_ORIGINS = 'https://lt.multape.workers.dev'
ollama serve
```

自己部署时，把来源改为自己的完整站点 origin（协议 + 域名 + 可选端口，无路径）。不要使用 `*`。当浏览器请求本地网络权限时，仅为你信任的 LectureLoop 站点允许。浏览器策略有差异；如果连接失败，直接运行本地版更简单。Cloudflare 服务器无法访问用户电脑的 localhost，本地请求不会走云端中继。

## 数据与使用

- 选择 Ollama 后，相关 AI 文字请求发到本机，失败不会偷偷改用云 API。
- 浏览器原有的云模型配置会保留，可以明确切换回来。
- Ollama 服务关闭后应用会显示连接错误；重开服务后继续已有任务。
- 为课堂选择较小翻译模型；长笔记整理适合课后进行，避免与实时翻译争用同一模型。
- Ollama 是文字模型运行环境；这里没有集成本地 Whisper。麦克风识别与音频转写的联网规则独立于文本 AI。

官方资料：[环境变量与允许来源](https://docs.ollama.com/faq)、[原生 Chat API](https://docs.ollama.com/api/chat)、[Qwen3 8B](https://ollama.com/library/qwen3:8b)。
