# mily-os Beta · 延长邀请与更换业务凭据

2026-12-23 · [工作台](CONSOLE.md) · [首次接入](OPERATOR.md) · [试接验收](../../acceptance/BETA_RENEWAL_2026-12-23.md) · [下一产品时间表](../../plans/NEXT_PRODUCT_MONITORING.md)

仅用于新建的 `betaTest.renewal=1` 本机测试实例和同版 `0.5.0-beta.1` 发送器，环境限 `test` 和 `staging`。旧实例、备份和发送器状态留在原版，禁止直接替换程序打开。早期单账号直接安装仍按[停机维护流程](COEXISTENCE.md)办理。

**每次从原截止时间延长 24 小时。** 到期前由实例维护人预签，获该产品环境管理权的操作员在网页确认。保留产品、安装、提交人、审批人、计划、额度、累计用量及各方暂停。续期不批准任何待审指标，不触发自动发信。只需延长试接时沿用原业务凭据。需要轮换时才生成新凭据。

## 1. 确认操作窗口

工作台在剩余 6 小时内显示提示。预签、交付、确认和发送器更新都要预留时间。若需跨日观察，先核对**主机发送器的本地截止时间和业务邀请截止时间**能否覆盖观察期末。提前延长可以减少切换影响。两路在观察期间分别记录实际回执、缺口和 UTC 日用量。

```bash
pnpm --silent beta:operator status "$instance" demo-queue test
```

核对 `invitation.state` 为 `invited`、`renewal` 为空和当前 `expiresAt`。`generation` 是授权期数，`keyGeneration` 是业务凭据版本。以下示例当前为第 1 期。早期未设置管理账号的邀请要先按[工作台手册](CONSOLE.md)授予独立操作员相应范围。过期、撤回或待发放时不可续期。

## 2. 维护人预签，二选一

沿用现有业务凭据时执行以下命令。

```bash
pnpm --silent beta:operator prepare-renewal "$instance" demo-queue test 1 "$work/keys/owner.pem"
```

若需同时更换业务凭据，改用以下命令。末尾参数是实例外私有目录下的新文件路径。签发私钥留在本机，凭据文件仅交付对应的运行维护人。

```bash
pnpm --silent beta:operator prepare-renewal "$instance" demo-queue test 1 "$work/keys/owner.pem" "$work/metrics-next"
```

返回 `active:false`。记录下一期的 `generation`、`expiresAt` 和 `rotate`。原凭据和截止时间此时仍有效，新凭据尚不能上报。每次只能有一份待确认预签。最多到第 30 期，套件或底层角色若更早到期则提前拒绝。不会换一套工具、延长查看授权或放宽指标范围。

## 3. 运行维护人预检，接入操作员确认

1. 复制当前[发送器配置](../../../tools/beta-kit/OPERATIONS.md)到私有文件。把 `expires_at` 改为预签返回的 Unix 毫秒值，应比原值多 86,400,000。若换钥，另更新 `credentialFile` 与 `collector_sha256`。其余字段保持一致。用现有的同版本工具执行 `node operator/manage.mjs preview NEW_CONFIG`。本地预检不会验证平台已授权。
2. 换钥前由双方约定切换时刻，可暂缓下一次调度并等当前发送完成。确认新凭据已交付。操作员在「平台管理 → 产品接入管理」选中产品及环境，核对「待续期」的期数、时间和换钥提示。点「确认续期」并二次确认。**换钥立刻停用旧业务凭据，没有双钥并行期。** 「取消续期」只丢弃本次预签，未启用的凭据按本地流程作废。
3. 刷新工作台与「开发者接入」，核对当前期数、凭据版本、`expires_at` 和操作审计。确认服务器已切换后，运行维护人在原状态目录执行以下命令。

```bash
node operator/manage.mjs renew NEW_CONFIG STATE
node operator/manage.mjs status STATE
```

启停、暂停、流、序号、待确认原包和退避都保留。主机需要延长本地截止时间时使用主机自己的配置与状态，仅允许原凭据延长一天。主机的服务端授权与业务邀请独立。

## 4. 对账与异常处理

| 情况 | 处理 |
| --- | --- |
| 正常切换 | 已启用且未暂停的发送器按原调度运行。核对首个新序号的 `stored`、最近入库时间、计划版本及当日累计。重试同一批收到 `duplicate` 只表示已有回执，不能作为新观测 |
| 网页超时、旧页面或重复确认 | 先刷新并查 `status`、工作台审计与发送器状态。核对是否已变更，禁止按原期数重复签发或多加一天。身份库审计和业务库分开提交，异常中断时两边都要查 |
| `writer_busy`、回执丢失或 401 | 等当前发送完成，保留原包和序号。核对是否已换钥、路径和摘要是否正确。暂停状态不会随续期解除。排除原因并获准后才重新启用。原包已过接收时效时隔离队列，人工对账 |
| 过期、撤权或签名异常 | 拒绝续期。需要止收时按[操作员手册](OPERATOR.md)暂停相应通道。若续期记录损坏但原始邀请签名仍可验证，维护人可在本机执行 `withdraw`。保留证据，不回滚旧密钥或恢复已撤权实例 |

复验用 `pnpm --silent beta:console:check --browser`。跨日边界由 `node --test --test-name-pattern=accelerated tests/beta-invitation.test.mjs` 加速模拟。[新版 Linux 全天观察](OBSERVATION.md)验证跨原截止时刻的接收、换钥和撤权。正式长期运行还需要独立失联检测和实际业务影响评估。
