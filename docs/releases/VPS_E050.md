# mily-os E050 发布与回退

此包只从 `e049-8991974bfd505950d7657794` 切换至 `e050-c6ef1ebff0667346cead9d03`，构建于 2026-12-22 17:02:52 UTC+8。Debian 12 amd64 归档 SHA-256 为 `89a202bdc68410d79b4d788c43f2b87f155b623a4502f943fe062f70896683f7`。

新版提供侧栏、紧凑总览、近期检查记录、业务卡片和移动导航。未知、零样本和过期单独显示。登录和修改密码沿用原账号。保留 vite-ai 的基础采集、测试授权、公众号队列、企微机器人以及原 AI 定时计划。无需登录 vite-ai 或提交 API Key。

## 发布

仅在维护 Mac 上操作一次。完整仓库可双击 `scripts/release/e050/Publish-mily-os.command`。在 SSH 提示处输入 mily-os 服务器密码，终端不回显。仓库向导把脱敏结果写入 `.local/e050/`。

独立操作包解压后进入 e050-platform 目录，使用以下等效命令。两种方式任选一种。

```bash
bash field.sh verify &&
bash field.sh publish
```

发布会上传验签，核对现有版本和资源，短暂停写并校验升级副本，切换后检查页面、授权、费用摘要和 AI 定时器。若已是目标版本，核对状态即可。中断或末尾检查报错时先确认生效版本，避免重复切换。

## 核对

```bash
bash field.sh status
bash field.sh usage-status
bash field.sh ai-status
```

确认 activeRelease 为 E050 且 pageDigestVerified 为 true。检查测试计划、公众号及机器人登记和各自最近入库时间。定时器启用和已有入库记录都无法证明切换后有新入库。完整仓库可运行 `pnpm --silent platform:e050:public`，逐字节核对公网首页、样式和脚本。浏览器刷新后查看页脚及生产业务卡片。未登录的资源核对不覆盖登录、生产健康或全天容量。

## 回退

仅在确认目标版本异常、当前仍为 E050 并批准回退后执行。回退短暂停写并切回 E049，保留现有数据库。切换前核对近期入库，结束后用 E049 操作包确认版本和授权。不要重签、重装采集器或重置 AI 密钥。

```bash
bash field.sh rollback
```

升级副本用于故障恢复，不能单凭副本校验推断整机灾备可用。发生恢复失败请保留现场与本机记录。
