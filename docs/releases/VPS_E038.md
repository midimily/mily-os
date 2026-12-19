# E038 · 历史趋势与低配运行观测

2026-12-18，香港时间。只升级平台 VPS B（64.176.43.239，Debian 12 amd64）。VPS A（119.29.100.138）继续按现有调度上报。此次操作不切换指标清单、不签发身份、不请求 AI，也不修改微搭AI服务。

| 核对项 | 值 |
| --- | --- |
| 唯一升级及回退基线 | `e037-09abad1b0313dddacd1786fa` |
| 目标版本 | `0.1.0-alpha.1-test.e038` |
| Release ID | `e038-d7ab1f6d10314276799f3974` |
| 页脚构建时间 | 2026-12-18 15:27:00 UTC+8 |
| 签名 tar.gz 的 SHA-256 | `0b77bb0128679780cc17e28e19770fa7c7c108dec08afb7838577c368a0607f6` |

## 1. 在 Mac 判断升级起点

打开[米立AI](https://mily.midimily.com:8447/)，重新载入整个页面，核对页脚。保留 E025 运行环境、E031 定时轮换与旧版目录。使用已确认 B 主机指纹的 Mac、OpenSSL 3 与原 SSH 管理权限。使用 ZIP 时从可信渠道核对外层摘要，解压到独立目录后进入含 field.sh 的目录。SSH 密码只在终端输入。

- **已是上表的 E037**，执行下方 status 核对后进入第 2 节。
- **仍是 E036**（`e036-4f56844f321c9f2eef86c61e`），先按 [E037 发布手册](VPS_E037.md)完成程序升级。以下第一个代码块仅适用于 E036。两次升级分别短暂停服并做备份，中间确认登录和两路接收恢复。无需执行 authorize-test 或 approve-test。
- **已是目标 E038**，直接做第 3 节验收。其他版本或标识不符时不要强行覆盖。

仅从 E036 升至 E037 时执行

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e037-platform &&
bash field.sh verify &&
bash field.sh publish
```

确认 E037 已稳定后，在 Mac 执行只读核对

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e037-platform &&
bash field.sh status
```

核对 activeRelease 为基线，HTTPS 为 200，pageDigestVerified 和 retention.guards 为 true。留存两路 lastHostReceivedMs、lastApplicationReceivedMs、重启数、可用磁盘、当前 test 状态，避免与其他发布、证书维护和身份轮换同时执行。

## 2. 发布 E038

在低峰执行，B 短暂停止 Web 和接收。A 的发送重试由原采集程序负责。选用下面的发布方式或分步方式之一。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e038-platform &&
bash field.sh verify &&
bash field.sh publish
```

| 步骤 | 正常结果 |
| --- | --- |
| verify | Verified E038 offline，编号和 tar.gz 摘要与上表一致 |
| 上传 | 在 B 独立目录校验签名、清单与目标系统 |
| preview | 当前仍为 E037，核对签名基线、身份、页面、资源与 E031 轮换。admitted 为 true，changed 为 false |
| apply | stopping 后停写备份，backupVerified 为 true 才切换应用挂载。保存 32 位 transaction。新服务通过身份、页面与原测试登记检查 |
| status | activeRelease 与目标相同，builtAt 为 `2026-12-18T07:27:00.588Z`，pageDigestVerified 与 retention.guards 为 true。原 test 为 absent 时仍应为 absent。登录须另验 |

分步操作可先执行 `bash field.sh verify && bash field.sh upload && bash field.sh preview`，确认后执行 `bash field.sh apply && bash field.sh status`。同版 apply 不重复切换。

## 3. 核对网页和数据

重新登录，核对页脚三项。在 `vite-ai / production` 的接入诊断中，等两三个上报周期，核对主机与应用最近入库、选用观测都在推进。不要用历史行数或网页能打开来替代上报验证。

选择 **历史趋势**，切换主机资源、主服务、关键任务。默认 1 小时，每格 1 分钟。24 小时每格 15 分钟，7 天每格 1 小时。时段按 UTC 边界分组，网页按浏览器本地时间显示，当前格尚未结束。悬停、触摸或点击图表后用左右键查看时段数据。

- 趋势从 E038 启用后开始积累，无历史回填。入库后通常 6 秒内批量写入，网页每 60 秒重读。灰色短线代表无有效观测，零样本比例未知。红柱代表时段内出现失败。任务成功显示最后实际成功时间。近期有值也不能证明当前正常。
- v2 仅在 `vite-ai / test` 已单独授权且读者具有完整计划权限时按当前计划展示。测试计划切换后新计划重新积累历史。保留的最新证据和历史聚合分别读取。生产 v1 的 12 项覆盖独立计算。
- B 的主机资源和运维日志不在业务页开放。观察图表为空时先确认范围、当前授权、接入诊断和下一轮真实上报，再核对管理员报告。

## 4. 管理员观察 24 小时

上线后、15 分钟、60 分钟、超过 24 小时和首次实际轮换后，分别在 Mac 执行下列命令。B 自动采样，不依赖 Mac 在线或网页打开。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e038-platform &&
bash field.sh status &&
bash field.sh trends
```

| 输出 | 判读 |
| --- | --- |
| operating.state | recent 表示最近两分钟有平台样本，stale 为过期，unavailable 为未取得。均不代表产品健康 |
| windows | 最近 60、1,440、10,080 分钟的 samples、missingMinutes、longestGapMinutes、processChanges、pressureSamples。安装前或暂停期间不补零。recentHostSamples 和 recentApplicationSamples 分别统计最近 180 秒内有新入库的采样时刻数 |
| bytes | 服务 cgroup memory 与 swap、Web 进程 webRss、宿主机可用内存 available、剩余磁盘 free、原始库 receiver、测试库 resources、趋势库 history。记录实际样本数和首尾、极值与变化，单位为字节。null 表示无可用数据 |
| day | 资料不足为 insufficient。取得跨越 24 小时的样本后，间隔超过 90 秒、进程切换、压力或双路入库不连续等会显示 incomplete 及原因。observed 只表示符合这一观察规则，仍需另查实际轮换、业务性能及身份 |
| expiredBins / pressureEvictions / lostHistoryGroups | 趋势库累计的正常到期、空间压力淘汰、已记录的历史缺失组数。突发断电前未刷盘数据可能没有计数。与原始回执独立 |
| rotations | 读取最近七天范围内最多 512 条匹配的 E031 日志。last 按通道列出最近 8 条实际轮换，retired 为移出库的条数，archived 表示该批是否归档。withoutArchive 是已观测到的未归档批数。日志缺失或未见事件不能推断没有丢弃 |
| restoreChecks | 同期隔离恢复检查的成功或失败记录，来自 E038 管理工具写入的系统日志。未见记录为 not_observed，无法读取或解析为 unknown。未执行在线接管 |

至少核对一轮真实轮换记录、双路接收、内存、磁盘、丢弃和重启。若出现 OOM、连续缺报、资源压力或原系统性能下降，停止继续加量，评估程序回退。capacityValidated 保持 false，不能用回放或短测推定真实容量。只留存脱敏统计。

## 5. 存储与回退

新增实例内独立的 trends.sqlite，持久库上限 24 MiB，预留 SQLite 临时日志及备份空间。分钟聚合保留最近 1,440 格，小时聚合保留最近 168 格。B 每分钟记录运行样本，最多保留 10,080 个分钟槽。低于 512 MiB 可用空间或库接近上限时分批淘汰最老聚合。低于 256 MiB 暂停新业务趋势写入，低于 128 MiB 暂停刷盘。内存最多暂存 128 组。趋势写入故障不撤销已提交的上报，原始库仍受独立的容量与接收限制。

SSH 中断先执行 `bash field.sh status`，若目标目录尚未上传完整，用 E037 的 status。只在明确需要恢复 E037 程序时，于 E038 目录执行

```bash
bash field.sh rollback && bash field.sh status
```

若切换因停服或重载中断且服务无法启动，用 `bash field.sh recover && bash field.sh status`。程序回退保留实例数据，E037 不再采样历史。核对页脚、登录和生产双路新回执。不手改挂载，不用旧备份覆盖在线实例。

若要独立核验备份，在 E038 目录输入保留的 transaction。检查会使用额外临时磁盘空间，先核对剩余空间。

```bash
printf '请输入备份对应的 32 位 transaction\n'
read -r tx
bash field.sh restore-check "$tx"
```

期望 restoreVerified、isolated 为 true，started 和 dataRestored 为 false。首次升级前的备份是 E037 实例，尚无新趋势库。需要核验包含趋势库的备份时，可另约低峰执行 `bash field.sh backup`，该命令会短暂停写。隔离检查不代表已完成异地灾备。
