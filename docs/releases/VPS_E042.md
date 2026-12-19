# E042 · 平台月限额、智能诊断和冷恢复核对

2026-12-19 · 维护人在 Mac 手动操作。只改 B（64.176.43.239，Debian 12 amd64），A（119.29.100.138）无需操作。使用已核验主机密钥的 SSH，会提示 B 的登录密码。所有步骤均无需 OpenAI Key，无需新建账本，不会发起付费请求或外部通知。

| 核对项 | 固定值 |
| --- | --- |
| 当前允许升级 | E038 `e038-d7ab1f6d10314276799f3974` 或 E041-B `e041-d28893078c0d57e2c3b3dc33` |
| 依赖 | 原 E025 运行环境、E031 轮换、已签名 E038 目录、原 E041-A R2 或 R3 工具与私有费用库。若已有 E041-B 汇总服务，保留该版本目录 |
| 网页版本 | `0.1.0-alpha.1-test.e042` · `e042-90577ec204895ece92b71553` |
| 构建 | 2026-12-19 20:57:06 UTC+8 |
| 平台 tar.gz SHA-256 | `dd421d12140cb3adeed079e6c706bf7589c577d9291c0a6ced0e2886c7379a7a` |
| 费用程序 | E041-A R3。签名操作包内已附差量，无需手动上传 42 MiB 运行时 |

## 1. 先更新限额，平台不停机

在 Mac 进入解压后的 e042-platform，或直接用本项目目录。先结束尚在进行的试验，更新期间不要在其他窗口发起调用。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e042-platform &&
bash field.sh verify &&
bash field.sh limit
```

- 应看到 `Verified E042 offline` 和上表对应版本、摘要。接着只替换 B 的 `/opt/mily-e041a/p0/analysis/cost.mjs` 和文件清单。检查原 R2 的全部文件，先替换计费模块，再更新清单。中断后可对同一目录重复执行 `limit`。不删除或迁移数据库。
- 检查 `limitNanoUsd=10000000000`、`warningThresholdNanoUsd=6000000000` 和进程实例未变。若当月只有 12 月 19 日的合成试验，应有 calls=1、settledNanoUsd=444000、remainingNanoUsd=9999556000。若已有其他调用，以当前账本为准。有 pending 就保持停用，先核对费用。出现原版不符、文件损坏或账本丢失应停止并核对，禁止重新建账。
- 当月已结算金额达到 6 美元时预警，按旧比例 60% 设置。每个 UTC 自然月所有平台项目共享 10 美元。下次调用按输入上界与最大输出预留，超过剩余即拒绝，恰好用满后停止当月新调用。月初按 UTC 00:00 重新计额，任何月份的待核请求都继续阻止调用。历史高于 10 美元仍保留，余额按零显示。合成入口每天 1 次、0.01 美元上限仍有效。
- 限制只约束通过此平台账本的调用。服务商后台同一 Key 的其他客户端、人工调用和其他费项不受此程序控制。程序不删除服务商的 Key。实际账单请与服务商核对。旧网页可能仍显示历史规则，先以本步回执为准。

## 2. 发布网页

网页与接收端会短暂停止。确认 B 维护窗口后再执行本节。需要保留本次运行的连续性证据时，先在项目根目录执行 `pnpm --silent platform:e039:observe`（E038）或 `pnpm --silent platform:e041:observe`（E041-B）。新进程的 24 小时观察与轮换验收重新计时。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e042-platform &&
bash field.sh publish
```

- 发布会上传、验签、检查 R3 计费程序、旧平台及原有授权，确认只读费用汇总可读。切换前短暂停 B、备份实例和已有 E031 归档，切换只读应用目录，再检查 HTTPS、身份、页面摘要、收数和费用定时器。在 E041-B 上会复用已验签且代码一致的原汇总单元。
- 保存 `backupVerified=true` 对应的 32 位 transaction。该回执表示切换前副本已创建。已在 E042 再次执行 publish 时可以直接返回 alreadyActive，不会再生成副本。
- 成功应含 `selected` 或 `activeRelease` 等于上表版本，`identityReady=true`、`https=200`、`pageDigestVerified=true`，以及 `timer=active`、`snapshot=readable`、`modelRequests=0`。这只证明本机检查和汇总读取。若失败先看第 5 节，不连续重发。

