# mily-os 操作员手册 · 邀请新产品、授权和暂停接收

**2026-12-23 20:16 · [服务器邀请 Beta 已上线](../../releases/INVITATION_BETA.md)**　下载智能体开发包、生成申请和首次登记请从该入口开始。下文保留本机验证和分步操作说明。

2026-12-23 · 本机 Beta 测试构建 · [产品方操作](INVITATION.md) · [验证记录](../../acceptance/BETA_OPERATOR_2026-12-23.md)

**操作员可以独立暂停主机、业务或全部接收。** 范围是一个产品和一个环境。暂停期间保留授权和已有记录，已有证据按原时限过期。产品方无法取消平台暂停。恢复只解除指定的限制，不会重启发送器、延长邀请或恢复已撤销的凭据。

本手册适用于新建的 `betaTest.intake=1`、`betaTest.renewal=1` 实例，限定 `test`、`staging` 和本机 HTTPS。旧 Beta 数据目录与新构建不兼容，保留旧实例，使用独立新目录复验。旧构建仍可执行原有的撤回和撤权操作。E051 已提供公网统一登录，预签命令仍仅供维护人操作。生产接入须另行批准。

**使用[平台管理 → 产品接入管理](CONSOLE.md)** 时，在初始化中增加第三个独立账号。执行第二节预检后，转到工作台手册执行 `console-grant` 与 `prepare`，跳过第三节的直接签发。新旧数据目录按构建兼容标识隔离。

## 权限分工

| 执行人 | 入口 | 授权边界 |
| --- | --- | --- |
| mily-os 操作员 | 实例所属系统账号，在平台仓库执行 `pnpm --silent beta:operator` | 按产品和环境登记账号、核对目录、签发和撤回邀请、登记主机、暂停及恢复接收。签发还需实例对应的测试私钥 |
| 网页操作员 | 「平台管理 → 产品接入管理」 | 仅办理单独获权范围的预签发放、暂停、恢复、撤权和审计。无同范围查看权或审批权 |
| 产品提交人 | 登录后选择产品与环境，进入「开发者接入」 | 从获准目录选项、预览、提交、申请回退，暂停或恢复自己的业务写入。不能批准自己的方案或解除平台暂停 |
| 独立复核人 | 另一账号的「产品接入管理」或「开发者接入」 | 核对清单、来源、预算、差异和待确认队列，批准或拒绝。不能代选指标、暂停主机或解除平台暂停 |
| 产品运行维护人 | 获准产品本地的 `operator/manage.mjs` 和 `runtime/send.mjs` | 保管各路写入凭据，管理调度、队列、启停和单次试报，不能决定平台准入 |
| 编码智能体 | 已验签的离线 Skill 或 SDK | 只读检查获准源码和测试，准备本地草稿。无签发、复核、暂停、恢复或凭据权限 |

本机命令行操作依赖实例文件权限。示例账号 `operator` 只代表产品提交人。网页操作员按个人账号记录，命令行经办人显示 `local-operator`，实际人员另记在交接单。签名私钥留在实例外，无外部邀请链接或自动发信。

## 一、决定接入范围

先确认产品标识、环境、责任人、提交人与独立复核账号、允许采集的主机、指标口径及来源、预期频率、序列和每日点数上限、停采联系人。禁止把客户明细或凭据放进样本。

| 需要接收什么 | 操作 |
| --- | --- |
| 仅主机 | 登记产品及查看账号，按主机分别登记安装并交付独立凭据。无需业务邀请或业务复核 |
| 仅业务 | 登记两名不同的获权账号，预检、签发邀请、提交和独立复核。无需主机凭据 |
| 两路都要 | 一次登记两个账号，分别办理主机和业务。分别核对首报和暂停状态 |

同一产品的 `test` 与 `staging` 分开登记，不能共享写入凭据。若计划从仅主机扩展到业务，首次登记时就应准备好两名账号。目前 `register` 不支持给已有范围补登成员。不得覆盖原范围或复用其他账号。

## 二、登记和预检

