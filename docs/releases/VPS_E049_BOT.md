# E049 · vite-ai 企业微信机器人通知监控

适用 mily-os `e049-8991974bfd505950d7657794` 和 vite-ai `1.9.0-1`。仅限原 Mac 维护人。生产计划独立于公众号，安装身份 `vite-ai-production-e049`。已确认汇总全部当前和后续接入企业。只传成功、失败、未知三个数量与协议必需的窗口时间、流和序号等字段。不发送聊天消息，不传群名、成员或企业标识。

## 在 mily-os E050 上维护

vite-ai 保持 1.9.0-1 和原有授权。使用 `pnpm --silent platform:e050:audit` 只读复核。以下 E049 的维护步骤中，凡调用 `platform:e049:bot-operator`，在操作名后追加 `--e050`，例如 `pnpm --silent platform:e049:bot-operator status --e050`。这会校验独立的 E050 维护包，保留既有凭据目录和互斥锁。回退 E049 后使用原命令。核对版本无需轮换或撤销。

## 一次核对上报和网页

在原 Mac 仓库运行 `pnpm --silent platform:e049:audit`，也可双击 `scripts/release/e049/Audit-e049.command`。按顺序在原生终端输入 vite-ai 和 mily-os 的 SSH 密码，再在单独打开的 Chrome 登录有生产查看权限的账号。无需 MySQL 密码。不启动采集、不更换凭据、不触发模型或通知。

工具核对生产定时器、当前授权的窗口、入库时间、网页版本和显示。零样本只确认窗口到达。取证跨窗口、退让、过期或任一环节缺失时不判定同一轮通过。页面和运行证据仅保存在本机 `.local/e049/`，不要公开截图或原始文件。该操作不批准发布或签署阶段验收。[最近一次脱敏核对](../acceptance/E049_ALPHA_AUDIT_2026-12-22.md)。

只查 vite-ai 调度覆盖可用 `pnpm --silent platform:e049:audit --ticks`。按本次开机近六小时可见的首尾事件统计，中间没有记录的时点单列，重复事件保留为待核。原始业务数据不会回传。日志可能包括修复或换钥前的事件。

## 日常查看

登录监控网站，选择 vite-ai / production，打开「智能诊断」，查看「企微机器人自动通知」。每五分钟第 47 秒采集上一个完整 UTC 五分钟窗口。窗口以投递记录创建时间划分，成功要求实际发送和网关都确认 sent。未知仍计入分母。投递率无法说明成员是否已读。无样本、未接入、过期、查询退让各自独立。

- 启用后的第一个不完整窗口显示 new_scope。等待下一个完整窗口即可。没有通知时会收到三个 0，页面应为无样本。
- 日常只读核对用下列第一行。要同时核对两边，运行第二行并保留终端。向导先登录 vite-ai 再登录 mily-os，自动比对两个不同窗口及后续入库。短时内没有新回执时保留定时器，结束观察不影响定时运行。

```bash
pnpm --silent platform:e049:bot-operator status
pnpm --silent platform:e049:bot-operator watch
```

也可双击 `scripts/release/e049/Watch-bot.command` 进行只读核对。查询恰逢服务锁占用时会短暂等待。需要交接给 vite-ai 维护人时，原 Mac 运行 `pnpm --silent platform:e049:bot-response`，从已核对的本机回执生成脱敏 ZIP。只有相同生产范围、同一授权且已匹配的窗口才能导出。该快照只表示记录时的状态，不会联网、签发或传递令牌。

## 首次接入

已启用后不要重跑本节。入口和凭据均不在网页。运行前保留两份原始 ZIP 及解压目录，使用已校验的服务器 SSH 主机密钥。仅向原生终端输入密码。

1. 运行 `pnpm --silent platform:e049:bot-review`。两份交付都要通过原有公钥验签、版本固定、文件哈希核对及协议比对。签名测试结果是隔离证据。运行 `pnpm --silent platform:e049:bot-check` 复核本机工具。缺少维护包时可在原 Mac 用 `pnpm --silent platform:e049:bot-build` 生成独立签名维护包，不重新构建网站。
2. `scripts/release/e049/Inspect-vite-ai.command` 只读检查软件、定时器、索引和权限。先输入 vite-ai SSH 密码，再输入该机 MySQL root 管理密码。只读取固定元数据，未知项不能当作缺失项。
3. 首装需明确批准数据库变更。在 `scripts/release/e049/Setup-vite-ai.command` 输入 `SETUP E049`。安装后默认关闭，校验文件。仅在确认缺少索引时执行交付物的在线 DDL，要求 INPLACE 和 LOCK=NONE，元数据锁等待 1 秒。可能产生磁盘负载。遇到异名同类索引、同名异常索引或冲突账号时停下复核。专用本机账号只读 11 列、连接上限 1。密码在 vite-ai 生成，不回传。看到 EXPLAIN OK 后退出，主服务保持运行。
4. 运行 `scripts/release/e049/Start-bot.command`，确认范围后输入 `BOT E049`。向导核对停发和安装文件。首次独立签发，mily-os 自动校验副本并短暂停写，切换后核对页面、公众号和测试登记。只有 HTTPS 返回匹配计划才交接采集文件。读取身份留在平台侧，审批私钥留在原 Mac。正式签发后的首次登记必须在 15 分钟内完成。已登记时复用原授权。
5. 在 Type ENABLE 提示下输入 `ENABLE E049 ALL`。保留窗口观察真实回执。资源保护生效时等待，禁止强行启动单次采集。已经完成交接但在启用时退出，可运行 `scripts/release/e049/Resume-bot.command`，只复核已交接文件和生效计划并启用。已运行则只观察。无需重新签发。

