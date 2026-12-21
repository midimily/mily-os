# E046 · 米立 AI Alpha 发布核对手册

适用原签发 Mac、微搭 AI v1.8.1 与 B 端 `e045-df40dd6ab274bb70ce35dc7b`。E046 是维护工具版本。B 端沿用原签名包，已实装时跳过上传、apply 和重启。**生产业务指标保持 hold，当前没有试运行或常驻授权。**

## 交付边界

- 压缩包供平台维护人内部保管。含 E045 原版平台 ZIP、手册、独立核验程序、Alpha 测试签名公钥及签名清单。没有 A 端程序、私钥、现场回执、测试身份或限时签发包。签名用于识别交付物。原始平台 ZIP 含维护脚本，勿交给只读智能体执行。
- Mac 核对工具随平台仓库交付。清单固定关键工具摘要、发送端 ZIP 和 Debian 摘要、生产清单及 A 端 v1.1 复查包。须保留原 Mac 的本机文件与同级微搭 AI 仓库。只做归档核对时，先比对独立收到的外层 ZIP 摘要，在新目录解压，使用 Node 22 执行 `node verify.mjs`。它只验包，不检查现场或工作区。
- 原 Mac 从项目根目录运行以下命令，同时验证交付包与工作区。摘要不匹配先停下核对交付版本，不用其他版本自动替代。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os
pnpm --silent platform:e046:verify
pnpm --silent platform:e046:alpha
```

`alpha` 仅在本机生成 `.local/e046/alpha.html` 和 `summary.json`。退出 2 表示已生成报告、生产保持关闭。退出 1 表示核对未完成，不能沿用旧结果。报告为静态快照，核对页头时间。文件仅供本机维护人查阅。

## 两项工作可以并行

### A · 让微搭 AI 维护人生成新版只读回执

先看 `vite-ai-site/monitoring/e045/README.md`。若已有同一轮新回执可直接复用。A 端只由微搭 AI 维护人在本机终端执行一次。

```bash
cd /Users/macstudio/Documents/MidiMily/vite-ai-site
bash output/deploy/viteai-e045c-review-v1.1/field.sh check
```

1. SSH 和已有的本机 MySQL 认证只在对应原生提示输入，不传给智能体。只读核对现有运行实例、心跳、索引、最小授权、单连接限制、已知写入者、v1 回执、自然流量和连接池。无业务补采、安装或真实发送。
2. `storage.reasons` 会区分空间少于 1 GiB、可用 inode 低于 5%、I/O full avg10 至少 1%、CPU、内存及未知。仅单独 I/O 达线时工具在同一连接最多等待两次，各 10 秒。若仍触发保护，保留已取得的部分记录，先处理压力，不连续重试、降保护阈值或补压测。
3. 输出在复查包的 `observations/A-*.json`。平台仅读最新文件，核对文件权限、命名时间和封闭字段，拒绝旧工具、重复键和额外字段。未来时间不计入当轮证据。工具签名仅覆盖程序，现场 JSON 不含独立签名，仍要由维护人确认来源。专用账号 absent 表示未配置，须另行评估权限。零请求、缺分钟、未知连接池等待时长和缺少写入者信息均保留未知。
4. 九个完整分钟每分钟至少 20 次业务请求才满足样本量要求。报告保留原工具按请求计算的整体 P95。既有业务请求不足时记录限制，由微搭 AI 提供独立隔离对照，不能用合成请求填充生产窗口。生产性能影响需人工评估。

### B · 核对原升级副本和独立费用快照

在原 Mac 平台目录执行。此步骤涉及 B 端副本操作，仅供获准的维护人。可在 A 端复查前先单独完成。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os
pnpm --silent platform:e046:cold
```

1. 先只读列出 B 最近五份有目录标记的副本，时间为 UTC+8。对照**首次实际切换**的备份记录，在本机选择序号。重复 apply 显示 changed=false 时没有新备份。不要只按时间相近或最新一条选择。不确定时直接回车，必要时用 `pnpm --silent platform:e045:cold list` 私下核对 UTC 时间和原交易编号。
2. 已封存的副本输入 `VERIFY`，仅复核。仅当确认是首次封存且具备权限时输入 `SEAL-VERIFY`。这会在 B 创建独立费用快照，在原 Mac 保存不可覆盖的首份摘要，再执行独立复核。按 SSH 提示分别认证。中断时先核对本机和 B 的封存状态，不重复封存。若需保留独立分步流程，沿用 VPS_E045.md 第 3 节。
3. 预期 `isolated=true`、`cutover=false`、`ledger=matched_at_check`、`pending=false`、`beforeFirstGrantComplete=true`。首次授权前核对身份、监控、接收、趋势、测试资源五库和归档。该流程不接管线上服务，不证明异地可取回、RPO、RTO 或未来业务数据可恢复。授权后还须核对包含生产资源库的新副本。

## 同一轮汇总

需要当轮判断时，在 A 侧复查后尽快在原 Mac 运行。若 A 已触发保护，B 仍可独立核对，无需为凑时间重新触发 A。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os
pnpm --silent platform:e045:joint check
pnpm --silent platform:e046:alpha
```

- `joint check` 通过一次 B SSH 取得同轮平台及归档记录，按唯一匹配的 test 1.2.0 身份只读获取一次 HTTPS 生效计划。不要重复授权。若失败，核对输出，旧回执不能作为本轮读回。`alpha` 不联网，不自动执行上一条命令。
- `paired` 只表示两份记录都在生成时间之前的 180 秒内。还要看 v1 最近回执自身年龄、同一进程、双路入库、归档下界及轮换日志、测试读回、费用核对和各项缺口。两端时间接近无法证明存在业务数据。B 每路最新两份归档最多核对 1,440 行，不据此推断全部历史可恢复。
- `trialGaps` 用于讨论首项公众号执行队列的 30 分钟限时方案。即使列表为空，仍需双方维护人核实实际登录、资源余量、性能、来源、唯一写入者、值守与停发责任、起止时间和专项批准。未确认前不签发、不安装、不交接凭据、不启用。确认后另按 E045_FIRST_WINDOW.md 执行。一次只覆盖清单 1.0.0 的 wechat-execution，每 300 秒一项，预计每天 288 点，UTC 日上限 320 点。其余三项单独申请。
- `steadyGaps` 同时要求满 24 小时的同进程观测、到达间隔与资源质量、P0/P1 及正式评审。时长达标不自动放行。试运行到期停发，不自动续期。已发生试运行时停止使用本首次核对流程，另用 `pnpm --silent platform:e045:admission --after-window` 核对已到期的第一代记录、实际回执和后续备份。
- 生产基础检查的 12 项与业务卡片独立。公众号有数据时，ready 和审批任务摘要仍可能缺失。测试四项不能计入生产。
