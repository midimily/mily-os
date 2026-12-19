# E039-B · 在 Mac 只读核对 E038 现场

生产应用序号 `1848` 已完成首次核对。按[v1.2 双机复查操作卡](../acceptance/P0_E039G_2026-12-19.md)使用 `pnpm --silent platform:e039:continuous check 1848` 同时检查 B 与 A，不用重复执行本页命令。

若要核对其他审批提醒试采，使用[单条应用观测核对](../integration/VITE_AI_BUSINESS_FIRST.md)的 `pnpm platform:e039:approval`。下面的汇总工具只反映双路留存与运行窗口，不能定位某次任务摘要。

适用于 B（64.176.43.239）已发布 `e038-d7ab1f6d10314276799f3974` 的场景。**无需上传 E039 或登录 A。** 观察脚本只读取 B 当前的报告，不开通测试、不重启服务、不写业务数据库。操作人使用 Mac 现有的 SSH 主机信任与 E038 签名包。

## 执行

在 Mac 的 mily-os 仓库根目录运行

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os &&
pnpm platform:e039:observe
```

命令先检查已固定摘要的 E038 工具、发布索引、签名和安装包。之后通过一个 SSH 会话向 B 读取 status 和 trends，并核对前后 systemd 实例与时间。需要时只在终端输入 B 主机的 SSH 密码。若只想验证本地脚本和签名，可执行 `pnpm platform:e039:verify`，不会连接 VPS。

成功时终端先显示中文概览，再输出一行 JSON。Mac 会保存同一份脱敏 JSON 到 `.local/e039/observations/<UTC时间>.json`，不保存原始响应。可将这行 JSON 交给米立AI进行复核。不要转发密码、私密回执号或签发目录。

## 对照已有报告

Mac 仓库根目录可随时运行 `pnpm platform:e039:compare`。只读取已经保存的本地报告，不连接 VPS 或加载微搭 AI 的程序。B 取 `.local/e039/observations/` 最近两份 E038 记录。A 取同级 vite-ai-site 下 `output/deploy/viteai-observe-v1.7.2/observations/` 最新的 A 报告和独立 I/O 报告。未取得某类报告时相应结果缺省，缺少 B 报告或文件校验失败时停止。

先看两端时间。A 的 lastThree 描述最后三轮新回执和 live，hourDualStored 统计最近一小时双路新入库的轮次。B 的样本统计的是采样时能否看到最近 180 秒的入库。两者单位不同。bChange 仅表示留存净变化，跨进程或发现轮换时不计算。aIo 只描述该次独立 5 分钟窗口，未捕获跳采时不能判断跳采成因和复测效果。这份对照不能作为接入授权或业务健康证明。

## 判读

| 字段 | 如何使用 |
| --- | --- |
| evidence | observed 仅表示本次规则所需的运行和双路轮换记录可见。review_needed 时逐项看 gaps。命令正常退出只说明已取到报告 |
| serviceMinutes、restarts | 服务本次启动时长和 systemd 重启计数。命令拒绝拼接两个不同的服务实例 |
| identity | launch_event 表示看到了对应启动事件。local_probe 表示采用现有 E038 本机身份探测与监听归属校验。两者都没有验证浏览器登录 |
| streams.host、streams.application | 各路留存条数、距上次入库秒数、距离 3,600 条轮换门槛的条数。超过或等于 180 秒需检查上报。当前样本数不能证明全天连续 |
| operating.day | insufficient 表示时长不足，minimumFurtherMinutes 给出最少还需观察的分钟数。incomplete 表示存在缺口、换进程、压力或缺测。observed 还须核对当前实例、资源与轮换 |
| operating.currentMinute | sampled 已采样，pending 当前分钟仍在等待且最后采样未满 60 秒，uncertain 取证跨分钟或旧报告信息不足，unfilled 当前分钟无样本且距上次采样至少 60 秒。始终保留原始 missingMinutes |
| operating.arrivalGaps.resolution | 已发布的 E038 为 minute_samples。只能确认采样当时的新鲜度，无法排除两次采样之间到期又恢复的情形 |
| operating.window60m、window24h | 分别观察最近一小时和全天。unconfirmedHostSamples、unconfirmedApplicationSamples 只计有采样但无法确认 180 秒内入库的次数。missingMinutes 另计无样本的分钟格，可能含启动前时间。两路的计数无法确定缺口是否同时发生 |
| operating.MiB | 最近 1,440 个分钟格内的内存、交换、磁盘、原始库和趋势库的最小、最大、末次与变化。缺测保留为空 |
| rotations.currentRun | 在最近七天可见的末八条记录中，按通道筛出本次服务启动后的最后一次轮换，每次移出 720 条。archived=false 表示这批没有本地副本。withoutArchive 统计运维日志可见范围内的未归档次数，可能包含前次启动 |
| rotations.lastIsolatedRestoreLog | 近期隔离恢复检查日志。不能证明最新备份可恢复，也不代表异地接管 |
| test | 只输出已知清单的版本、路由状态、序列数、有效期及建议。状态检查不读取测试令牌，不给出已认证 active 回执 |

**建议先保留完整的 24 小时观测窗口，再安排会停服的操作。** B 后台独立采样，无需 Mac 保持开机。首次生产轮换可能晚于 24 小时。[12 月 18 日 17:25 的报告](../acceptance/P0_E039D_2026-12-18.md)显示双路各 1,811 条，距离首次触发各差 1,789 条。按每路每分钟入库一条估算，还需约 29 小时 49 分钟。跳采、补传和轮换检查周期会影响实际时间。建议香港时间 12 月 19 日 16:00 后复核全天，12 月 20 日上午再看双路轮换。如果只查一次，选 20 日上午。实际以新报告为准。两路分别取证。不要为了满足轮换条件提速、补造样本或手动清库。

- 出现 day_window_anomaly 时，先比较 window60m 和 window24h 的压力、进程变化和未确认次数。只有全天存在缺口时，也需等待异常离开窗口并重新验证。不要把尚未采样的时间记成停机。
- 出现 day_short、rotation_missing_host 或 rotation_missing_application，继续观察并在相应窗口后复查。日志 unknown 或 not_observed 不证明未发生轮换。
- 出现 no_recent_host、no_recent_application、day_incomplete、operating_stale、review_restarts、low_archive_space 或丢弃记录，先复核网页接入诊断、服务和资源压力，暂停新增负载。不要依据一条汇总推断微搭AI故障。
- test 为 absent 时，只有维护人明确决定开通测试后，才按[双机联调第 3 节](NEXT_PLATFORM_AND_REPORTER.md)登记 1.1.0。configured 且已知版本时，先按[凭据核对说明](VPS_E037.md)获取对应 active。disabled、expired 或版本未知时先核对原授权。测试登记、切换、续期、备份和程序升级均可能短暂停服，需重新观察完整窗口。v1.7 仅向获准的 test 1.2.0 发送，shadow 留在 A。
- 脚本退出非零时本轮没有有效记录。先在 Mac 运行 `pnpm platform:e039:verify`，核对 SSH 主机信任、两机时钟以及 B 是否仍在 E038。若碰到管理锁冲突，待原操作结束再查。仍失败时按 [E038 手册](VPS_E038.md)分别执行 status、trends，勿重复发布或签发。

此命令不评估微搭AI的 P95、实际错误率或最终业务成功，也不放行容量、生产 v2 或 P0/P1。测试联调证据见 [E039-B 记录](../acceptance/P0_E039B_2026-12-18.md)。