## 故障处理、换钥和撤销

- 资源压力、连接池证据不足、开关或时钟异常可能跳采。先查 vite-ai 包的 `bash field.sh status`。有 halt 时单独停止机器人，核对原队列、授权和数据库，禁止重置序号或删除队列。不会补造缺失窗口。
- 现场安装阶段码 50 对应压力退让。首次建索引后若中止，先只读核对。发现已有未确认的数据库账号、权限不完整或待确认的配置文件，由维护人检查，不要重置密码或清库。
- 30 天有效期，每日最多 320 点，正常 288 点。换钥前先在 vite-ai 发包目录执行 `bash field.sh stop` 并确认定时器关闭，队列保留。原 Mac 运行 `pnpm --silent platform:e049:bot-operator rotate`，按提示确认。沿用同一计划，核实旧凭据拒绝后才交接。
- 永久撤销运行 `pnpm --silent platform:e049:bot-operator revoke`。只停止该机器人定时器，mily-os 独立撤销机器人读写身份，核对旧凭据被拒。撤销后另查公众号新入库。回退到不支持此资源的旧版本前先撤权。不会自动清理保留队列、账号或数据库索引。
- 网络中断后先执行只读核对，确认服务状态与签发时间。若备份或服务恢复未确认，立即按[平台手册](VPS_E049.md)核对状态，不盲目再签发、恢复旧库或回退其他业务。

## v1.9.0 定时服务权限兼容

2026-12-22 的原版安装通过了手动 EXPLAIN。首次定时执行却出现 `credentials`、`halt=true`、序号 0。手动检查读取 root 私有目录，定时服务用独立账号读取 systemd 提供的只读文件。现场以公开的 Debian 版本文件复现了 root 持有、0440、具备 ACL 的布局。原始入口只接受当前用户所有、组权限位全关的文件。Linux 中有 ACL 时组权限位表示掩码，是否允许整个组读取要看实际 ACL 条目。[systemd 凭据说明](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html) · [Linux ACL 规则](https://man7.org/linux/man-pages/man5/acl.5.html)

- `scripts/release/e049/Check-bot-runtime.command` 使用同一账号和公开文件在临时服务中检查属主、ACL 存在性和挂载方式。临时服务无法访问原凭据和队列。
- 仅在 v1.9.0 首次出现上述故障且已批准修复时执行 `scripts/release/e049/Repair-bot.command`。输入 `FIX E049 ACL`，核对原计划、原包、文件及序号。公开文件通过修复后代码的实测才会停用机器人，保留队列，在 `/var/backups/viteai-e049-main-1.9.0-1.mjs` 备份原入口并原子替换单文件。按提示输入 `ENABLE E049 ALL`，原签名、服务、账号、权限及资源检查继续有效。若已启用，只需 watch。
- 补丁只在定时路径增加对 root 所有、只读挂载、单链接、0440 且 ACL 唯一具名读者为该服务账号的支持。组和其他用户均无权限。检查与读取用同一文件描述符。拒绝额外条目、宽权限或可写挂载。手动检查沿用原有权限要求。
- 维护人确认需要撤回本地兼容改动时，运行 `python3 -I -B scripts/release/e049/repair.py restore`，输入 `UNDO E049 ACL`。仅停止该定时器，恢复签名包内的原始入口，保持停用。此操作保留平台授权。若要永久关闭，再走独立撤销。后续更换官方 vite-ai 发送包前先核对其对该布局的支持，禁止覆盖新版本。
- 原入口 SHA-256 为 `1599881dceff11643d0fb5207c828cd4f6a34ec280d0edee2acc95cec1b2b63a`，兼容入口为 `5e65c28b8d18ba73968ec7c4c3fd39d69069e20523ddbb5fdcdb0df29c0bc1e6`。原始 ZIP 和 Debian 包不变。安装实例含一处本地修改，需由 vite-ai 在其下版签名包中纳入。
