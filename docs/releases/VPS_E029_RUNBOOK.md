# E029 微搭AI双机发布手册

适用版本 `0.1.0-alpha.1-test.e029`，目标 `vite-ai/production`。这是一次有界的现场验证。B 继续运行 E025，A 使用 E021 的采集程序。新工具负责业务登记、分发安装身份和验证两路回执。不会开通持续采集、告警或审批提醒任务。

[平台 B 操作与回退](VPS_E029_B.md) · [业务 A 安装、上报与回退](VPS_E029_A.md) · [本机验证与限制](../acceptance/P0_E029_RELEASE_2026-12-16.md)

## 1. 准备

在 Mac 终端操作。先关闭正在反复刷新平台页面的窗口。确认两台主机 SSH 主机密钥已由管理员核对，原有 root SSH 登录仍可用。不要关闭主机密钥校验。密码只在 SSH 提示时输入。Mac 需要 Python 3、SSH 和 OpenSSL 3。所有步骤从同一个本机发布目录执行，切换终端后重新进入目录。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e029-vps
bash field.sh verify
```

应看到 `Verified B`、`Verified A` 和两个完整摘要。核对本机 `hosts.json` 对应的主机。两个地址、发布脚本及包摘要均绑定到本机签名索引。任何校验失败先停止。只有 `upload` 向对应机器上传它自己的包，自动校验公钥指纹、签名和清单，再解到 `/opt/mily-e029-角色-摘要前16位`。无需另外执行 scp，不上传 Mac 发布目录、源码、签名私钥或数据库。

| 阶段 | Mac 命令 | 成功条件及影响 |
| --- | --- | --- |
| B1 | `bash field.sh B upload` | Debian 12 amd64，已有 E025。只安装管理文件 |
| B2 | `bash field.sh B preview operator` | 首次预览列出 register、grant、install、configure。当前服务保持运行 |
| A1 | `bash field.sh A upload` | Debian 13 amd64，存在微搭AI角色目录 |
| A2 | `bash field.sh A install` | 安装专用采集账号和离线软件包。首次 initialized 为 false |
| A3 | `bash field.sh A check` | 3002 归属正确，专用账号 service、live、ready 均为 pass，tls 为 verified。未上报 |
| B3 | `bash field.sh B enroll operator` | **进入维护窗口**。短暂停止 B，自动备份和切换，重启后检查身份、监听及 HTTPS。记录最终结果的 transaction |
| B4 | 浏览器重新登录 B | 原 test 保留，新增 production。未上报前应为已登记、0/5 |
| 交接 | `bash field.sh transfer "$TX"` | 见下方输入方法。依次向 B、A 验证 SSH。只在内存中转交凭据，A 返回 initialized 为 true |
| A4 | `bash field.sh A once` | 发送真实主机和主服务两路样本，仅一次 |
| 验收 | `bash field.sh A status` 和 B 浏览器 | 核对队列及新鲜证据，180 秒内读回 |

若实际管理员账号不同，两处 `operator` 必须一起换成已核实的内部账号。命令逐条执行，未达到上一行成功条件不要继续。B 登记期间微搭AI主服务继续运行。B 单独备份、轮换和回退也会短暂停止监控平台。

## 2. 登记成功后的凭据交接

B3 最终 JSON 同时出现 `changed=true`、`backupVerified=true`、`identityReady=true`、`https=200` 时，复制其中 32 位小写十六进制 `transaction`。它是本次操作的编号。不要使用预览的 64 位 revision，也不要复制令牌。先完成 B4。Mac 运行以下两行，按提示只输入该编号。

```bash
read -r -p 'B 登记成功的 transaction > ' TX
bash field.sh transfer "$TX"
```

先 B 后 A，密码提示可能出现两次。A 应返回 `initialized=true`、`reported=false`。传输中断可用相同编号重试，已撤销或已轮换的令牌会被拒绝。若重试时 B 提示 `alreadyEnrolled=true`，原安装不变，应使用第一次签发成功的编号。不要把新备份的编号当成首次签发编号。

## 3. 确认首条真实样本

在 Mac 逐条运行。不要循环调用。

```bash
bash field.sh A once
bash field.sh A status
```

打开 [米立AI控制台](https://mily.midimily.com:8447/)，在 **微搭AI · vite-ai / production** 行，先点“查看主机采集”，再点“查看服务与任务”。不要使用合成监控快照验收。主机应有 5/5、采集时间、证据 ID。主服务应有 3 项新鲜数据，审批提醒相关 4 项仍缺少摘要，应用整体可能为未知。查看服务、live、ready 的逐项结果，覆盖数不能代替业务健康。

上报只执行一轮。180 秒后重新点击对应视图，旧样本应标记为 expired，等待不会自动补报。test 的旧状态保持独立。记录两条命令的 JSON 和生产环境两个视图的时间、覆盖和原因即可，勿回传凭据、数据库、全量日志或账号信息。

## 4. 中止和回退

尚未执行 B3 时不涉及 B 数据变更。A 若已安装，可用 A 手册的归档命令退出。B3 之后要撤销本次接入，先按 A 手册停止后续试验并归档，再按 B 手册撤销访问和采集授权。不要恢复旧 E024 实例，不要重跑 init。B 启动失败、误操作、凭据丢失及重试边界均见 [B 手册](VPS_E029_B.md)。
