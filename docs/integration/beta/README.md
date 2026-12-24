# mily-os Beta · 从空实例接收第一条指标

**2026-12-23 20:16 · [服务器邀请 Beta 已上线](../../releases/INVITATION_BETA.md)**　下载智能体开发包、生成申请和首次登记请从该入口开始。下文保留本机验证和分步操作说明。

**需要邀请产品团队时，请先读[操作员手册](OPERATOR.md)。** 下方单账号直接授权示例用于独立验证。邀请流程在初始化时预置不同的提交人和复核人账号。使用[产品接入管理工作台](CONSOLE.md)时另预置独立管理账号。跨日试接见[邀请续期与业务换钥](RENEWAL.md)。

本页用本机 HTTPS、`test` 环境和合成数据演示单路接入。可以只接主机，也可以只接业务。平台内不预装产品、查看授权或上报凭据。首次登录只能看到自己的账号和接入提示。多产品、第二台主机及 `staging` 接入见[第二阶段手册](COEXISTENCE.md)。

## 一条命令复验

在已准备好 [P0 本机工具链](../../p0/README.md#本机复现)的工作区运行。需要 `.local/p0/alpha-build.json` 指向有效的身份内核，缺少时先运行 `pnpm p0:alpha:kernel`。另需 OpenSSL。浏览器检查使用本机 Chrome 和上游隔离副本的 Playwright。

```bash
pnpm --silent beta:check --browser
```

[验收脚本](../../../scripts/beta/check.mjs)创建一次性测试密钥、证书、账号与实例，在回环地址启动 workerd 和接收器。空实例登录后停机，分别登记 `demo-host/test` 和 `demo-queue/test`，以同一个构建重新启动。它通过真正的 HTTPS 请求检查首报、重试、冲突、重启与撤权。完成后停止进程并清理临时实例和凭据，保留本机构建目录。去掉 `--browser` 可只跑 6 组服务检查，带上该参数共 8 组。结果见[本机验收](../../acceptance/BETA_EMPTY_INSTANCE_2026-12-22.md)。

## 接入样例

| 用途 | 输入 | 应看到的结果 |
| --- | --- | --- |
| 登记 | [产品和查看账号](product.json) | 账号 `operator` 获得 `demo-queue/test` 的查看权限，其他账号不可见。空计划不显示健康 |
| 仅主机 | [安装声明](host.json)与 [v1 主机样本](../wire/host.json) | CPU、内存、根分区、inode 和运行时长分开计数。5/5 有效时，业务健康仍未知。示例有效期 180 秒 |
| 仅业务 | [清单](manifest.json)、[任务](job.sample.json)、[窗口比例](ratio.sample.json)与[测试审批范围](policy.json) | 两条序列每天预计 1,536 点，批准上限 1,800 点。最近成功时间缺失时任务部分有效，分母为零时显示零样本并隐藏比例 |
| 拒绝输入 | [三个反例](rejections.json)分别覆盖对应样本字段，主机仅覆盖 `values.disk` | 磁盘使用率越界、成功时间晚于观测时间 100 秒、未知结果为负，均应拒收。整批不得部分写入 |

```bash
pnpm --silent integration:kit check docs/integration/beta/manifest.json
node --test tests/beta-onboarding.test.mjs
```

单独校验清单不会激活计划或发送样本。样例文件使用固定毫秒时间，直接重放会过期。自动验收先使用旧时间，再按本机时钟构造新样本，同一批次的重试须保留原时间和内容。每个请求的业务范围由服务端凭据绑定，不能在正文指定产品或环境。

## 本机维护人手动登记

以下命令仅限本机测试维护人。编码智能体可使用公开的合成样例和离线校验器。签名私钥、登录材料和采集凭据由维护人分开保管，不能放进交付包、聊天或版本库。

1. 在仓库根目录创建新的私有目录和测试签名密钥。一次构建可登记多个产品。`beta:build` 输出的 `directory` 是下文的 `release`。

```bash
umask 077
work=$(mktemp -d "$PWD/.local/p0/beta-lab-XXXXXX")
runtime="$PWD/.local/p0/toolchain/node_modules/node/bin/node"
instance="$work/instance"
example="$PWD/docs/integration/beta"
pnpm --silent beta:operator keys "$work/keys"
pnpm --silent beta:build "$work/keys/verify.pem" > "$work/build.json"
release=$("$runtime" -p 'require(process.argv[1]).directory' "$work/build.json")
```

2. 参照[初始化约定](../../p0/ALPHA_LIFECYCLE.md#生命周期与命令)在 `$work` 准备 `config.json`、`enroll.json`、`tls-key.pem` 和 `tls-cert.pem`。配置仅允许 `127.0.0.1` 与 `https://localhost` 加匹配端口，证书须覆盖 `localhost`。两个运行时路径使用真实绝对路径。账号文件权限为 `0600`，预置测试账号 `operator` 及其密码摘要，`businesses` 和 `grants` 必须为空数组。可对照[验收脚本](../../../scripts/beta/check.mjs)中的初始化代码。

```bash
"$runtime" "$release/cli.mjs" init "$release" "$instance" "$work/config.json" "$work/enroll.json" "$work/tls-key.pem" "$work/tls-cert.pem"
pnpm --silent beta:operator register "$instance" "$example/product.json"
```

3. 按需要选一种或两种安装。仅主机执行第一行，仅业务由维护人审核清单摘要、读者及配额后执行第二行。每条命令只写入新的私有凭据文件。启动后从已登记账号登录本机站点。

```bash
"$runtime" "$release/cli.mjs" install-collector "$instance" "$example/host.json" "$work/host-key"
pnpm --silent beta:operator approve "$instance" "$example/policy.json" "$example/manifest.json" "$work/keys/owner.pem" "$work/metrics-key"
"$runtime" "$release/cli.mjs" serve "$instance"
```

4. 主机凭据仅用于该主机安装的 v1 接收，样例使用 `POST /collector/v1/host`。业务凭据先用 `GET /v2/plans/active` 核对计划，再用 `POST /collector/v2/batches` 发送。核对流、序号、计划、`stored` 或 `duplicate` 回执，再从登录后的总览和接入诊断核对观测与接收时间。签发成功返回 `reported: false`，此时还没有首报。网页会话与采集凭据不能互换。

5. 停止本机测试实例后，只执行对应已安装的撤权命令，再启动同一实例验证。被撤权的旧凭据应拒收，详情和趋势不再显示旧值。

```bash
"$runtime" "$release/cli.mjs" revoke-collector "$instance" demo-queue-host
pnpm --silent beta:operator revoke "$instance" demo-queue demo-queue-metrics
```

以上独立验证流程建议停机维护。邀请试接另有[在线接收控制](CONSOLE.md)。当前构建允许每个产品环境登记多台主机和一份业务计划。直接安装的业务审批有效期 24 小时。[直接安装续期、主机换钥与同机冷恢复](COEXISTENCE.md)需要第二阶段的新实例和独立控制库。禁止用现网实例、生产密钥或真实业务数据运行以上流程。
