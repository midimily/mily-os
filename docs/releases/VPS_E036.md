# E036 · 接入诊断中心发布手册

2026-12-18 · 只在 Mac 操作，只升级 VPS B（64.176.43.239，Debian 12 amd64）。VPS A（119.29.100.138）继续由微搭AI维护现有单一上报进程。此次发布不改 A、不创建测试授权、不请求 AI、不新增业务探测。

| 核对项 | 值 |
| --- | --- |
| 唯一升级与回退基线 | `e035-b78096a094b1767c45f80d9d` |
| 目标版本 | `0.1.0-alpha.1-test.e036` |
| Release ID | `e036-4f56844f321c9f2eef86c61e` |
| 构建时间 | 2026-12-18 11:06:24 UTC+8 |
| 签名 tar.gz 的 SHA-256 | `43de059a078b718cecb69a520f5fb45aa1f691275cbfbfce1609c1d2b393b4d6` |

## 1. 发布前

选择低峰。B 的 Web 和接收服务会短暂停止，期间 A 可按现有队列策略稍后重传。保留 B 的 E025 运行环境、E031 轮换工具和 E035 目录。避免同时管理证书、备份、切换 A 端采集配置或轮换身份。使用已核对 B 主机指纹的原 Mac、OpenSSL 3 和原 SSH 管理权限。只在终端输入 SSH 密码。使用 ZIP 时先与可信渠道提供的 ZIP 摘要比对，解压到独立目录，进入包含 field.sh 的目录。

若还没有核对 E035 的运行状态，在原 Mac 执行以下只读检查。确认 activeRelease 为上表基线，HTTPS 为 200，pageDigestVerified、retention.guards 为 true，记录两路 last…ReceivedMs 和当前 test 状态。若实际版本有变化，请先核对版本再决定升级。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e035-platform &&
bash field.sh status
```

## 2. 维护人执行发布

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e036-platform &&
bash field.sh verify &&
bash field.sh publish
```

| 步骤 | 对应结果 |
| --- | --- |
| verify | Verified E036 offline，编号和归档摘要匹配上表。仅核对本机签名索引、工具、归档和固定目标 |
| publish 中的 upload | Verified E036 at /opt/mily-os/ 后跟目标编号。上传独立目录，复核签名和文件清单 |
| preview | 先显示 E035。核对旧版挂载、身份、网页、E031 定时器、磁盘和资源。admitted 为 true 且 changed 为 false，尚未切换 |
| apply | stopping 后停写并备份。仅在 backupVerified 为 true 时切换只读程序挂载。保存交易号。检查新实例身份、HTTPS、页面摘要和原有测试登记，失败时尝试恢复旧挂载 |
| status | activeRelease 匹配目标，builtAt 为 `2026-12-18T03:06:24.588Z`，pageDigestVerified 和 retention.guards 为 true。原来没有测试身份时 test 为 absent、testRoute 为 false 符合预期。login 仍需浏览器验证 |

若仅想上传预检，在 E036 目录用 `bash field.sh verify && bash field.sh upload && bash field.sh preview`。准备好再用 `bash field.sh apply && bash field.sh status`。两种流程任选一条。已运行同版时 apply 不重复切换。

## 3. 网页验收

1. 在浏览器新窗口打开[米立AI](https://mily.midimily.com:8447/)，重新载入网页并检查页脚三项。站内刷新只更新数据。实际登录后选择 `vite-ai / production`，点 **接入诊断**。
2. 对照发布前最后接收时间。等两三个上报周期，核对主机与应用两路的最近入库和选用观测都前进。浏览器每 60 秒读平台，过期可能提前重读。打开详情可核对每项观测、入库、到期和证据。滚动归档会减少保留行数，重复回执不会产生新行。
3. 若仍为 7/12，核对 ready 未启用和任务摘要缺失 4 项。12/12 也要检查失败数。新回执伴随旧观测可能是补传。已验明安装身份后的最近拒绝只保留在当前 Web 进程，按时间与后续成功记录对照。缺报原因请让 A 端按自身清单核验压力、调度、来源与队列。
4. 自检每 30 秒提交独立临时 SQLite 事务。跨两次刷新核对提交时间前进。90 秒未推进应显示异常或过期。该检查无法证明整机可达、真实业务写入或可恢复性。业务归档文件数为 0、路径不可见时显示未采集、管理员未核对轮换，三者分开记录。管理员用 status 查归档保护和可用磁盘。
5. 在 test 有独立授权时才核对 v2 的资源、定义、时效和用量。production 暂无可见扩展计划符合本版范围。无需为验收执行 authorize-test。1.2.0 候选仅供[离线核对](../integration/E037_DYNAMIC_PLAN.md)，不能发给现网。
6. 留存脱敏结果，分别在 15 分钟、60 分钟、24 小时及首次真实轮换后核对连续性、重启、磁盘和内存。禁止回传令牌、密码、Cookie 或日志原文。

## 4. 中断与回退

遇到 SSH 中断、预检拒绝或结果不完整，先在 E036 目录执行 `bash field.sh status`。若上传未完成，使用原 E035 的 status 辅助核对。已恢复 E035 则记录失败阶段。出现未知挂载、签名或身份冲突时不要强制覆盖。

若 E036 已上线但登录、两路接收或稳定性发生回归，且确认需恢复 E035，执行以下命令。B 将短暂停服。

```bash
bash field.sh rollback && bash field.sh status
```

若切换因停服或重载中断且服务已无法启动，执行 `bash field.sh recover && bash field.sh status`。两种操作都保留数据，核对 E035 页脚、实际登录和两路新回执。备份检查可执行 `bash field.sh restore-check <32位交易号>`，替换完整占位符。该步骤只做隔离核验，不覆盖在线实例。
