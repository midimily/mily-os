# E030-B · 现有平台的产品总览升级与回退

2026-12-16 · `0.1.0-alpha.1-test.e030b` · Debian 12 amd64 · [验证记录](../acceptance/P0_E030B_RELEASE_2026-12-16.md) · [A 端试运行](VPS_E030_PASSIVE.md)

**先做第 1 步，上传和预检不会停止服务。第 2 步会短暂停止 B 的监控平台。** 本包仅升级已完成 E029 的 E025。A 的微搭AI、原采集器、TLS、域名、8447 端口和证书同步机制均保持不变。无需重新初始化、修改 nginx、传令牌或配置 OpenAI。

**内存风险。** Mac 上的跨架构 QEMU 测试在 900 MiB 下完成升级及回退，512 MiB 下新版启动触发 OOM。原 E025 在相同仿真中也曾失败。服务原本在原生 VPS 上运行，不能据此推定新版一定能启动。本次保留原生单元的 512 MiB 上限，未认证长期容量。先核对现场余量，禁止在故障后循环重启或直接提高配额。若无法接受监控平台短暂停机，请停在第 1 步。

## 1. Mac 验签、上传和预检

所有命令都在 Mac 执行。使用已经核对 SSH 主机密钥的终端、Python 3 和 OpenSSL 3。每条远端命令可能要求一次 root 密码。沿用 E029 已签名的两台主机映射，B 为监控平台，A 为微搭AI。脚本在连接前打印目标地址。若不符请中止。未验证的主机密钥不得跳过。

若从 ZIP 解压到其他位置，第一行改为进入解压后的 `e030-overview` 目录。只需使用 Mac 操作包，勿手工复制或覆盖服务器文件。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e030-overview &&
bash field.sh verify &&
bash field.sh upload &&
bash field.sh preview
```

| 命令 | 正常结果 | 影响 |
| --- | --- | --- |
| `verify` | `Verified E030-B offline`，版本与下面的摘要一致 | 本机核对公钥指纹、签名索引、操作脚本、主机映射及压缩包 |
| `upload` | `Verified E030-B at /opt/mily-os/e030b-c353755f8a5c36386535eb9a` | B 验签、解包到独立目录。重复上传会复核已有目录。不会切换版本 |
| `preview` | 原版 `identityReady=true`、`https=200`、`pageDigestVerified=true`，生产范围和双路行数可见，最后为 `admitted=true`、`changed=false`、`requiresBriefStop=true` | 检查 E025、授权、采集计划、DNS、TLS、单元、内存、Swap、磁盘和压力。只读生产数据库 |

本次发布编号为 `e030b-c353755f8a5c36386535eb9a`。平台安装压缩包 SHA-256 为 `f7d04f1a118bbf25717bebbb9c59b43033811b5ed853a64072a3d68b40eeb167`。若 `alreadyActive=true`，先核对第 3 步。只有 E025 原版本 `e025-ac9e0953c7ba72ed77d31533` 可作为起点。预检失败请先核对错误，保留原版运行。

在操作窗口前确认 A 的限时观察已经结束，或在原 `e030-passive-r2` 目录用 `bash field.sh status` 核对，必要时用 `bash field.sh stop` 结束观察。暂停手工上报、登记、备份、轮换和其他发布。关闭反复刷新的页面。原生 B 至少需总内存 900 MiB、可用内存和可用 Swap 各 256 MiB、/srv 和 /opt 各 1 GiB 空闲。实际备份另按实例大小复查空间。

## 2. B 维护窗口切换

第 1 步通过且已安排停机窗口时执行。脚本会重新检查条件。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e030-overview &&
bash field.sh apply
```

