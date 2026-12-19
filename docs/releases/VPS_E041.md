# E041-B · OpenAI 用量与费用

> **旧版记录。** B 已完成首次试验，请改用 [E042 发布手册](VPS_E042.md) 的 `limit` 更新现有账本对应的计费程序。旧包的 100 美元限制已废止。无需重建账本或再次发起试验。

2026-12-19 · 仅升级 B 64.176.43.239（Debian 12 amd64）。维护人在 Mac 执行。A 119.29.100.138 不用操作。网站仍由平台直接提供 HTTPS。此次发布不输入 OpenAI 密钥、不开启自动推理、不会向 OpenAI 发起请求。

| 核对项 | 版本值 |
| --- | --- |
| 升级和回退基线 | `e038-d7ab1f6d10314276799f3974` |
| 前置条件 | B 已完成 E041-A R2 建账，E025 运行环境、E031 轮换和 E038 目录仍在 |
| 目标网页 | `0.1.0-alpha.1-test.e041` |
| Release ID | `e041-d28893078c0d57e2c3b3dc33` |
| 构建时间 | 2026-12-19 19:52:57 UTC+8 |
| 签名 tar.gz 的 SHA-256 | `59b0953b14eb4f036caf2926f14353c6fca7c41c7ae78f4cc0b9a902be2c89b6` |

## 一、发布前保留运行证据

本次切换会短暂中断 B 网页与接收端，之后同一进程的 24 小时与自然归档观察要重新计时。历史趋势、原始收数和既有授权保留。若希望保留 E038 运行证据，先在 Mac 项目根目录执行以下只读命令。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os &&
pnpm --silent platform:e039:observe
```

记录当前版本、最近收数、是否已满 24 小时和两路轮换。若想用本轮 E038 记录验收审批常驻，可先执行 `pnpm --silent platform:e039:continuous check 1848`。返回 hold 时照常保留未通过项。此检查不启用采集，也不影响升级资格。若已升级 E041，请改用第四节的命令。

## 二、在 Mac 升级 B

选择低峰期，避免与其他升级、密钥轮换和证书维护同时进行。首次发布执行一次即可，只需 B 的 SSH 登录权限。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e041-platform &&
bash field.sh verify &&
bash field.sh publish
```

| 阶段 | 应看到的结果 |
| --- | --- |
| verify | `Verified E041 offline`，版本与上表一致 |
| 上传与预检 | B 校验签名、基线、身份、原有轮换和分析账号私有账本，`admitted=true` |
| 启动本地汇总 | `timer=active`、`snapshot=readable`、`modelRequests=0`。汇总不可读会在切换前停止 |
| 切换 | `phase=stopping`，保存备份 transaction。仅在 `backupVerified=true` 后切换。原平台已是本版时仅核对服务与汇总 |
| 检查 | activeRelease 为上表目标，`pageDigestVerified=true`、HTTPS 200、`retention.guards=true`。登录和生产健康要另查 |

需要分步查看时，可用 `bash field.sh verify && bash field.sh upload && bash field.sh preview` 准备并检查，再用 `bash field.sh apply && bash field.sh status && bash field.sh usage-status` 完成。不要在机器已安装其他版本或找不到原账本时覆盖或重建。

## 三、验收费用页面

刷新[米立 AI](https://mily.midimily.com:8447/)，核对页脚。使用 `operator` 登录，选择 `vite-ai / production`，打开 **AI 用量与费用**。此版本将平台账本读取限定为该运维账号且必须有此生产授权。普通读者和测试视图无入口。授权只用于限制可见性，账本统计整个平台，不归到微搭 AI 名下。

若 2026 年 12 月仍只有首次合成请求，选择该 UTC 月应看到以下数值。

| 预估费用 | 请求 | 输入 | 输出 | 总 token | 待核预留 | 预算余额 |
| --- | --- | --- | --- | --- | --- | --- |
| $0.000444 | 1 | 202 | 65 | 267 | $0.00 | $99.999556 |

- 可切换本月与上月，查看模型汇总和有调用的日期。12 月 19 日应有 `gpt-5.4-mini-2026-03-17`。根据记录中的费率与 token 计算，未按缓存折扣修正，以 OpenAI 实际账单为准。账本未记录密钥标识，不覆盖同一密钥在其他应用中的用量。
- UTC 月度已结算估算达到 60 美元时页面预警。结算与预留计入 100 美元平台预算。有未决请求时暂停新的付费请求，跨月仍保留提示。预警投递渠道需独立验证。
- `mily-ai-usage.timer` 每 90 秒左右在 B 上以分析账号、无外网、低优先级读取只读 SQLite，汇总文件原子替换到 `/run/mily-ai-usage/summary.json`。网页每 60 秒读取。快照满 240 秒、跨 UTC 日期、损坏或访问失败均隐藏旧值。打开页面不会调用模型。
- 切回产品总览与接入诊断，确认两路最近接收时间在推进。审批指标常驻仍按双机门槛另行决定。

## 四、状态与故障处理

在发布目录可随时检查，不需要再次 publish 或运行首次试验。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e041-platform &&
bash field.sh status &&
bash field.sh usage-status
```

- 若页面没有入口，先核对页脚、账号与生产范围。若页面显示账本不可用，在 B 检查 `systemctl status mily-ai-usage.timer mily-ai-usage.service --no-pager`。短任务完成后 service 可为 inactive，timer 应为 active。必要时查 `journalctl -u mily-ai-usage.service -n 20 --no-pager`，不要公开原始日志、账本或密钥。
- 若费用不符，在项目根目录运行 `pnpm --silent platform:e041:first status` 与服务商项目用量对照。不可重复发起试验来测试刷新，也不要调整账本权限。
- E041 双机检查使用以下命令。历史试采仍绑定 E038 的 1848，新运行窗口固定为 E041。不会写入或重开任务。证据不足退出 2 时检查具体缺口。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os &&
pnpm --silent platform:e041:continuous check 1848
```

## 五、回退

先核对 status 和当前 Release ID。若要从本版退回 E038，在 Mac 发布目录执行

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e041-platform &&
bash field.sh rollback &&
bash field.sh status
```

若切换中断且平台无法启动，改用 `bash field.sh recover && bash field.sh status`。回退恢复 E038 程序，停用并移除本版汇总单元，保留 E041-A 工具与费用账本，不回滚在线数据。重新登录核对页脚及双路上报。备份验证可用 `bash field.sh restore-check` 加本次备份的 32 位 transaction。该升级备份覆盖平台实例，不含独立分析账号的费用库，不能据此宣称已具备整机灾备能力。
