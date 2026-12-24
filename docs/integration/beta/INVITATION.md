# mily-os Beta · 邀请试接手册

**2026-12-23 20:16 · [服务器邀请 Beta 已上线](../../releases/INVITATION_BETA.md)**　下载智能体开发包、生成申请和首次登记请从该入口开始。下文保留本机验证和分步操作说明。

2026-12-23 · 本机隔离预览 · [操作员授权和暂停手册](OPERATOR.md) · [验收记录](../../acceptance/BETA_INVITATION_2026-12-23.md) · [接入工具](KIT.md) · [本机环境](README.md)

受邀产品负责人可登录后选择产品和环境，打开「开发者接入」。手机端入口在「更多」中。可以下载工具、查看主机与业务入库时间、选择授权目录中的指标、预览成本及提交复核。签发邀请、增扩授权和交付写入凭据仍由获权维护人执行。

## 一次复验

满足[本机工具链条件](README.md#一条命令复验)后可直接运行。

```bash
pnpm --silent beta:invite:check --browser
```

[测试脚本](../../../scripts/beta/invitation-check.mjs)用三个临时账号、两款合成产品和真实回环 HTTPS 演示完整操作。结束后清理临时实例和凭据，仅保留本机构建和脱敏截图。省略 `--browser` 时通过 API 验证。测试不会联系真实产品、生产环境或外部通知服务。

## 谁可以做什么

| 身份 | 能力 |
| --- | --- |
| 平台操作员 | 在本机登记新范围、预检、签发或撤回邀请、交付凭据、暂停和恢复主机或业务接收。签名密钥保留在实例和产品仓库之外 |
| 提交人 | 选择预先核准的指标、预览、提交、申请回退、暂停或恢复该业务安装的写入 |
| 复核人 | 核对清单摘要、增删项和预算，批准或拒绝。必须是另一账号，不能代替提交人选项 |
| 产品运行维护人 | 独立配置主机和业务发送器，核对凭据、计划、队列、回执与读回。可与产品负责人为同一人 |
| 编码智能体 | 只在获准项目准备本地改动、合成测试和交接材料。仅提供验签后的离线 Skill 或 SDK，禁止交付登录会话、凭据、维护工具和复核权限 |

## 平台维护人准备邀请

使用本机专用 Beta 构建和已有的私有测试实例。实例初始化时需预置两个不同的内部测试账号，产品与授权列表为空。下列命令的 `INSTANCE`、`OWNER_KEY`、`NEW_TOKEN`、`KIT_DIRECTORY` 为路径参数。密钥和新凭据位于实例外的 0700 私有目录，凭据文件必须不存在。不要在命令行填写令牌内容。所有命令从平台仓库根目录运行。

1. 运行 `pnpm --silent beta:kit`，记录输出的 `directory` 和 `keySha256`。把验签器与公钥摘要通过独立可信渠道交给产品维护人。套件须能覆盖首期 24 小时。0.3 和 0.4 的运行状态不支持原地迁移，使用新测试安装及独立状态目录。
2. 审核该产品自有的指标清单和同目录合成样本，核实来源、终态、维度、频率与每日预算。维护人签定的是允许选择的完整目录。仅用合成样本，签发时会保留这些样本。新增来源或变更口径需重新审核，不允许通过在线勾选扩权。
3. 以 `demo-queue/test` 为例，在私有目录准备两份 JSON 文件。`PRODUCT_JSON` 的内容如下。

```json
{"businessId":"demo-queue","environment":"test","name":"投递任务示例","subject":"operator","reviewer":"reviewer"}
```

`POLICY_JSON` 使用[合成清单](manifest.json)的原始文件摘要。替换 `kitKeySha256` 为本次可信构建的 PEM 文件摘要。使用其他清单时同时替换 `manifestSha256`。

```json
{
  "businessId":"demo-queue",
  "environment":"test",
  "installationId":"demo-queue-metrics",
  "subject":"operator",
  "reviewer":"reviewer",
  "manifestSha256":"123934f0d085e5c0a5a2d2242dd34d42fc53283313f4ec5458dd4de797f41270",
  "kitKeySha256":"REPLACE_WITH_VERIFIED_PUBLIC_KEY_SHA256",
  "maxDailyPoints":1800,
  "maxSeries":2
}
```

4. 第一条登记新产品并授予双方查看权，已登记的范围不会被覆盖或追加账号。第二条只读预检，核对角色、指标和点数后再执行第三条签发。仅可在尚无业务安装的范围首次签发。业务凭据交给获权运行维护人。

```bash
pnpm --silent beta:operator register INSTANCE PRODUCT_JSON
pnpm --silent beta:operator preview INSTANCE POLICY_JSON docs/integration/beta/manifest.json KIT_DIRECTORY
pnpm --silent beta:operator invite INSTANCE POLICY_JSON docs/integration/beta/manifest.json OWNER_KEY NEW_TOKEN KIT_DIRECTORY
pnpm --silent beta:operator status INSTANCE demo-queue test
```

5. 邀请首期为 24 小时，记录返回的 `expiresAt`。跨日试接提前安排[续期与换钥](RENEWAL.md)。在「开发者接入」核对授权期数、业务凭据版本及发送器所需的 `expires_at`。登录后刷新产品列表，平台按范围加载该邀请。主机登记与业务授权相互独立。新主机可在运行中用下列命令登记，写入凭据必须与业务分开。若只接主机，不需要创建业务邀请。

```bash
pnpm --silent beta:operator host INSTANCE HOST_EXAMPLE_JSON NEW_HOST_TOKEN
```

## 产品开发者完成试接

1. 在「开发者接入」下载完整套件，核对下载摘要。展开外层文件后，用独立可信的验签器和公钥按[手册](KIT.md)核验所需角色。也可单独保存角色 ZIP、签名、发布清单与其签名。若工具过期或损坏，停止下载，已生效的接收计划仍单独工作。
2. 点击「复制智能体任务」。由开发者指定获准范围和新目录。生成后运行 `node --test` 和 `node verify.mjs`，核对样本、改动和费用。`reported:false` 表示尚未上报。
3. 提交人选择指标，点击「预览变更」。例如先启用投递任务，每天预计 1,440 点。再增加投递率，预计每天增加 96 点。清单不能为空，全部停采请用暂停写入。确认后点击「提交复核」。
4. 另一位复核人刷新状态，核对修改项和摘要。批准前先与上报方确认已停止旧调度、队列无待确认包。拒绝不改变生效计划。旧页面遇到冲突时重新读取，不能强制覆盖。
5. 点击「保存生效清单」，核对原始 SHA-256，并配齐产品侧对应的同级样本。维护人按[运行包说明](../../../tools/beta-kit/OPERATIONS.md)填写私有配置，用 `preview`、`install`、`enable` 和 `once` 试报。首版省略 `base_sha256`，到期时间填当前授权期的 `expiresAt`。使用真实授权的本机摘要，不要提交固定时钟的演示样本。
6. 刷新「接入对账」，分别检查主机安装、业务计划修订号、本版入库时间、指标质量和 UTC 当日点数。持续采集时检查「监控总览」和「接入诊断」。入库回执不能推断业务健康。零样本不得显示为 0% 或正常。

## 在线切换和回退

若页面提示「平台已暂停接收」，由[平台操作员](OPERATOR.md)核实产品、环境和暂停范围。业务受限时不能提交、批准或恢复业务写入。平台解除限制后，原有产品方暂停仍需由提交人解除。不要绕过限制重签或修改本地队首。

先停止发送调度并确认最后一个回执。运行 `node operator/manage.mjs disable STATE`，确认 `pending:false`。可以在网页暂停业务写入，暂停期间新批次被拒绝，主机不受影响。另一路产品继续接收。

- **增删**　按需勾选或取消勾选后预览并提交。每次仅一个待复核计划。每个试接安装最多保留 48 次申请，包含被拒绝的版本。页面列出最近 8 次。
- **回退**　「回退到上一版」仅预选最近一份已替换计划的指标集。核对差异后再次提交，另一人批准才生效。回退产生新清单版本与新计划修订号，额度连续计数。恢复的指标在收到新观测前仍为缺报。
- **切换发送器**　保存新清单，使用新的摘要和修订号，填入 `base_sha256`，该字段必须等于本地当前清单的摘要。同一安装、凭据、CA 和到期时间下执行 `node operator/manage.mjs rebind NEW_CONFIG STATE`。若暂停了接收，先恢复网页写入，再启用本地发送器。核对新序号、回执及最近入库，最后恢复调度。在线回退也执行相同切换步骤。`manage.mjs rollback` 只用于同计划配置回退。
- **异常处理**　未确认旧队首时禁止切换或重绑。平台不能直接查看产品侧的本地队列。若已提前批准，隔离旧队首，交维护人对账。旧计划请求会被拒绝，不得修改报文再重发。

## 撤回与清理

```bash
pnpm --silent beta:operator withdraw INSTANCE demo-queue test
```

该命令撤回试接权限、工具访问和业务读写，在线服务无需重启。页面操作会重新查权，空闲页面每 10 秒复核一次。已下载的通用材料仍在用户本地。主机凭据与产品查看权有独立生命周期，需要另行停用、撤权。已撤回或到期的试接不自动续期。当前仅支持本机 `test` 和 `staging`，正式邀测需另行满足[交接条件](../../plans/PLATFORM_BETA_HANDOFF.md)。
