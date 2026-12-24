# mily-os Beta · 多产品和多主机本机联调

适用于第二阶段的本地测试构建。仅支持回环 HTTPS、`test` 和 `staging` 两个隔离环境。两个环境使用不同的业务签名范围。登记和签发由本机维护人操作，采集凭据不进入网页或智能体。

## 复现完整流程

先满足[工具链与内核条件](README.md#一条命令复验)，在仓库根目录运行以下命令。

```bash
pnpm --silent beta:coexistence --browser
```

该命令自动生成两个账号、四份产品环境登记、五台合成主机、四份独立业务计划和临时证书。它从空实例开始，依次核对授权、冲突、限流、归档、切换、换钥与恢复，结束后清理测试状态和密钥。去掉 `--browser` 可只跑服务与存储检查。[实测记录](../../acceptance/BETA_COEXISTENCE_2026-12-22.md)列出加速回放与真实 HTTPS 的界限。

| 产品 | 环境 | 主机安装 | 可查看账号 |
| --- | --- | --- | --- |
| `demo-queue` | `test` | `queue-east`、`queue-west` | `operator` |
| `demo-queue` | `staging` | `demo-queue-staging-node` | `operator` |
| `demo-other` | `test` | `demo-other-test-node` | `operator` |
| `demo-other` | `staging` | `demo-other-staging-node` | `viewer` |

四个范围均使用 `delivery-job` 和相同的流标识、起始序号。观察结果应各自独立。总览先选产品和环境，再在标题旁选择主机。主机快照、趋势与采集诊断跟随安装切换。业务指标归属当前产品环境，切换两台主机时沿用同一个业务来源，避免重复计算同一队列。

## 手动增加第二台主机

接续[空实例操作](README.md#本机维护人手动登记)的前 3 步，使用当前第二阶段构建新建的实例。第一台主机为 `demo-queue-host`。停止该测试实例，按以下示例在私有工作目录写入新的安装声明，不要复用既有文件名。

```bash
"$runtime" -e 'require("node:fs").writeFileSync(process.argv[1],JSON.stringify({id:"queue-west",businessId:"demo-queue",environment:"test",ttlMs:180000}),{flag:"wx",mode:0o600})' "$work/west.json"
"$runtime" "$release/cli.mjs" install-collector "$instance" "$work/west.json" "$work/west-key"
"$runtime" "$release/cli.mjs" serve "$instance"
```

接入 `staging` 时，为该环境另行登记产品。产品、主机与审批文件的 `environment` 都须为 `staging`，主机安装标识在实例内唯一。按清单重算摘要并由维护人复核。不允许凭请求正文切换产品、环境或主机。

- 上报沿用 `POST /collector/v1/host` 和 `POST /collector/v2/batches`。凭据决定写入范围。重试须保持同一流、序号和内容。
- 登录后的 `GET /monitor/api/businesses` 返回获权范围的 `installations`。读取主机时使用 `/monitor/api/businesses/{product}/{environment}/installations/{id}/overview`，也可将末段换成 `host`、`application`、`diagnostics`、`trends/1h`。多台主机省略安装会返回 409，跨范围访问返回 404。业务明细仍使用产品环境下的 `resources`。
- 每个实例最多 32 个产品环境登记、32 个主机安装，每个范围最多 8 台主机、1 份业务计划。主机每个安装每分钟 120 次写入请求，同时最多 2 个。每份业务计划每分钟 60 次采集请求，含读取计划和重试。请求计数随进程重启重置，业务点数按 UTC 日持久计量。收到 429 应退避，保留未确认队列。
- 每台主机使用独立 SQLite 库。主机和应用各保留最多 1,024 条热记录，达到上限后下一次写入将 512 条旧记录压缩归档，保留当前选用的观测。每路最多 12 个归档块、32 个流。归档与新样本同事务提交。已归档原样重试返回 `duplicate`，内容冲突返回 409。最旧块清理后，每个流保留已清理的最大序号，较小或相同的未知序号按过旧拒绝。发送器应按序补传。
- 接入诊断显示所选主机的热记录、归档块和已清理数量。趋势是独立汇总，受磁盘余量和缓存上限约束。确认入库以原始接收回执为准。

## 同盘快照和恢复预算

`pnpm --silent beta:capacity` 读取本机 `.local/inputs.json` 的 `target_disk_gib`，按一台主机和一份业务计划、两组以及登记上限分别列出运行、带快照及恢复期间三份并存的 MiB 预算。未确认目标时余量为 null，负数表示缺口。按 4 KiB 页估算，[主机库](../../../p0/collector/receiver.mjs)与[业务库](../../../p0/platform/registry.mjs)各按 16,384 页，共享[趋势库](../../../p0/platform/trends.mjs)按 6,144 页。

停止本机测试实例后运行 `pnpm --silent beta:capacity "$instance"`。核实实例仍具备恢复授权后，统计两种环境的库数量、实例内文件逻辑字节和其他文件字节。投影按上述主库预算加当前其他文件的 MiB 向上取整，分别乘 1、2、3。不会列出账号、产品或路径，也不会消耗快照恢复资格。[测量与恢复记录](../../acceptance/BETA_RENEWAL_2026-12-23.md)

该命令不检测目标机实际可用空间，`capacityValidated` 保持 false。还要留出身份库与内核状态增长、制品、额外备份、日志、事务和恢复临时空间及文件系统开销。投影有余量也须在目标环境实测，不能据此扩大准入。

## 换钥、续期和撤权

本节针对直接安装。已发放的双人邀请应使用[在线续期流程](RENEWAL.md)。

停止本机测试实例，使用独立的私有目录。下面以第一次签发后的第 1 代业务凭据为例，续期时最后一个参数须等于维护人持有的当前代次。

```bash
"$runtime" "$release/cli.mjs" rotate-collector "$instance" demo-queue-host "$work/host-key-next"
pnpm --silent beta:operator renew "$instance" "$example/policy.json" "$example/manifest.json" "$work/keys/owner.pem" "$work/metrics-key-next" 1
```

业务续期会轮换写入凭据和服务端读者，重新签发 24 小时授权，代次加一。保持计划修订号、历史、当日已用点数和防重记录。账号、清单、范围与限额必须匹配原登记。已撤权的安装不能通过续期恢复。重新启动后先验证旧凭据拒收，再用新凭据核对原批重试和新序号入库。

主机可以在线撤权。业务撤权仍需停机，环境参数省略时为 `test`。先核对产品与安装，撤权后该安装的历史不再向网页提供。

```bash
"$runtime" "$release/cli.mjs" revoke-collector "$instance" queue-west
pnpm --silent beta:operator revoke "$instance" demo-queue demo-queue-metrics test
```

## 本机冷恢复与兼容回退

**冷快照只能接管最近一次停机状态。** 快照含登录、TLS 和内部授权材料，必须保存在独立私有目录，不得提交或交给智能体。维护人须保留初始化时创建在实例旁的私有 `.beta-control-*` 目录，控制库与快照分开存放。只有未被重新启动、维护操作或新快照失效的最新快照能够接管一次。

```bash
"$runtime" "$release/cli.mjs" snapshot "$instance" "$work/snapshot"
"$runtime" "$release/cli.mjs" restore "$work/snapshot" "$work/recovered" "$release"
instance="$work/recovered"
"$runtime" "$release/cli.mjs" serve "$instance"
```

快照覆盖身份、主机库和压缩归档、业务库与签名、趋势和内核状态。恢复到全新目录后原实例失去启动资格。控制库丢失、快照过旧、清单不一致或校验失败时停止恢复。此机制限同机停机接管，尚未支持异地灾备。

兼容构建之间使用 `switch INSTANCE RELEASE NEW_BACKUP`。回退时仍用 `switch` 指向先前兼容目录并给出新的备份目录，沿用当前数据和撤权结果。构建须使用相同验签公钥并通过存储契约核对。第一阶段旧构建及 E050 实例不能直接切换到本版。多产品在线增删计划、自动跨版本迁移与生产操作均未开放。
