# E037 · 动态测试清单与平台发布手册

2026-12-18 · 只在 Mac 操作，只升级 VPS B（64.176.43.239，Debian 12 amd64）。VPS A（119.29.100.138）继续由微搭AI维护现有单一上报进程。此次发布不改 A、不创建测试授权、不请求 AI、不新增业务探测。

| 核对项 | 值 |
| --- | --- |
| 唯一升级与回退基线 | `e036-4f56844f321c9f2eef86c61e` |
| 目标版本 | `0.1.0-alpha.1-test.e037` |
| Release ID | `e037-09abad1b0313dddacd1786fa` |
| 构建时间 | 2026-12-18 11:59:46 UTC+8 |
| 签名 tar.gz 的 SHA-256 | `f968a5e290192bcb625a1f10701e570eccd8892204a6bf5c47c62cfb1f04e826` |

## 1. 发布前

选择低峰。B 的 Web 和接收服务会短暂停止，期间 A 可按现有队列策略稍后重传。保留 B 的 E025 运行环境、E031 轮换工具和 E036 目录。避免同时管理证书、备份、切换 A 端采集配置或轮换身份。使用已核对 B 主机指纹的原 Mac、OpenSSL 3 和原 SSH 管理权限。只在终端输入 SSH 密码。使用 ZIP 时先与可信渠道提供的 ZIP 摘要比对，解压到独立目录，进入包含 field.sh 的目录。

若还没有核对 E036 的运行状态，在原 Mac 执行以下只读检查。确认 activeRelease 为上表基线，HTTPS 为 200，pageDigestVerified、retention.guards 为 true，记录两路 last…ReceivedMs 和当前 test 状态。若实际版本有变化，请先核对版本再决定升级。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e036-platform &&
bash field.sh status
```

## 2. 维护人执行发布

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e037-platform &&
bash field.sh verify &&
bash field.sh publish
```

| 步骤 | 对应结果 |
| --- | --- |
| verify | Verified E037 offline，编号和归档摘要匹配上表。仅核对本机签名索引、工具、归档和固定目标 |
| publish 中的 upload | Verified E037 at /opt/mily-os/ 后跟目标编号。上传独立目录，复核签名和文件清单 |
| preview | 先显示 E036。核对旧版挂载、身份、网页、E031 定时器、磁盘和资源。admitted 为 true 且 changed 为 false，尚未切换 |
| apply | stopping 后停写并备份。仅在 backupVerified 为 true 时切换只读程序挂载。保存交易号。检查新实例身份、HTTPS、页面摘要和原有测试登记，失败时尝试恢复旧挂载 |
| status | activeRelease 匹配目标，builtAt 为 `2026-12-18T03:59:46.408Z`，pageDigestVerified 和 retention.guards 为 true。原来没有测试身份时 test 为 absent、testRoute 为 false 符合预期。login 仍需浏览器验证 |

若仅想上传预检，在 E037 目录用 `bash field.sh verify && bash field.sh upload && bash field.sh preview`。准备好再用 `bash field.sh apply && bash field.sh status`。两种流程任选一条。已运行同版时 apply 不重复切换。

## 3. 网页验收