## 3. 登录和收数验收

访问 [米立 AI](https://mily.midimily.com:8447/)，核对页脚。用 operator 登录后选择 vite-ai / production。

1. 在「智能诊断」看优先核查、核对证据与补充接入，展开判断依据。按当前授权每 60 秒读一次，切换业务、撤权或证据到期会清除旧结果。只使用本地规则，未向模型发送生产证据。就绪探测未启用或任务摘要缺失仍计未知。
2. 在「AI 用量与费用」核对本月、上月、模型和每日用量。若当月仅有已确认的首次试验，输入 202、输出 65、估算 $0.000444、剩余 $9.999556。费用为平台总额，普通业务账号无权读取。摘要每 90 秒生成，页面每 60 秒刷新，到期或缺失会提示不可用。
3. 在「接入诊断」「历史趋势」核对主机和应用的入库时间继续推进。以下均为 Mac 上的只读核对，最后一条会分别连接 B 和 A。退出 2 或 hold 表示仍有门槛未通过，保持审批摘要常驻关闭。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os
pnpm --silent platform:e042:observe
pnpm --silent platform:e042:continuous check 1848
```

## 4. 可选的冷恢复演练

使用第 2 节 E042 发布时产生的 transaction，避免再停服务。若需要更新的副本，仅在另一个短停窗口执行 `bash field.sh backup` 并使用新的 transaction。不要在 B 繁忙、磁盘紧张或模型请求进行中执行。全程保持原服务作为唯一在线写入者。以下命令在 Mac 的同一终端执行。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e042-platform
printf '输入备份的 32 位 transaction > '
read -r TX
bash field.sh cold-seal "$TX"
```

核对 `isolated=true`、`restoreVerified=true`、`started=false`、`verifiedDatabases`、`archivesVerified`、两路 `lastReceived` 和 `costs.ledger=matched_at_check`。归档数可为零，表示备份时没有保留批次。把返回的 `costs.pin`（64 位十六进制）和 TX 另存于 Mac 受控位置，不要用同一台 B 上临时重算的值代替已经保管的摘要。

```bash
printf '输入首次封存的 costs.pin > '
read -r PIN
bash field.sh cold-check "$TX" "$PIN"
```

- 平台副本位于 B 的 `/srv/mily-platform-e025/e029-<TX>/`。核验原清单，解压并验证已保留归档的来源、720 条记录及逐行摘要。在临时目录检查身份、监控、接收和趋势库，若存在扩展资源库则一并验证。使副本会话、票据和采集授权失效，检查后销毁临时目录。归档不重新灌入接收库。
- 费用库由独立账号在断网受限进程内读取，仅首次封存时复制到 `/var/lib/mily-analysis/cold-<TX>/cost.sqlite`。按 TX、实例与归档清单、费用副本绑定校验，前后对照在线账本与预警队列。费用快照时间是执行 cold-seal 的时刻，与停机备份有时间差。任何后续费用或队列变动均可能使旧核对失败，禁止覆盖原副本或用旧账本恢复额度。pending=true 时继续暂停付费。
- 保留原始回执中的备份年龄与演练耗时。此处只验证 B 本机副本，未验证异地可取回、整机重装、原写入端封锁、最新人员撤权、TLS 重签、通知或入口切换，不能将耗时当作实测 RTO。副本含敏感状态，禁止提交仓库或贴进聊天。持久备份占盘独立于 E031 的自动轮换。

## 5. 异常和回退

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e042-platform
bash field.sh status
bash field.sh usage-status
```

切换失败会尝试恢复原运行版本。仍在 E038 或 E041-B 时，E042 专用 usage-status 会拒绝。必要时用项目根目录的 `bash scripts/release/e034/diagnose.sh` 只读识别运行版本。明确需要退回 E038 时才用以下命令。

```bash
bash field.sh rollback
```

若切换中断且服务无法正常启动，已确认 E038 完整后可执行 `bash field.sh recover`。显式回退目标固定为 E038，移除对应费用汇总单元。原始收数和费用账本保留，R3 的 10 美元限制继续生效。不要对在线实例手工覆盖数据库。