先按[私有实例准备步骤](README.md#本机维护人手动登记)创建测试密钥和构建，执行到 `init` 为止。预置 `operator`、`reviewer` 两个测试账号，初始业务和授权列表为空。不要先执行单账号样例登记或旧式 `approve`。下文沿用 `work`、`instance`、`example`、`release`、`runtime` 五个本地路径变量。实例可在另一终端运行 `"$runtime" "$release/cli.mjs" serve "$instance"`。

在权限为 0700 的新私有目录准备两份 JSON。以下示例使用[合成清单](manifest.json)，其他产品须换成自己的已审核清单、同目录合成样本和原始文件 SHA-256。

```bash
umask 077
pnpm --silent beta:kit > "$work/kit.json"
kit=$("$runtime" -p 'require(process.argv[1]).directory' "$work/kit.json")
shasum -a 256 "$kit/trust/verify.pem" "$kit/verify.mjs" "$example/manifest.json"
```

`$work/product.json` 决定谁可以查看这个新范围。

```json
{"businessId":"demo-queue","environment":"test","name":"投递任务示例","subject":"operator","reviewer":"reviewer"}
```

`$work/invite.json` 决定业务安装、可选目录、工具信任和配额。将 `kitKeySha256` 换为本次独立确认的公钥文件摘要，并与 `kit.json` 的 `keySha256` 对照。不要从受邀方给出的下载包自行认定信任。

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

```bash
pnpm --silent beta:operator register "$instance" "$work/product.json"
pnpm --silent beta:operator preview "$instance" "$work/invite.json" "$example/manifest.json" "$kit"
pnpm --silent beta:operator status "$instance" demo-queue test
```

登记会立即授予该范围的查看权。`preview` 只读核对双方已有授权、目录与样本、预算、签名及目标是否已被占用。示例预期为 2 条序列、每天 1,536 点，`invited:false`、`reported:false`。预检失败时停在此处，只修正申请资料，不重复登记。

## 三、签发邀请和授予写入

```bash
pnpm --silent beta:operator invite "$instance" "$work/invite.json" "$example/manifest.json" "$work/keys/owner.pem" "$work/metrics-key" "$kit"
pnpm --silent beta:operator host "$instance" "$example/host.json" "$work/host-key"
pnpm --silent beta:operator status "$instance" demo-queue test
```

只执行适用的命令。主机示例见 [host.json](host.json)。新凭据文件必须位于实例外的私有目录，且此前不存在。每台主机一个独立安装标识，实例内唯一。签发或登记成功后切勿再次执行同一操作。

1. **交付邀请。** 记录 `expiresAt`，首期从签发起算 24 小时。预计跨期的试接须提前办理[续期与换钥](RENEWAL.md)。通过获准渠道通知两名账号持有人产品、环境、有效期、测试入口和复核要求。受邀人登录本机测试实例后刷新产品列表，打开「开发者接入」。手机端在「更多」中。这里没有可转发的公开注册链接。
2. **分开交付资料。** 通过独立可信渠道提供验签器和公钥摘要。写入凭据只交对应的运行维护人。平台签发私钥、网页登录会话和其他产品凭据均不交付。不得把令牌正文贴入命令、聊天或源码。
3. **业务授权。** 提交人勾选已签目录内的指标，预览点数后提交。复核人比对摘要、变化、预算及旧队首，批准后才有生效修订号。未批准时业务写入被拒绝。平台暂停业务接收期间无法提交、批准或恢复业务写入，仍可拒绝待审项。仅主机不经过这一步。
4. **双向对账。** 运行维护人按[发送器说明](../../../tools/beta-kit/OPERATIONS.md)先预检、安装、启用和单次试报。核对安装、流、序号和 `stored` 回执。原包重试返回 `duplicate` 仅证明已有对应回执。获权用户在「接入对账」核对主机、业务修订号、最近入库时间和计点，再查「监控总览」。零样本、未知、过期不作健康结论。

### 邀请通知参考

获准后由操作员填写方括号内容，分别交给提交人和复核人。不要附带凭据或私钥。

> 已为你开通 mily-os 测试试接，范围为 [产品标识] / [环境]，角色为 [提交人或复核人]，截止 [日期、时间和时区]。请在 [获准的本机测试环境] 登录，刷新产品列表，选择对应环境并打开「开发者接入」。本次允许 [主机范围及指标目录]，上限为 [序列数] 条序列、每天 [点数] 点。请先核对工具签名和清单，完成独立复核后再试报。完成后请回传安装标识、首次回执序号、入库时间及待解决问题。验签信息和运行凭据另行交付。如需暂停或发现越权，请联系 [平台操作员]。

### 如何读操作员状态

`status` 必须指定产品和环境，返回该范围的控制状态、主机清单、邀请状态及最近 8 次平台暂停或恢复记录。时间为 Unix 毫秒。它不显示密钥、原始样本或其他产品数据。

| 字段 | 判读 |
| --- | --- |
| `epoch`、`holds` | 平台控制版本与当前限制列表。写操作必须带刚核对过的版本，发生变化后需重新确认 |
| `hostPaused`、`businessPaused` | 平台是否拦截这一路。false 仍需核对安装、凭据、到期时间、计划及产品方开关 |
| `hosts[].enabled`、`lastStoredAt` | 主机凭据是否启用、最近入库时间。凭据仍启用时也可能处于平台暂停状态 |
| `invitation.state` | `not_invited` 未签发，`prepared` 预签待发，`invited` 在邀请期内，`expired` 已到期，`withdrawn` 已撤回，`direct_installation` 为早期直接授权路径，`unknown` 需人工核查 |
| `invitation.generation`、`keyGeneration`、`expiresAt`、`renewal` | 已邀请时查看授权期数、业务凭据版本、当前截止时间和待确认的续期。预签使用授权期数，不能用凭据版本或暂停控制版本代替 |
| `activeRevision`、`pendingRevision`、`publisherPaused`、`lastStoredAt` | 邀请内的已生效版、待审版、产品方停写和本版最近入库。无生效版或无入库时间时不能签收首报 |

## 四、暂停和恢复

**常规维护**先让产品方停调度、核对最后回执和 `pending`，再暂停接收。**紧急止收**可先在平台暂停，再通知运行维护人停发并核对未确认队首。平台不会远程停止产品进程或执行生产命令。

| 目标 | 平台参数或入口 | 影响 |
| --- | --- | --- |
| 暂停该范围全部接收 | `all` | 同时拦截主机与业务，含随后登记的安装 |
| 仅暂停主机 | `host` | 此产品环境的全部主机及其 v1 应用通道。不能仅暂停其中一台 |
| 仅暂停业务 | `business` | 拦截 v2 生效计划读取和批次写入，其他主机正常接收 |
| 产品方自行停写 | 「开发者接入」中的「暂停业务写入」 | 仅该业务安装，不能解除平台限制 |
| 仅停止一台机器的采集 | 产品侧停该安装的调度并执行 `disable` | 仅停止该发送器，不撤销服务端凭据 |
| 告警静默或维护期 | 此处无此权限 | 暂停接收不等于静默，已入库数据仍会过期，缺报仍需处理 |

先查状态。以下例子仅适用于当前 `epoch=0` 的新登记范围。将数字替换为实查值，不要盲目重试。

```bash
pnpm --silent beta:operator status "$instance" demo-queue test
pnpm --silent beta:operator pause "$instance" demo-queue test all 0 maintenance
pnpm --silent beta:operator status "$instance" demo-queue test
```

暂停原因仅允许 `maintenance`、`quota`、`security`、`review`。确认 `holds` 包含 `all` 且两项暂停标记均为 true。核对另一产品和环境仍可正常接收。暂停后已授权的历史读取保留，新的受限请求返回 403。失效凭据仍可能返回 401。控制变更与审计同事务提交。

恢复前复查原因已解除、凭据和计划仍有效、队首对应当前计划。假定此时最新 `epoch=1`。

```bash
pnpm --silent beta:operator resume "$instance" demo-queue test all 1
pnpm --silent beta:operator status "$instance" demo-queue test
```

- 限制可以叠加。先暂停 `business` 再暂停 `all`，解除 `all` 后仍禁止业务写入。按实际需要逐一解除。产品提交人原先设置的暂停也会保留。
- 返回 `stale_intake_epoch` 时重新查询，核对其他操作员刚做的变更。`invalid_intake_transition` 表示对应限制已存在或没有该限制可解除。
- 在产品侧检查 `node operator/manage.mjs status STATE`。若发送器因 403 自动停用，确认当前计划与队首后由维护人执行 `enable` 和 `once`。确认新序号、读回与质量再恢复调度。不得手改未确认报文。
- 业务拒绝和平台暂停均不清空历史。若密钥泄露，应另行撤权或换钥。只暂停不能解决凭据风险。

## 五、撤回或退出

```bash
pnpm --silent beta:operator withdraw "$instance" demo-queue test
"$runtime" "$release/cli.mjs" revoke-collector "$instance" demo-queue-host
```

第一条只撤回业务邀请、工具访问和相关业务读写，第二条只撤销指定主机凭据，按实际范围选择。撤主机前务必用 `status` 核对安装归属。完整退出还要逐台核对主机、独立处理产品查看授权、清理本地调度和凭据并对账。已下载资料无法远程收回。撤回或到期后不能用 `resume` 复活邀请，当前没有原范围一键重签和整产品一键销户。旧式直接授权安装按[换钥和撤权手册](COEXISTENCE.md)处理。

### 交接单

记录产品和环境、经办人、提交人与复核人、用途和来源、授权截止时间、套件版本及清单摘要、限额、安装标识、首次回执和页面核对时间。变更另记原因、原有与剩余限制、前后 `epoch`、未确认队首、恢复后首个新回执及待处理风险。保留脱敏结果，不记录凭据内容。
