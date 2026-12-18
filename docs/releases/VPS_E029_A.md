# E029 · VPS A 采集安装与单次上报

适用 Debian 13 amd64 的微搭AI业务主机。按[双机总手册](VPS_E029_RUNBOOK.md)顺序执行。全部命令在 Mac 运行，使用已有的 SSH 管理连接。A 不增加任何公网监听或防火墙规则，不修改微搭AI、数据库、nginx 或原 systemd 单元。

## A1 上传

确认 B 预览通过后执行。A 包已包含 E021 agent 和 Node 24.19.0。无需更改主机上的 Node 22。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e029-vps
bash field.sh verify
bash field.sh A upload
```

预期看到 `Verified E029 A`。校验失败不要手工解包或更改签名。已有 E028 输入目录无需清理。

## A2 安装

```bash
bash field.sh A install
bash field.sh A status
```

此步骤会在缺少时创建专用系统用户和组 `mily-collector`，不授予 sudo 或业务数据库权限。软件安装在 `/srv/mily-collector-e029/private/current`，首次会要求至少 1 GiB 可用磁盘、256 MiB 主机内存。遇到已有 `/srv/mily-collector/current`、用户带额外组或目录权限不符会停止。先查清现有部署，勿覆盖旧配置。

预期为 `role=collector`、`releaseId=e021-1796903161458`、`initialized=false` 和空队列。E029 复用已签名 E021 采集引擎。再次运行 install 不覆盖已安装配置。此时没有常驻进程，未发送数据。

## A3 专用账号检查

```bash
bash field.sh A check
```

管理员先核对 `viteai-product.service` 和本机 3002 端口的进程归属。随后专用账号只读检查 systemd、Product 的 live 和 ready，并验证到 `mily.midimily.com:8447` 的 IPv4 TLS。应看到 service、live、ready 都为 pass，tls 为 verified，reported 为 false。失败时保存脱敏结果，不开放 3002、不扩大权限。检查完成后回 [B 手册](VPS_E029_B.md)执行登记和登录核对。

| 配置项 | 固定值 |
| --- | --- |
| 生产范围 | B 通过安装凭据推导 `vite-ai/production`，A 不能自行指定 |
| 主机接口 | `https://mily.midimily.com:8447/collector/v1/host` |
| 应用接口 | 同一 HTTPS 来源的 `/collector/v1/application` |
| 主服务 | `viteai-product.service`，`product-v1`，`http://127.0.0.1:3002` |
| 任务 | `approval-notice`，`summaryFile=null`，尚无可靠摘要 |
| 信任与凭据 | Node 默认可信 CA，TLS 严格验证，令牌只写入专用账号的 0600 文件 |
| 队列 | `private/current/data` 下独立主机与应用 SQLite 队列，失败时可能保留样本 |
| 发送方式 | 只运行一次。配置的 60 秒周期仅供未来常驻模式参考，本次不自动重跑 |

## A4 交接和上报

等 B3 成功并在 B4 确认 production 登录范围。Mac 运行以下命令，按提示粘贴 B 的 32 位 transaction 编号。若已按总手册交接成功，可跳过这两行。

```bash
read -r -p 'B 登记成功的 transaction > ' TX
bash field.sh transfer "$TX"
```

Mac 按顺序打开两条经主机密钥校验的 SSH 连接。只转交正在生效的注册令牌，令牌不进入命令行、Mac 文件、剪贴板或正常终端输出。A 校验固定配置并导入令牌。同一令牌重复交接不会重新初始化。若中途断开且状态不明，先查 A status。已配置其他令牌时拒绝覆盖。

确认 initialized 为 true 后只执行一次。此步会向 B 写入真实样本。

```bash
bash field.sh A once
bash field.sh A status
```

上报前再次核对服务与 TLS。上报使用临时单元 `mily-e029-once.service`，内存上限 128 MiB、CPU 配额为单核的 10%、运行上限 120 秒，不自动重启。主机和应用各需至少一条确认，首次预期 `hostAcknowledged=1`、`applicationAcknowledged=1`、`validMetrics=5`、`queuesClear=true`。随后 180 秒内在 B 的 production 行分别查看两类真实数据。队列清空只能证明上报得到确认，应用和任务是否正常须另看证据。

- 看见 `initialized=true` 但 `liveHealth=not_checked` 是静态诊断结果。不要据此判断采集健康。
- 如果 `queued` 增长，先查网络和 B 日志。若 `paused=1`、`dropped>0` 或 `failures>0`，先停下记录结果，勿反复重试或直接删库。重试可能会发送尚未确认的队列内容。
- 待确认可控采集后才考虑后续常驻服务。现有每路 5000 条的接收上限和历史策略不足以保障长期运行。

## 备份和回退

当需要保留已安装配置及队列时，先查看状态，再执行备份。归档包含令牌，留在业务主机私有目录，不要上传。

```bash
bash field.sh A status
bash field.sh A backup
```

若需撤销安装，先等待一次性单元结束，再运行以下命令。脚本会检查单元状态，把整个 private 目录在原主机改名为 archive 开头的私有目录并打印位置。数据、凭据和已有备份保留，当前安装路径失效。不会移除系统用户或删除微搭AI文件。若安装中断且尚未初始化，可直接归档，不要求先生成配置备份。

```bash
bash field.sh A rollback
```

A 归档不会使 B 的令牌失效。彻底撤销接入还需按 [B 手册](VPS_E029_B.md)执行 B rollback。若仅轮换令牌，应执行 B rotate，随后重新运行 A install、A check、transfer 和 A once。不能把旧凭据或旧队列复制进新安装。