1. `phase=stopping` 表示 B 将停止 `mily-platform-e025.service`。A 的业务进程不会停止。
2. `backupVerified=true` 表示平台账号已核对停写备份。记录 `transaction`，副本在 B 的 `/srv/mily-platform-e025/e029-<transaction>/previous`。备份中有敏感数据，不要下载或分享。此时的 `changed=false` 只指备份步骤。
3. B 写入 `/etc/systemd/system/mily-platform-e025.service.d/30-mily-overview.conf`，仅在服务的文件系统视图内将候选应用目录只读挂载到 E025 应用路径。原程序和实例指针不变。重新加载 systemd 后启动原单元，沿用原自启方式和资源限制。
4. `activeRelease=e030b-c353755f8a5c36386535eb9a`、`pageDigestVerified=true` 及最后的 `operation=apply`、`changed=true` 表示切换并验证首页成功。`dataRestored=false` 表示使用当前数据。重复执行已激活版本会返回 `alreadyActive=true`。
5. 若出现 `recovering` 及 `recovered=E025`，本次发布失败，已恢复原程序。命令仍返回非零。SSH 中断或结果缺失先核对状态，不重复执行 apply。

## 3. B 状态、公网和授权核对

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e030-overview &&
bash field.sh status &&
curl -q --noproxy '*' --connect-timeout 5 --max-time 15 -fsS \
  -o /dev/null -w 'B HTTPS=%{http_code}\n' https://mily.midimily.com:8447/
```

- B 应显示 `selected=E030-B`、`service=active`、`identityReady=true`、HTTPS 200、目标发布编号及首页摘要匹配。生产行数不应无故减少。Mac 公网请求应返回 200。
- 在[控制台](https://mily.midimily.com:8447/)刷新并登录。标题环境为 `production`，切换到 `vite-ai/test` 应只显示该环境的数据。回到生产后展开证据，核对平台接收时间。`login=not_checked` 表示脚本未替你登录。
- 旧样本已过期时可能显示 0/12。没有新的上报时，刷新看板不会制造新数据。维护结束后再按第 4 步单独验证采集。
- 新版仍沿用 `mily-platform-e025.service` 名称。**启用总览时不要使用旧 E025 的部署回退或 E029 的 B 端管理脚本。** E029 的 B 端要求没有额外的 systemd 配置。需要轮换或调整生产授权时，先按第 5 步退回原程序，再用原运维包。证书定时同步和 E030-A 容量查询无需切回。

## 4. A 端另开 15 分钟观察

本步骤会真实写入样本。先记录同流量下至少 15 分钟的请求量、P95、错误率、服务重启次数和主机压力。没有现场性能对照时，先不要延长窗口。以下命令使用原 A 端 R2 包。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e030-passive-r2 &&
bash field.sh verify &&
bash field.sh capacity 15 &&
bash field.sh check
```

B 应为 `admitted=true`，A 应为 `service=pass`、`pressure=null`、双队列为空、`reported=false`。符合后单独启动。

```bash
bash field.sh start 15
```

先输入 B 再输入 A 的 SSH 密码。约 70 至 90 秒后在同一目录执行。

```bash
bash field.sh status
bash field.sh capacity 15
```

核对本轮 `event=reported`、两路回执、B 行数和时间推进。总览每 60 秒读取平台已存记录，正常被动样本为主机 5/5、进程 1/3、任务 0/4，合计 6/12。live、ready 和任务没有新证据，整体仍未知。若业务性能下降，立即在 A 包目录执行 `bash field.sh stop`。窗口结束至少 180 秒后检查过期。观察不自动续期。详见[A 端手册](VPS_E030_PASSIVE.md)。

## 5. B 回退与中断恢复

如已启动 A 端观察，先结束观察。正常退回原 E025 只移除本包匹配的只读挂载配置，保留新样本、审计、退出和撤权记录。不会复制旧数据库。回退也需要短暂停止平台。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e030-overview &&
bash field.sh rollback &&
bash field.sh status
```

看到 `selected=E025`、原发布编号、`identityReady=true` 和 `pageDigestVerified=true` 后，刷新浏览器确认原分视图。若 SSH 在停服或重新加载期间中断，先运行 `bash field.sh status`，确认平台停止或配置加载中断，再执行以下恢复。此操作强制重新启动原 E025。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e030-overview &&
bash field.sh recover &&
bash field.sh status
```

若出现未知配置、签名不匹配、证书异常、状态仍不明确或恢复失败，停止切换，在 B 本机核对 `systemctl status mily-platform-e025.service --no-pager`，不要手动清库、重做 init、覆盖 E025 或反复重启。
