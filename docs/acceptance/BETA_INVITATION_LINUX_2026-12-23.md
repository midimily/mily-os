# mily-os Beta · Linux 邀请、换钥与连续接收

**2026-12-23 晚间更新**　复查时专用 Colima 实例未运行，不能确认连续观察结果，未计通过。下列记录保留当时的启动与复核计划。[邀请版上线记录](BETA_LIVE_2026-12-23.md)另行记录服务器状态。

2026-12-23 · 香港时间 · [复验手册](../integration/beta/OBSERVATION.md) · [邀请续期操作](../integration/beta/RENEWAL.md) · [下一产品试接](../plans/NEXT_PRODUCT_MONITORING.md)

**Linux 短测通过。邀请版全天观察于 12 月 23 日 12:40:48 启动，结果待核验。** 基线 `9153ca5` 加工作区修改。本机 macOS 26.6.2 arm64、Node.js 22.22.3、pnpm 10.30.1。专用 Colima 中的 Debian 12 arm64、Node.js 24.19.0、workerd 2026-11-23，非特权账号，2 核、1536 MiB、只读根目录、无对外网络、无宿主目录挂载。固定合成范围 `demo-queue/test`，仅回环 HTTPS。主机指标来自 Linux 容器视图，任务和比例为合成摘要。自动化执行，待维护人复核。

## 旧轮次与修正

[此前的直接安装观察](BETA_OBSERVATION_2026-12-23.md)以热表行数核对累计接收。核对旧版 `beta-test-1797990299747` 清单、接收器与归档源码，在相同接收实现上逐次写入 1,440 条合成记录。第 1,024 条仍全在热表，第 1,025 条只有 513 条热记录和 512 条归档，第 1,440 条为 928 条热记录和 512 条归档。旧条件从首次归档起会误判。该复现未发现样本丢失。

经授权先保存旧轮次记录并复算摘要，再单独停止旧测试容器。12:36:02 最后读回主机、任务各 172 轮，比例 12 窗口，已核对部分均准时。退出码 143，判定 `incomplete`，不计入新轮次。停止前和退出后的事件 SHA-256 均为 `60b8537648b7cffb977fcc884d4473e20e736a49ea990fb3d354ca366f37ca3b`。

[新核对逻辑](../../scripts/beta/observe-accounting.mjs)要求每轮热记录、归档块数、已归档行数分别符合预期，本轮不允许裁剪。缺字段、重放、错序、提前计时、超时、OOM、重启、续期错位或缺少撤权记录均不能取得全天通过。[回归测试](../../tests/beta-observe.test.mjs)中的模拟时钟和统计样例只用于检验判定逻辑。

## 新版隔离验证

- `pnpm --silent beta:observe rehearsal` 在本机实例完成 4 轮合成预演。首次未刷新授权范围，进入开发者提案时失败。补上发放后按本人权限重读产品列表，复测 `beta-test-1798000652991` 通过。预演不计 Linux 主机实采，资源和 OOM 留空。
- `pnpm --silent beta:observe quick --invite` 在 12:37:28 至 12:37:36 完成。三账号依次发放、申请与复核，确认新计划的清单摘要及每日 1,536 点预计用量。主机和任务各 4/4，比例 1/1，全部准时，末轮 UTC 日累计 5 点。主机五项新鲜，任务 `partial`，分母为零的投递率 `no_samples` 且数值为空。单轮采集至核对最长 259 ms，整个容器内存峰值约 297.98 MiB，退出 0，无重启或 OOM。
- 第 3 轮开始前在接入工作台接口办理续期。待切换凭据在确认前被拒绝，确认后旧凭据返回 401，重放审批返回 409。两路发送器保持流和序号，凭据换为第 2 版，计划不变。结束时先撤业务邀请，再单独撤销主机，分别核对拒收及审计。短测未跨首期授权到期时刻。
- [邀请打包](../../p0/beta/packages.mjs)使用 Node.js 写入固定列表的 ZIP 外层，保留各角色签名。制作工具包和解包时仍需要 Python 3。`pnpm --silent beta:console:check --browser` 在独立本机实例通过 31 组，包含 Chrome 下载、五包独立验签、换钥后的冷恢复以及撤权后拒绝旧快照。
- 临时本机账号、实例、签发私钥已清理。短测容器已退出，保留日志。全天观察独立使用新签发的测试制品，启动条件、五份角色包和脚本摘要一致，各轮实例、计划、凭据和时间互不合并。

