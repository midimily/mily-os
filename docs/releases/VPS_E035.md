# E035 · 平台页脚版本和监控缺项提示

2026-12-18 · 仅由维护人在 Mac 升级 VPS B（64.176.43.239，Debian 12 amd64）。VPS A 继续按原计划上报。此次更新不写入微搭AI仓库，也不启用测试授权、模型、通知或新探测。

| 核对项 | 值 |
| --- | --- |
| 唯一可升级基线 | `e034-97bd3d89c18cdd2eb4d09604` |
| 新版本 | `0.1.0-alpha.1-test.e035` |
| Release ID | `e035-b78096a094b1767c45f80d9d` |
| 构建时间 | 2026-12-18 10:29:29 UTC+8 |
| 签名 tar.gz 的 SHA-256 | `656b84d963db008a26395eac4e0af6f091bdb0512cbd4e77be83854b7562a204` |

## 1. 选择低峰窗口

维护人已回传 E034-R2 的 status，升级前保留该目录。若期间切换了其他版本，请先查实际版本。请勿与其他管理、备份或证书操作并行。升级会短暂停止 B 的网页及接收服务，A 端无需操作。SSH 密码只在本机提示时输入。沿用已核对过主机指纹的原 Mac、B 管理权限和 OpenSSL 3。

## 2. 发布

在原 Mac 上执行以下一组命令。使用 ZIP 时先核对来自可信渠道的摘要，解压到独立目录，进入包含 field.sh 的目录再执行后两条命令。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e035-platform &&
bash field.sh verify &&
bash field.sh publish
```

| 阶段 | 预期结果和含义 |
| --- | --- |
| verify | 本机显示 Verified E035 offline 和上表编号，核对签名索引、工具、压缩包和固定 B 目标 |
| upload | 在 B 独立目录二次验签，保留 E025 运行环境、E031 归档和 E034-R2 回退目录 |
| preview | 原页面摘要核对通过，轮换 guards 为 true，admitted 为 true。此时未切换 |
| apply | stopping 后先做停写备份。backupVerified 为 true 才切换只读挂载。新启动批次须通过身份、HTTPS 与页面摘要检查。保留已有测试登记状态。失败时脚本尝试恢复原挂载 |
| status | activeRelease 与上表一致，builtAt 为 2026-12-18T02:29:29.475Z，pageDigestVerified 和 retention.guards 均为 true。原本未授权测试时，test 为 absent、testRoute 为 false 符合预期 |

只预检可在同目录执行 `bash field.sh verify && bash field.sh upload && bash field.sh preview`，择时再执行 `bash field.sh apply && bash field.sh status`。重复 apply 在本版已运行时不切换。

## 3. 验收页面

1. 用新隐私窗口打开 [米立AI](https://mily.midimily.com:8447/)，登录前和登录后在底部对照上表。旧标签页请用浏览器重新载入（Mac ⌘R）。站内刷新按钮只查询数据，已加载的旧页面仍代表旧版本。页脚只标明当前页面的构建，不显示会话、主机或业务资料。
2. 验证实际登录，查看 vite-ai/production。在两三个采集周期内观察主机和应用最近接收时间各自前进。若仍是 7/12，预期同时提示 ready 未启用与 4 项任务摘要未接入。版本更新本身不会增加覆盖率。
3. 后续日常看版本只需查看页脚。若需排障，执行 `bash field.sh status` 对照两个接收时间戳、磁盘和 guards。版本号、网页可用、身份可用和业务健康分开判断。v2 测试仍按[原测试授权手册](VPS_E034_R2.md)独立审批，运行 E035 时仅用 E035 目录中的工具。

## 4. 中断和回退

SSH 中断、预检拒绝或版本不符，先在本版目录执行 `bash field.sh status`。若已经恢复 E034-R2，先查明失败阶段，无需再次回退。出现不认识的挂载、文件或身份冲突时停止操作，禁止手改校验或强行覆盖。

确实需要退回 E034-R2 且本版安装目录完好时，在同目录执行以下命令，期间 B 会短暂停服。

```bash
bash field.sh rollback && bash field.sh status
```

若切换在停服或重载中断，且已确认服务无法启动，用 `bash field.sh recover && bash field.sh status` 恢复前一版。两种操作只恢复旧版程序，不倒退数据。预期 activeRelease 回到上表基线，旧版没有页脚，需重新登录并核对两路回执。备份隔离检查可用 `bash field.sh restore-check <本次备份的32位交易号>`（将整段尖括号和内容换成交易号）。不自动覆盖在线实例。
