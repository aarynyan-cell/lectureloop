# 部署与分享

## 自己本地使用

运行根目录启动脚本，或 `cd app && npm ci && npm start`。默认只监听 `127.0.0.1:8787`。无需 `.env` 即可在网页设置自带密钥或 Ollama。可选服务端 Claude/Google 配置见 `app/.env.example`。

不要把带服务端密钥的 Node 服务直接暴露给公网：它没有用户认证、账单隔离或多人数据账户。分享静态版更合适，每位使用者自行配置模型。

## Cloudflare Workers 静态站点

1. Fork 或克隆本仓库。
2. 修改根目录 `wrangler.jsonc` 的 `name` 为自己的项目名。
3. 安装当前受支持的 Wrangler，并登录自己的 Cloudflare 账户。
4. 在仓库根目录执行：

```sh
npm --prefix app run package:extension
npx wrangler login
npx wrangler deploy --dry-run
npx wrangler deploy
```

配置中 `main` 指向 `app/worker/index.js`，静态目录为 `app/public`。`/relay` 走 Worker，其余使用静态资源；`_headers` 提供内容安全策略。没有放入共享模型密钥。确认部署地址 `/version.json` 是预期版本，再刷新页面。

维护本项目现有公开演示 `https://lt.multape.workers.dev/` 时，需显式使用 `npx wrangler deploy --name lt`，预检同样添加 `--name lt --dry-run`。仓库默认名称 `lectureloop` 与正式 Worker `lt` 不同，直接按默认名部署不会更新这个正式地址。自行部署者应使用自己的 Worker 名称。

也可连接 GitHub 自动部署，部署命令为 `npm --prefix app run package:extension && npx wrangler deploy`，根目录为仓库根目录。本仓库的 GitHub Actions 只负责测试，不默认申请你的 Cloudflare token。

中继只允许登记的公开 API 主机，转发当前用户请求中的密钥并保留 Retry-After/配额响应头；不支持 localhost、任意 URL 或模型管理。公共 demo 的维护者/托管方在中继链路上具有技术访问能力，完全自主使用请自行部署。

静态托管也能使用浏览器直连的服务商；若托管不支持 Worker `/relay`，需要跨域中继的服务商不可用。在线页面连接 Ollama 是浏览器直接访问自己电脑，而非服务器访问 localhost。

## 备份与升级

部署不会迁移或删除浏览器 IndexedDB。更换站点域名/端口则会出现独立的新数据空间。先从原地址导出完整 ZIP 备份，再在目标地址导入；导入会替换目标已有数据。

浏览器缓存需刷新。处理中的 AI 任务建议先暂停，更新后继续；提示词版本变化可能要求重新处理分段。需要回滚时可回滚代码并重新部署，先备份重要课程。

自部署看剧扩展需同步设置允许的工作区来源和弹窗选项，见[看剧说明](WATCH.md)。