1. 在浏览器新窗口打开[米立AI](https://mily.midimily.com:8447/)，重新载入网页并检查页脚三项。站内刷新只更新数据。实际登录后选择 `vite-ai / production`，点 **接入诊断**。
2. 对照发布前最后接收时间。等两三个上报周期，核对主机与应用两路的最近入库和选用观测都前进。浏览器每 60 秒读平台，过期可能提前重读。打开详情可核对每项观测、入库、到期和证据。滚动归档会减少保留行数，重复回执不会产生新行。
3. 升级后的 A 端版本和缺项以本轮具体证据为准。历史 7/12 时缺 ready 与四项任务摘要。12/12 也要检查失败数。新回执伴随旧观测可能是补传。已验明安装身份后的最近拒绝只保留在当前 Web 进程，按时间与后续成功记录对照。缺报原因请让 A 端按自身清单核验压力、调度、来源与队列。
4. 自检每 30 秒提交独立临时 SQLite 事务。跨两次刷新核对提交时间前进。90 秒未推进应显示异常或过期。该检查无法证明整机可达、真实业务写入或可恢复性。业务归档文件数为 0、路径不可见时显示未采集、管理员未核对轮换，三者分开记录。管理员用 status 查归档保护和可用磁盘。
5. 在 test 有独立授权时才核对 v2 的资源、定义、时效和用量。production 暂无可见扩展计划符合本版范围。无需为验收执行 authorize-test。完整资源读取权限下，接入诊断展示生效清单版本、清单摘要、计划号、授权到期、计划与实际额度。局部读取者只能看到获准序列。1.2.0 需另行协商测试切换。
6. 留存脱敏结果，分别在 15 分钟、60 分钟、24 小时及首次真实轮换后核对连续性、重启、磁盘和内存。禁止回传令牌、密码、Cookie 或日志原文。

## 4. 中断与回退

遇到 SSH 中断、预检拒绝或结果不完整，先在 E037 目录执行 `bash field.sh status`。若上传未完成，使用原 E036 的 status 辅助核对。已恢复 E036 则记录失败阶段。出现未知挂载、签名或身份冲突时不要强制覆盖。

若 E037 已上线但登录、两路接收或稳定性发生回归，且确认需恢复 E036，执行以下命令。B 将短暂停服。

```bash
bash field.sh rollback && bash field.sh status
```

若切换因停服或重载中断且服务已无法启动，执行 `bash field.sh recover && bash field.sh status`。两种操作都保留数据，核对 E036 页脚、实际登录和两路新回执。备份检查可执行 `bash field.sh restore-check <32位交易号>`，替换完整占位符。该步骤只做隔离核验，不覆盖在线实例。

**程序回退只切换应用。** 已生效的计划与身份继续留在实例中。E036 的固定管理工具无法管理动态清单。建议在 E037 运行正常时先停用动态测试授权再回退，恢复管理需要回到 E037。重启失败后即使输出 recovered，也要按实际 status 核对数据和凭据。不能假定原令牌还有效，不要用历史全库备份覆盖在线实例。

## 5. 可选的测试清单审核

**正常升级到第 3 节就完成。** 以下只在微搭AI准备 test 联调后由维护人单独安排。首次授权、审批、换钥与停用均会导致 B 短暂停写并做备份。审核和探测不停服。

使用原 Mac 的 E037 项目制品目录和 Node.js 22.22.3，保留私有目录 `.local/e034-owner`。B 需要已启用且可访问 vite-ai/test 的 operator。双方 Agent 只交换[开发包与合成数据](../integration/E037_TEST_PLANS.md)，不接收发布操作包、密钥或私有回执目录。

| status 中的 resources.test | 处理 |
| --- | --- |
| absent | 没有测试需求时保持现状。明确开通才执行一次 `bash field.sh authorize-test`，初始固定为 1.1.0，仅 approval-notice。先按下文 probe-test 核对 |
| configured | 使用现有回执号确认生效计划。固定 1.1.0 可用 `bash field.sh rotate-test` 换钥。动态清单使用 renew 申请 |
| expired 或 disabled | 核对 status 的 revision、manifestSha256、planRevision 与保存的原清单。用开发包的 renew 生成同计划续期申请，先续期再变更。不要重复首次登记 |

### 只读审核

微搭AI按开发包说明生成 draft.json。维护人在 Mac 的 E037 目录运行以下命令，输入申请文件的绝对路径。

```bash
printf '请输入申请 JSON 的绝对路径\n'
read -r draft
bash field.sh review-test "$draft"
```

先核对 review 内的业务、环境、安装、basePlan、baseSha256、requestDigest 与申请 ID。审核 diff、definitions、conditions、resources、dailyPoints、remainingPoints 和 todayRemaining。审批前的审核不写入申请或授权。

本轮离线核对的 1.2.0 清单 SHA-256 为 `1aea9d3a0e1fb2623814b5e8a505cacac85e0d74c9c20937ff19d27cc46a9ef1`。从 1.1.0 加入公众号与企微朋友圈两条执行队列，共三项资源、四条序列，每日预计 1,968 点，余 32。注意补传。**测试发送器仍固定 1.1.0 时暂缓签署。** 先让微搭AI确认支持新计划和密钥交接。生产 v1 沿用原流程。

拒绝时不签署，反馈理由。若基线、身份代次、申请或策略变化，重新审核。申请 24 小时内有效。reviewId 为 64 位小写十六进制，区别于计划号和请求摘要。

### 维护人决定生效之后

协调旧测试流停发与新凭据交付。在上一步同一终端使用同一文件和对应的 reviewId。Mac 签署，B 校验后停写备份，在隔离副本复核并交换目录。签名需在 15 分钟内使用。

```bash
printf '请输入审核结果的 reviewId\n'
read -r review
bash field.sh approve-test "${draft:?请先完成审核}" "$review" &&
bash field.sh status
```

记下 Private Mac receipt 的 32 位编号。该编号只证明本机生成新凭据。SSH 中断时先 status，确认实际计划，再探测对应回执。不要重复签发。生效后旧测试采集和读取凭据失效，授权期 29 天，每次变更或续期都需交付新凭据。

```bash
printf '请输入 Private Mac receipt 的 32 位编号\n'
read -r receipt
bash field.sh probe-test "$receipt"
```

预期 authenticatedPlan 为 true、reported 为 false、active 的 plan_revision 和 manifest_sha256 与审核结果一致。只把无密钥的探测结果 JSON 交给对方用 confirm 核对。不要发送 receipt.json、decision.json 或私有目录。维护人另行通过私密配置注入测试采集令牌，原件在原 Mac 的 `.local/e034-owner/回执编号/collector-token`，不在终端展示。发送方启用测试上报后，在 test 页面检查新序列从未采集变为真实观测，核对授权期限、实际点数及最后入库。旧证据不会因切换延长有效期。

### 停用与退役

要停止接收测试指标时，执行 `bash field.sh disable-test && bash field.sh status`。确认 disabled、testRoute 为 false，生产两路继续推进。测试证据保留。仅移除某项时用新修订重新走审核流程，退役和恢复均不得回放旧签名。独立备份可用 `bash field.sh backup && bash field.sh status`，同样短暂停写。
