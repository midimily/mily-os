# E045-C · 微搭 AI 公众号执行队列首批核对

**当前为 hold。** 这是供双方评审的 30 分钟限时方案。B 仍使用 E045-B 的签名运行包，E045-C 只增加 Mac 核对和维护工具。当前可由平台维护人先准备默认关闭的 B，微搭 AI 同步核对已有资料。任何生产试运行都需要双方明确同意改变原先的准入顺序。未同意时沿用原 E045-B 准入流程，直接等正式评审，不做短时签发。

## 现在可以并行做什么

1. B 维护人在 Mac 确认来源为 E042、无其他变更后执行以下命令。upload 仅暂存，preview 不切换。已为目标版本时跳过上传和切换，直接执行 window check。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os &&
pnpm --silent platform:e045:preflight &&
bash artifacts/e045-platform/field.sh upload &&
bash artifacts/e045-platform/field.sh preview
```

2. 预期原版为 e042-90577ec204895ece92b71553，HTTPS 200，beforeTest 为 configured 且 revision 为 1.2.0，beforeProduction 为 absent，admitted=true、changed=false。目标须为 e045-df40dd6ab274bb70ce35dc7b。异常先查 status。确认 B 可短暂停写后执行下列命令，保管 backupVerified 对应的 transaction。B 重启会重计本进程时长，A 和 Product 不用重启。

```bash
bash artifacts/e045-platform/field.sh apply &&
pnpm --silent platform:e045:window check
```

3. window check 通过一次 SSH 只读检查 B 两次，间隔 70 秒。核对 HTTPS、页面版本、同一服务实例、主机和应用最新入库均推进、test 清单及路由、生产登记、近期压力及归档。期望 v1Advanced 两项为 true，testRevision 为 1.2.0，productionPlan 为 absent，windowIssues 为空。登录网页复核 test 四项与生产 v1。工具不联系 A，不读取业务行，不签发。长时缺口单独列出。判定 hold 始终保留。退出 2 时先看具体异常，跳采可等下一自然周期复核。不要加速发送或重新发布。
4. B 维护人按 VPS_E045.md 第 3 节核对费用账本、归档、容量和升级前副本的隔离恢复。使用本机原有 transaction 执行 cold seal 和 verify，已封存的只做 verify。核实测试授权读回和登录，确认 v1 可持续接收。当前短时检查不能证明全天稳定或生产库已可恢复。
5. 同时请 A 维护人用现有资料核对 v1.8.1、公众号 worker、所需索引、两表八列最小权限、单连接、超时、压力跳采、自然请求 P95、5xx 和连接池，未知项明确标注。历史隔离耗时仅作参考。勿在生产补压测、调高频率或补造历史样本。按微搭 AI 自己的 RUNBOOK.md，安装及数据库变更分别获批后才可执行，预先准备好人员和安全交接渠道。A 保持未启用。

## 限时方案的决策与交接

**以下均未获准。没有双方专项批准就停在上一步。** 双方须先核实上述现场结果、性能、容量、恢复及停用责任人，明确是否允许在全天观察与完整阶段验收之前仅试 30 分钟。未解决的性能、容量、恢复风险不得按已通过处理。双方拒绝或缺席时保持关闭。专项同意只覆盖试运行，不能自动续期或转为正式授权。

- 锁定 vite-ai/production、vite-ai-production-e039、wechat-execution 1.0.0。清单 SHA-256 为 38559f7201f59fcd869ada8ca2f63d9fea5458dd483d36f7b3c178cffebcd66e。A 的 Debian 摘要为 0f7bfb1cb3900f6e2c2c33238dc48f6a72d9caf5b847d849c031159c5d48e40c。B 压缩包摘要为 6cd00e2c43c228fefa5ebc974c87f2072420a07ef5d18ec7751aa82dbea51cc7。换包须重新评审。
- 仅在 B 确认为 absent、A 已准备好、双方在场、时钟同步且另一次短暂停写已获批时使用原 Mac 的 artifacts/e045-window。先执行 `bash field.sh verify`，确认输出 30 min hold。仅维护人可在该目录交互执行 `bash field.sh window-30`。从签发起计 30 分钟，含 SSH、备份、切换和交接时间。B 要求签发后 15 分钟内提交，若登录或网络异常先查 status，切勿重复签发。普通包的 authorize-production 有效期为 30 天，禁止混用。
- 记录 UTC 到期时间，在原 Mac 私下保存编号。执行 `bash field.sh status` 和 `bash field.sh probe-production`，须为 generation 1、configured、authenticatedPlan=true、production、1.0.0、reported=false，核准有效期。探测失败或剩余窗口不够完成三次观察及停用，停止交接。
- 仅通过保密渠道分别交付该编号目录内的 grant.json 与 collector-token，前者只有 approval、signature。核对 grantSha256。禁止分享编号、reader、activation.json、私钥、完整目录或测试凭据。A 维护人按原手册 check，确认摘要、时钟、启用开关、唯一写入者、v1 与主服务性能，人工启用单项。不上其他三项，不提高频率。
- A 启用后约 30 秒首轮，若有效入库且网页处于生产总览，下次自动刷新通常在 60 秒内。首批正常时约 30–90 秒可见。之后每轮结束至少间隔 300 秒，约 10–12 分钟可核对三轮，压力跳采会延后。按 A 的 ackSeq、observedMs、ackMs、queued、halt，与 B 的 lastReceivedMs、UTC 日 used、页面采样时间及队列值逐轮核对，必要时再运行 window check。三次不同新批次才算三轮。duplicate 不增加新点，旧样本入库不延长 900 秒有效期。B 的 recent_receipt 仅表示本次授权后有近期入库。缺失最近成功应保持未知，基础 12 项独立计数。无需为重复确认刻意重发。
- 性能下降、压力、异常重启、权限或回执异常立即停 A 新发送，保护原有 v1。即使一切正常，A 维护人也应在三轮核对完成后或到期前主动执行微搭 AI 包的 `bash field.sh stop` 和 `bash field.sh status`，确认 confirmed=no、timer inactive/disabled。过期后 B 拒绝新读写，A 在使用过期声明时停止业务查询。到期不会自动禁用 systemd 定时器，已渲染的页面可能仍保留旧内容。复核 B 的 expired 及旧身份探测被拒。若泄露或需立即撤权，按 VPS_E045.md 撤销。revoke-production 是终态，正常结束用停发和到期。禁止删除数据重建授权。

## 评审常驻

保留旧签发回执和队列。需要复核含生产库的副本时，将单独获准的短停备份安排在试运行结束后、开始计算完整窗口前，随后执行冷恢复核验。业务稳定性、P0/P1、自然归档、隔离恢复和双方确认继续独立跟踪。

- 从未签发时执行 `pnpm --silent platform:e045:observe` 与 `pnpm --silent platform:e045:admission`。
- 短时试运行结束后执行同一 observe，再执行 `pnpm --silent platform:e045:admission --after-window`。只评审已到期的第一代 30 分钟计划，要求有该期入库及包含生产库的后续副本，其他常驻标准不变。旧版、撤销、仍生效或普通 30 天授权均不适用。另行核实三轮对应关系及停发结果。
- 退出 2 表示待补证。即使进入 manual_review 也要双方另行批准。已短时登记过的实例只走原 E045-B 同计划 rotate-production，先确认旧批次与私有回执，再换新凭据、探测、交接和启用。不要再次首次登记。切换后重新观察持续运行。
