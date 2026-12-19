# E043 · E042 上线复查和冷恢复回执

E044 起，E042 双机复查使用微搭 AI 签名包 v1.3。按[最新交接手册](../integration/E044_TEST_HANDOFF.md)区分当前进程和历史窗口，首次 test 授权会重启 B。

适用于 `e042-90577ec204895ece92b71553`。维护人在 Mac 的 mily-os 项目根目录执行。保留原签名目录 `artifacts/e042-platform`。无需再发布、重启、重建费用库、输入 OpenAI Key 或在 A 安装软件。

## 1. 当前只做一次复查

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os &&
pnpm --silent platform:e043:check
```

1. 先验本地 E042 的签名、版本和操作程序，再从 Mac 通过 HTTPS 逐一核对首页、app.js、style.css 的摘要和目标 B 地址。未登录。单独复核公网用 `pnpm --silent platform:e043:public`，离线验签用 `pnpm --silent platform:e043:verify`。
2. 提示时在终端输入 B（64.176.43.239）的 SSH 密码。只连一次，全程不切换版本。先后核对同一进程、身份服务、本机 HTTPS、实际页面、收数、趋势和轮换。不同次启动的记录分开判断。
3. E042 签名程序核对 R3 月限额模块、费用定时器和文件权限。B 上网页账号读已生成的摘要，独立分析账号按只读事务读取本月及上月账本。比较每日分模型统计和未决状态。Mac 保存核对结论及当月总数，不保存调用记录、模型明细、凭据或原始 SSH 输出。
4. Mac 保存 `.local/e043/reviews/时间.json`。成功取得报告时退出 0。查看最后一行的 `review` 与 `gaps`，有报告不代表验收通过。版本、签名、时间或 SSH 失败时不会补造报告。可先按 [E042 异常检查](VPS_E042.md)分别运行 status 与 usage-status。

| 读到的结果 | 含义和后续动作 |
| --- | --- |
| 公网三项 matched | 取证时 Mac 能访问该版本。仍需 operator 登录查看费用和智能诊断。peer_unconfirmed 表示地址不符，单独检查本机网络或代理 |
| costs.state 为 matched | 本次账本与网页数据源一致。UTC 月上限 10 美元，结算估算达到 6 美元预警。仅有已确认的 12 月试验时应有输入 202、输出 65、估算 0.000444、余额 9.999556 美元 |
| budgetHold 为 true | 余额为零或有待核调用，保持停用。预算有余额时仍需通过最坏费用预留、日限额和单次授权。服务商其他客户端的消费不在本账本内 |
| cost_mismatch、cost_stale | 可能正值账本变动或 UTC 换日。等待一次 90 秒汇总后重新检查。持续不一致、cost_unavailable、cost_invalid 或 review_known_trial 时保留账本，暂停付费并核对定时器与原始试验回执 |
| day_short 或 rotation_missing 开头 | 等待当前进程积累至少 24 小时及主机和应用各自自然轮换。每路达到 3,600 条时触发轮换，正常归档 720 条。不要为凑数补传或重发版本 |
| arrival_gap、day_window_anomaly、no_recent 等 | 查看两路最近入库年龄、压力、样本缺口、轮换和 24 小时趋势。应用健康和审批任务仍需另查 |
| review 为 observed | 仅表示本轮脚本要求的观察项已取得。真实登录、低配容量、常驻审批、外部告警和冷恢复另行验收 |

在 [米立 AI](https://mily.midimily.com:8447/) 用 operator 选微搭 AI 的 production，核对「AI 用量与费用」的月份、调用次数与余额，并在「智能诊断」确认每条判断能看到对应证据。业务账号的授权不自动包含平台费用权限。无需粘贴 Cookie、登录密码或 Key。

B 的连续性与自然轮换证据齐全后，再在同一 Mac 运行以下只读双机核对。按顺序输入 B、A（119.29.100.138）密码。1848 是历史试采序号，不能用这次现场报告代替原试采。

```bash
pnpm --silent platform:e042:continuous check 1848
```

`hold` 和退出 2 表示需核对具体缺口。保持审批采集原状态，禁止凭 24 小时单项结果自动开通常驻。此复查不会给 A 新增定时上报。

## 2. 可选，维护人在低负载时核对已存在的 E042 备份

本节独立于上方只读复查。优先使用 E042 发布时 `backupVerified=true` 的 transaction。忘记编号时运行下面命令。它只列出至多五份具有实例和归档清单的候选目录及 UTC 时间。按发布记录核对，不能据此认定最新一份可恢复。

```bash
pnpm --silent platform:e043:cold list
```

尚未封存过这笔交易时，确认 B 空间充足、没有模型调用、审批或发布操作，再运行下方命令。该步骤会在 B 保存独立费用副本，进行私有目录隔离验证，不停止平台，不覆盖在线库。已用原手册封存过的交易继续使用当时的独立摘要和 [E042 原命令](VPS_E042.md)做 cold-check。

```bash
printf '输入本次备份的 32 位 transaction > '
read -r TX
pnpm --silent platform:e043:cold seal "$TX"
```

Mac 以仅当前用户可读写的权限首次保存 `.local/e043/cold/<TX>.json`。同一编号拒绝覆盖。该文件只含副本指纹、数据库名称、费用待核标志、备份时间及两路位置等核对信息。请单独保管，不能凭该文件恢复数据。首次封存以当时 B 的副本为信任起点，无法证明封存前没有变化。

后续复核同一份副本使用下方命令，换终端时先重新输入 TX。会检查 Mac 首份指纹、B 隔离副本、两路位置、归档及当前账本是否一致。任意步骤失败都保留原始回执和副本。

```bash
pnpm --silent platform:e043:cold verify "$TX"
```

应看到 `isolated=true`、`ledger=matched_at_check`、`cutover=false`。账本更新后原校验可能失败，不要倒回旧账本来恢复预算。有 pending 时不允许付费。平台和费用的采样时点不同，备份年龄及检查耗时均不能作为灾备数据损失或恢复时间的实测。未复制生产数据到 Mac，未验证真正异地取回、重签 TLS、整机重建和接管。

研发环境的断网恢复验证见[验收记录](../acceptance/P0_E043_2026-12-19.md)。
