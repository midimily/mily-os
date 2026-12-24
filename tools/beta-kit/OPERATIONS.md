# mily-os · 本机测试维护

仅限已获授权的维护人。先用独立可信的验签器和公钥在新目录核验同一清单的 `operator` 和 `runtime` 两个包。Node.js 22.22 或 24.19，使用非特权专用账号。只允许本机 HTTPS 的 `test` 或 `staging`。无注册、签发、服务安装或后台常驻功能。每个安装分配唯一的私有状态目录和专用写入凭据。不能复制状态或为相同凭据再建目录。

将 `config.example.json` 复制到包外，填入测试平台维护人交付的安装、批准的清单及同级合成样本、到期时间（Unix 毫秒）、计划修订号、CA 和凭据路径。按原始字节核对凭据和清单 SHA-256。禁止凭据尾随换行。文件必须是当前用户的私有普通文件，无链接，使用绝对真实路径。父目录和文件分别设为 0700 和 0600。摘要由单独进程原子替换，业务请求不得等待发送器。不要将凭据交给编码智能体或写入仓库。

- 业务源是 `[{id,sample}]`，使用生成项目的 `observation` 建立。每次只放新产生且已完成的窗口或新任务观测，最多 32 项。按批准周期准备，源端负责去重和保留。每次发送前在线核对生效计划。
- 主机改为 `kind=host`，三个字段 `manifestFile`、`manifest_sha256` 和 `plan_revision` 设为 null，使用主机安装和独立凭据，设定本地停用时间。`sourceFile` 可指向合成的 `{observed_at,values}` 或设为 null 选择 Linux 的只读 /proc 及根文件系统容量采集。无需 root。主机 v1 回执不含产品，必须依据登记记录核对安装与凭据摘要，另用获权账号按产品和环境读回。

从包含两个解压目录的位置执行，每路单独配置。STATE 是私有目录内的新子目录。

```bash
node operator/manage.mjs preview CONFIG
node operator/manage.mjs install CONFIG STATE
node operator/manage.mjs enable STATE
node runtime/send.mjs once STATE
node operator/manage.mjs status STATE
node operator/manage.mjs disable STATE
node operator/manage.mjs upgrade NEW_CONFIG STATE
node operator/manage.mjs rollback STATE
node operator/manage.mjs uninstall STATE
```

预检只验证本地绑定和文件。若尚无本地摘要会显示 `awaiting_summary`。摘要出现后重新预检，确认 `validated_summary`。安装后默认停用。按需在外部调度单次进程，主机建议每分钟一次。输出 JSON 中 `lastReceipt` 和 `stream` 用于核对上次确认序号，成功还需核对页面的最近入库时间、值和质量。关闭调度并 disable 可停止。重复安装相同配置保留原流。单槽 SQLite 先提交再发报，满时停止采集，可能丢失中间摘要。仅抑制紧邻的相同快照。保留源数据直到确认。断网、限流及服务异常按 1 到 300 秒退避。暂停或待重试退出 2，参数、文件和锁错误退出 1。401、403、计划变更或回执不符请先核对测试身份及队首，再由维护人决定是否 enable。不得手改队列。

邀请试接中，切换至新批准的计划时先停调度，排空队首并 disable。将生效清单按原始字节保存到新目录，配齐同级样本。新配置填写新摘要、修订号和新增字段 `base_sha256`（紧邻上一版的清单摘要，首版省略）。执行 `node operator/manage.mjs rebind NEW_CONFIG STATE`，保留序号，替换为新计划对应的摘要源，再 enable。须保持原安装、凭据、有效期与 CA。跨版回退也要在线复核并生成下一版计划，禁止直接复用旧修订号。运行包会在发报前核对在线回执。若跳过中间版本，须逐版核对并绑定，不可改写队首。

邀请续期时，由维护人从平台核实第几期、确切的到期毫秒值和是否换钥。用当前配置副本只更新 `expires_at`，每次精确增加 86,400,000 毫秒。更换业务凭据时另更新 `credentialFile` 与 `collector_sha256`。先预检，平台确认生效后执行 `node operator/manage.mjs renew NEW_CONFIG STATE`。同一写锁保护下保留启停、流、序号、待确认原包与退避，不恢复暂停，不回退旧凭据。发生 `writer_busy` 时等待当前单次发送完成。若原包已超过接收时效，保留队首人工对账。下一次试报核对新回执和平台读回。主机本地截止时间单独维护，`renew` 只允许同凭据延长一天，不能替代平台授权或主机换钥。

仅允许同范围、同计划、停用且无待确认包时升级配置。保留上一配置用于回退，换钥后禁止回退旧身份。程序升级须另行验签，保留旧程序仅适用于兼容的状态版本。本候选仅支持本版本状态。卸载要求停用且无待确认包，注销本地运行状态。另行撤销平台安装，核对输出的残留项，按授权保管或清理本地数据。若撤权时存在未确认包，保持隔离，交由负责人员对账。