## 独立复核

[脱敏短测复核包](beta-invitation-linux-quick-2026-12-23.json)包含启动标识、容器状态、顺序事件和日志摘要，无原始主机数值、用户账号、密钥或会话。可在仓库根目录执行以下命令。

```bash
pnpm --silent beta:observe verify docs/acceptance/beta-invitation-linux-quick-2026-12-23.json 3dbca770c88beb165de20f453dd6cd6830c958ef0da06e82bf767f06eab6016a
```

应得到 `quick_verified`、`offlineReplay:true`、`dayComplete:false` 和 `manualReviewRequired:true`。复算依赖独立可信的预期文件摘要，不能凭同一来源提供的文件与摘要确认签发人或容器真实性。

| 对象 | SHA-256 |
| --- | --- |
| Linux 镜像 | `8117d207d8dabdc644dfc44856cba5d064548d4e743e6e2a222e11d16529a7b0` |
| 短测 `beta-test-1798000644724` 的 release.json | `7e60e9b733d7a7f7a99e47b6a48bf249d40545a872b4f9b649f98e9c1e41c68c` |
| 短测原始事件日志 | `3a2df808a05a60530bb55d4c5cba33650eedbfe7c29129e9819943256be2b88c` |
| 全天 `beta-test-1798000772078` 的 release.json | `7ace50d2908c6517014eafb1fd688bab7f10694503de3a2163a107ec0b8f2ff9` |
| 全天接入套件 `0.5.0-beta.1` 的 release.json | `16c2cdfa6634dd7402fffbc0ae1c1e5bedef34a7278ec107c6c60f19050b7492` |
| [容器内观察脚本](../../scripts/beta/observe-guest.mjs) | `7c3e25ce4be4ed4545fdd8631d2a329d3bcea13674a8b07b15a4dbc4e4ae3271` |
| [邀请与换钥流程](../../scripts/beta/observe-invitation.mjs) | `8fec772967cc828c081354123434cb50ec96b545d7afeb889e1443dc1cfd4544` |
| [归档核对](../../scripts/beta/observe-accounting.mjs) | `3630c7151ba83ed98b25b68a32991b2cea189e76b5c6e586adbd8a40176c1f60` |
| Chrome `beta-test-1798000663777` 的 release.json | `1738c9574420c6a74de36de9d11557c6b8024169036ba6857f2e98ff06b88688` |

## 新版全天观察仍在进行

```bash
pnpm --silent beta:observe status mily-beta-observe-day-e30c88ff99c9a549
```

截至 12 月 23 日 12:43:48 已核对主机和任务各 4 轮、比例 1 个窗口，均准时，无重启或 OOM。以下时刻按本轮启动时间推算，均待现场复查。

| 香港时间 12 月 24 日 | 核对事项 |
| --- | --- |
| 00:40:48 起 | 第 721 轮确认预签、切换凭据和两路本地截止时间，保持序号和计量 |
| 05:44:48 起 | 第 1,025 轮主机写入，核对 513 条热记录和 512 条归档 |
| 12:39:48 起 | 末轮两路采集应超过首期截止 12:39:34，验证续期确实生效 |
| 12:40:48 以后 | 复查两种计时、主机和任务各 1,440 轮、96 个比例窗口、全部回执、撤权和正常退出 |

## 正式准入

- `pnpm check` 通过 575 项，失败、跳过、取消及待办均为 0。`pnpm upstream:check` 核对上游 `2b51c1983aec2d6cf31822b8d540130f38c9aaf3` 的 15 个文件及干净检出。该项不验证运行时。
- `pnpm readiness --strict` 与 `pnpm beta:readiness --strict` 均返回 2。任务报告引用有效，正式平台、标准、上报端三个版本和双方确认仍缺。本报告仅为 P0-02、P0-03、P0-06 和 P1-02 补充分项记录。

正式 P0 未通过。没有对生产发布、真实产品接入、外部通知或故障演练作任何操作。独立失联服务仍待定。测试没有验证实际业务流量、独立团队耗时、采集压力退让或真实生产端影响。
