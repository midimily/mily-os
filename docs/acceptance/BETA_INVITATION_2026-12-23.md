# mily-os Beta · 里程碑 4 邀请试接验收

2026-12-23 · **本机隔离流程通过，真实产品邀测待验证** · [复验与操作手册](../integration/beta/INVITATION.md) · [产品规划](../plans/BETA_PRODUCT_PLAN.md)

## 版本和范围

- 基线 `9153ca5` 加工作区修改。macOS 26.6.2 arm64，pnpm 10.30.1，开发 Node.js 22.22.3，服务 Node.js 24.19.0，workerd 2026-11-23，本机 Chrome 和回环 HTTPS。
- 平台 `beta-test-1797988406190`。从新产品登记前到回退恢复后，平台 `release.json` SHA-256 保持 `71f7f59eda46e00070ceb939226c0aabf839e9dc08784742a04572bd496f4f3d`，文件清单和源码摘要均再次核对。此期间未重新构建、切换或重启平台。完成连续性检查后单独重启以验证持久状态。
- 工具候选 `0.4.0-beta.1`，`beta-multi-v1`。测试使用临时内部账号、独立测试签名密钥和合成数据。结束后清理临时实例和写入凭据。未发送外部邀请，未调用模型，未访问生产或变更阶段门禁。

## 本机联调

`pnpm --silent beta:invite:check --browser` 通过 13 组。[联调脚本](../../scripts/beta/invitation-check.mjs)分别使用提交人、复核人和未获授权用户。浏览器按 1280、390、320 像素检查横向布局。

| 环节 | 结果 |
| --- | --- |
| 邀请和下载 | 运行中登记 `demo-queue/test`。缺失会话、无权账号、跨产品、跨环境、错误角色与超出目录的选择均拒绝。Chrome 下载完整套件，独立核对公钥、验签器以及五份 ZIP 后生成干净项目 |
| 首报 | 主机单独登记，五项可读。提交任务并由另一账号批准 `1.0.0`。业务安装提交第 1 批，当日用量 1 点 |
| 新增 | 拒绝 `1.0.1` 后原计划未变。重新提交并批准 `1.0.2`，新增投递率，预计每天多 96 点。第 2 批后累计 3 点，重试原包仍为 3 点。页面显示任务部分有效、投递率零样本，保存的生效清单摘要一致 |
| 暂停与回退 | 暂停期间业务提交返回 403，过时页面的恢复操作返回 409。恢复后从浏览器预览回退并提交。复核后 `1.0.3` 移除比例，旧计划写入返回 409，第 3 批后累计 4 点 |
| 恢复 | 以新计划 `1.0.4` 恢复投递率，未上报时显示缺报。第 4 批后显示零样本，累计 6 点。重启后修订号和累计用量一致 |
| 既有产品 | [独立上报线程](../../scripts/beta/continuity.mjs)以 500 毫秒周期为 `demo-other/test` 发出 9 条主机样本，逐条核对流、序号与 stored 回执，服务端读回 9 条。整段测试约 4.732 秒，无缺口。该结果只覆盖短时合成主机流 |
| 撤回 | 模拟包内容损坏时停止下载，仍能读取生效计划。撤回邀请后原会话、下载和写入凭据失效，浏览器刷新清空资料，已单独授权的主机依旧可读 |

[权限测试](../../tests/beta-invitation.test.mjs)另覆盖 `staging`、签名篡改、预算不足、错误工具公钥、角色重合、错误来源、重复 JSON 键、读取请求体期间收回查看授权、签名到期和过时审批。[运行包测试](../../tests/beta-kit.test.mjs)验证非相邻版本、不同安装、修改到期时间、仍启用或有未确认队首时拒绝切换。

## 本次可交付候选

以下为另外生成并逐包复验的本地下载套件，清单和公钥与临时浏览器联调相互独立。签名清单于 2027-01-22 09:13:58（UTC+8）到期。独立可信来源仍需核对公钥与验签器。

| 文件 | SHA-256 |
| --- | --- |
| `mily-os-invitation.zip` | `0c435cf30a719a4947b06d0edf260977434d396511ccd3abb1ef90d9b16d7668` |
| `verify.mjs` | `47e7e0af7639fc85067509737031455a4858b99bf08097fa6ed74a47e7b5ecf6` |
| `trust/verify.pem` | `248554ad34947ab10d8a557ec124642b3524cb398a87522d9089ca8bd6bdd111` |
| `release/release.json` | `14731cd79f9bc1ba5e5b5134eae5257f89f0eca93a03aad36e0f5f644d202b39` |
| `mily-os-standard-0.4.0-beta.1.zip` | `1493dd03286b65da22696fa8cb2c56c65873128735c2485c6c8b476371815700` |
| `mily-monitoring-onboard-0.4.0-beta.1.zip` | `57a48e3de2a324651c504d7284902cd1ee8b7203c6e7c0562a7e65a1d172d335` |
| `mily-os-sdk-0.4.0-beta.1.zip` | `e6dadcd35df1a9bb24c716d69504089e97acae5bf4d96f7f090832a49c13546e` |
| `mily-os-runtime-0.4.0-beta.1.zip` | `cb23e0c0bf59aa19475a432859adc95112e8939f05b83512930c507d94468585` |
| `mily-os-operator-0.4.0-beta.1.zip` | `6d8f7f86ce9bf4aa3f9d69d25c707e6167cc507761389fc8dcb74ff256c3575d` |

## 回归和限制

- `pnpm check` 通过 544 项测试，失败、取消、跳过和待办均为 0。文档链接、包边界及 `git diff --check` 通过。
- `pnpm --silent beta:check --browser` 通过 8 组，`beta:coexistence --browser` 通过 9 组，`beta:kit:check --browser` 通过 6 组。Alpha 按源码摘要要求重建后，`alpha-dev-1797988467821` 的 `p0:alpha --browser` 通过 40 项。
- `pnpm upstream:check` 核对上游 `2b51c1983aec2d6cf31822b8d540130f38c9aaf3` 及 15 个基线文件通过。`pnpm readiness --strict` 和 `pnpm beta:readiness --strict` 均返回 2。P0 退出及 P6 交接版本、双方确认等条件尚未满足。
- 在线操作限于预先审核的指标子集。新资源、口径变化、重新签发和跨版本迁移仍需单独处理。没有验证真实团队接入时长、Linux 主机低影响、24 小时连续性、生产签发、正式下载与外部通知。新增产品试接按 P6 交接后另行安排。
