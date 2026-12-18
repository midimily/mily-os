# E034-R2 · 米立AI监控平台 B 发布手册

2026-12-18 · `0.1.0-alpha.1-test.e034r2` · Debian 12 amd64 · 单机增量试装

**本次只在 Mac 操作 B（64.176.43.239）。** 选择低峰，预留一次短暂停服。A（119.29.100.138）保持现有 E031 上报，不重装、不重启 Product。网页仍用 [https://mily.midimily.com:8447/](https://mily.midimily.com:8447/)，沿用原证书和账号。发布不会启用新采集、外发告警、AI 或付费请求。

| 交付项 | 值 |
| --- | --- |
| B 当前应用 | `e030b-c353755f8a5c36386535eb9a`，E025 服务与 E029 生产登记保留，E031-B 已启用滚动归档 |
| 目标应用 | `e034-97bd3d89c18cdd2eb4d09604` |
| 上传文件 | `mily-os-platform_0.1.0-alpha.1-test.e034r2_debian12_amd64.tar.gz` |
| 上传文件 SHA-256 | `9d3bee4e56a64cbc05eae31471c8d0ca12ff1c3d96f8dd23e5e34f46e01104a2` |

## 首次 E034 发布止于 preview 时

本手册适用的现场为 B 仍挂载 E030-B、旧版已验签上传、没有进入停服切换的情况。原包保留在独立目录。无需清理上次上传，也不要先重启、回退或手改 systemd。若实际已切换至第一版 E034，请勿用本包跨版本覆盖。

R2 的网页与业务程序和首包一致。修复点在发布前的就绪检查。它不要求一台持续运行的旧服务永久保存启动日志。缺少可识别的启动事件时，R2 只对已稳定运行至少 60 秒的服务核验应用挂载、服务进程、两个监听进程、内部身份接口、HTTPS 证书及网页摘要，前后复核启动批次与监听归属。若日志已明确记录失联、身份不可用、版本或来源冲突，检查仍会拒绝继续。无法读取日志也不放行。

看到 `identityEvent=not_observed`、`identityProbe=expected_refusal`、`listenerOwnersVerified=true` 表示内部身份服务按约定拒绝了不带凭据的请求。该检查不访问用户账号，不会创建会话。请用新的隐私窗口实际登录一次，确认身份功能。每次切换和回退启动后仍要求新启动批次的 `ready`、`identityAvailable=true`、正确的版本和来源。最终成功还需确认新版本号和双路接收时间。

## 1. 由维护人在原 Mac 发布

原目录已就绪。需要 Bash、Python 3、OpenSSL 3、SSH，已核对并保存 B 的 SSH 主机密钥。密码只输入 SSH 自身提示。使用 ZIP 时只在可信来源核对 ZIP 摘要后解压，勿覆盖原目录。脚本会上传已签名的压缩包，无需手动 scp 或在 VPS 构建。不要并行运行旧发布、备份、证书切换或轮换管理脚本。

**正常发布只需执行这一组。** `verify` 离线验签，`publish` 自动上传、预检、停写备份、切换、启动并检查状态。停服期间网页及两路接收会短时不可用，实际时间由实例大小及启动速度决定。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e034-platform-r2 &&
bash field.sh verify &&
bash field.sh publish
```

若想先评估停机窗口，可改用下面的分步方式。头两步只放置文件和预检，看到 `admitted=true` 再择时执行第三步。已完成上面的一键发布可直接去第 2 节。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e034-platform-r2 &&
bash field.sh upload &&
bash field.sh preview
```

```bash
bash field.sh apply && bash field.sh status
```

| 阶段 | 应看到的结果 | 实际发生的动作 |
| --- | --- | --- |
| 本机校验 | `Verified E034-R2 offline`，版本和上表一致 | 核对固定公钥、签名索引、压缩包和操作文件 |
| 上传和预检 | 旧版 `activeRelease`、`retention.guards=true`、`admitted=true` | B 二次验签，在 /opt/mily-os 下独立放置。校验 E025、E030-B、E031、生产计划、TLS、域名和主机余量 |
| 停写备份 | `phase=stopping`，随后有 `transaction` 和 `backupVerified=true` | 留存这次 32 位十六进制事务号。拷贝并核验完整 instance，尚未切换时 `changed=false` 正常 |
| 切换 | `selected` 指向上表 E034，`https=200`、`identityReady=true`、`pageDigestVerified=true` | 修改原 systemd 服务的只读应用挂载，启动并校验本机 HTTPS、身份、页面和脚本哈希。服务名仍为 `mily-platform-e025.service` |
| 状态 | 最后一轮 `activeRelease` 为 E034、`retention.guards=true`。首次升级通常显示 `resources.test=absent`、`testRoute=false` | 生产 v1 保留，尚未给 v2 开测试授权。已是同一版本时会报告 `alreadyActive=true`，不会再次停机 |

预检要求主机总内存至少 900 MiB，可用内存与空闲 swap 各至少 256 MiB，/srv 和 /opt 各至少 1 GiB 空闲，同时校验压力、E031 文件与定时器、每路记录数低于 4800。身份或版本不匹配、证书或磁盘异常、归档未就绪时先处理原因，不绕过检查。原生服务 512 MiB 上限不变。隔离演练不代表真实容量已通过。

## 2. 确认生产上报延续

1. 在 Mac 打开网页，刷新后用原账号登录，选择 `vite-ai / production`，核对主机和主服务最近接收时间。首次升级后没有新增 v2 卡片属预期。若 A 仍为被动模式，常见为 6/12，live、ready 和任务摘要不会因 B 升级自动补齐。
2. 等待两至三个上报周期，在同一目录执行下一条命令。与发布末尾的 retention 输出对照，`lastHostReceivedMs` 和 `lastApplicationReceivedMs` 应各自推进。归档后总条数可能减少。若持续不动，先核查 A 状态、队列和压力。不能以网页 200 或进程存活代替双路回执。
3. 在 15 分钟、60 分钟、24 小时及首次轮换后复查接收时间、归档、内存、重启次数和界面。若出现异常重启、OOM、生产数据中断或授权越界，停止新增上报并按第 4 节回退。

```bash
bash field.sh status
```

需要查看 A 时仅执行只读状态命令。

```bash
bash ../e031-continuous/field.sh A status
```

E031 原定时器继续运行。旧管理脚本对 B 版本有固定要求。升级后用本包的 `status` 检查 B。不要用旧 E030-B 或 E031 脚本改配置、停用或重新启用采集。若必须重走旧 A 启用流程，先将 B 回退并确认 E030-B 正常。

## 3. 可选，给微搭AI开通独立 test 联调

**等生产 v1 复核通过、微搭AI已准备接收凭据时再执行。** 开通、轮换和停用分别会短暂停服并自动备份。使用原 Mac 项目目录和 Node.js（本机以 22.22.3 验证签发）。受限于 `operator` 已有 `vite-ai/test` 授权。签发后 15 分钟内需完成登记，Mac 与 B 时钟要一致。授权期 29 天。

```bash
bash field.sh authorize-test
```

记录输出的 `Private Mac receipt`，按末行提示运行 `probe-test`。该回执号和备份事务号不同。也可在 Bash 中交互输入。

```bash
printf '请输入本次 32 位 Mac receipt 并回车\n'
read -r receipt
bash field.sh probe-test "$receipt" && bash field.sh status
```

预期 `authenticatedPlan=true`、`reported=false`、`environment=test`、`resources.test=configured`、`testRoute=true`。探测只读取活动计划，无模拟写入。授权前、无采样、过期、禁用时均不得认定业务正常。网页登录 `operator` 选择 `vite-ai / test` → 资源指标，待微搭AI实报后核对观测时间、质量、计划、证据及 `resources.lastReceivedMs`。本版不提供 v2 production 授权。

| 微搭AI联调参数 | 约束 |
| --- | --- |
| 安装范围 | `vite-ai/test`，`vite-ai-test-e034`，资源 `approval-notice`，沿用 E033-E 开发包，清单 1.1.0 |
| 清单摘要 | `c7703d85c8b8edf27f45dfed1a19f73b3e5096c563f5fbb3187b85d6a324281e` |
| 活动计划 | `f1fff87d1df219d52e7bb71dacae6798d2b1034ed4e104611bef36d2486a9d1a`，仍须通过 GET /v2/plans/active 获取和核对 |
| 上报 | 同域 HTTPS，POST /collector/v2/batches，Bearer 凭据，最多 8192 字节。按 E033-E 的 v2 批次、唯一流和连续序号匹配回执，超时重发原批次 |
| 首批定义 | `approval_delivery` 任务摘要最短 60 秒，`notice_send` 比例最短 900 秒，每日最多 2000 点。无真实成功或分母为零应保留未知 |

Mac 私有目录为项目下的 `.local/e034-owner/`。签名私钥 `owner.pem` 仅由原 Mac 保管，单独安全备份。仅将本次回执子目录下的 `collector-token` 通过私密渠道交给指定测试上报进程。不要复制整个目录、上传 Git、粘贴到聊天、命令行或日志。脚本不登录 A、不分发采集令牌。B 只收到该令牌的摘要和独立的读取授权材料。测试凭据不能复用作生产凭据。

到期前轮换、已停用后重新启用或回退后重装已有测试库，执行下条命令并用**新回执**重复探测。必须等上一次登记完成后再签发下一份授权。先暂停测试流，更新凭据后再继续原序号，旧凭据失效。若授权 SSH 中断，先检查状态并用本次回执探测，勿盲目重签。

```bash
bash field.sh rotate-test
```

只需撤销测试访问并保留数据时执行下条命令，预期 `disabled` 或未开通过时为 `absent`。

```bash
bash field.sh disable-test && bash field.sh status
```

## 4. 失败处理与回退

- 预检拒绝时尚未执行本次切换。上传中断可再次执行 `upload` 后 `preview`。遇到锁冲突先等当前操作结束。SSH 中断先执行 `status`，观察服务实际版本。若锁仍被占用，稍后再查。若提示 `Negative or mismatched identity event`、`Unexpected listener owner` 或身份探测失败，保留脱敏报错，在 Mac 项目根目录执行 `bash scripts/release/e034/diagnose.sh`，不要手改检查脚本。
- 停服后备份失败会尝试启动原版本。新版本启动或启动校验失败会尝试挂回 E030-B，看到 `recovered` 仍应重新验证生产接收。最终状态查询报错并不表示一定回退。
- 应用可用但需退出试装时，先暂停 v2 写入，再执行以下命令。回退保留实例与升级期间新增的 v1、v2 数据，旧版不会开放 v2。若之后重发 E034，原测试授权会停用，需按第 3 节轮换。

```bash
bash field.sh rollback && bash field.sh status
```

若确认中断后服务停在 inactive、failed 或 systemd 尚未重载，使用恢复命令强制切回已核验的 E030-B 并启动。若签名、来源版本或单元配置不同，保留错误信息排查，不删除数据或手改挂载。

```bash
bash field.sh recover && bash field.sh status
```

恢复成功后再次完成第 2 节。以上操作均不将数据库倒回旧时间点。

## 5. 核验备份

每次切换前的备份位于 B 上 `/srv/mily-platform-e025/e029-<transaction>/previous`，同目录的 `before.json` 用于核对清单。含敏感配置，属同机私有副本，不包含 Mac 签发私钥。独立归档目录、系统配置和程序包需另行保管。副本占用空间，反复操作前先核实余量。可直接核验发布时已有备份，无需重复停机。

```bash
printf '请输入 backupVerified 对应的 32 位 transaction 并回车\n'
read -r transaction
bash field.sh restore-check "$transaction"
```

预期 `restoreVerified=true`、`isolated=true`、`started=false`、`dataRestored=false`。脚本在临时目录重建并校验副本，撤销副本中的会话、票据和采集访问，结束后清理副本。不会恢复到正在运行的实例，也未验证整机灾备接管。仅需额外快照时才执行以下命令，会短暂停服。

```bash
bash field.sh backup && bash field.sh status
```
