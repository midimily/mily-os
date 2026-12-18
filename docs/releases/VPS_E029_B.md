# E029 · VPS B 生产登记、备份和回退

若已启用 [E030-B 产品总览](VPS_E030_OVERVIEW.md)，本工具会拒绝额外的单元配置。需要用 E029 管理登记时，先按 E030-B 手册切回原 E025，再核对服务。

适用 Debian 12 amd64，平台为 `e025-ac9e0953c7ba72ed77d31533`。目标域名 `mily.midimily.com:8447`，身份服务仅监听回环 3011。按[双机顺序](VPS_E029_RUNBOOK.md)执行。下列是 Mac 命令。任何时候均不需要在 B 安装编译器、重配 nginx、重签 TLS 或重新初始化用户。

## B1 至 B2 上传和预览

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os/artifacts/e029-vps
bash field.sh verify
bash field.sh B upload
bash field.sh B preview operator
```

预览检查已有 E025 包、状态、专用账号、systemd 单元和两库副本。首次应看到 `scope` 为 `vite-ai/production`，`changes` 为 register、grant、install、configure，`activated=false`。仅指定的现有用户获授权。停用账号、待同步撤权、安装冲突、部分登记或应用计划不符会中止。空变化代表已有匹配登记，不会重新签发。预览不修改业务登记，不向外传输副本。

若需单独检查 B 服务，可执行以下命令。它从当前 systemd 启动批次核对身份就绪并用域名校验本机证书。日志轮转可能使旧启动批次缺少证据，须结合真实浏览器登录确认。不要只看首页 200。

```bash
bash field.sh B status
```

## B3 维护窗口和备份

建议 A3 通过后再执行。登记本身包含强制备份。另需一份单独备份时才使用下列命令，它会停服、复制并核验完整实例、重新启动，成功后返回 transaction 及 `backupVerified=true`。单独备份不签发凭据。

```bash
bash field.sh B backup
```

正式登记只执行一次。保持 SSH 连接至出现最终结果。

```bash
bash field.sh B enroll operator
```

1. 校验固定 E025 版本、专用账号、已安装服务单元和签名清单。持有运维与证书同步锁，预览无变化则直接返回。
2. 短暂停止 `mily-platform-e025.service`，由 `mily-platform` 取得 manager 和 activity 两把实例锁。核对三库兼容性、完整性、未提交日志和空间。预留量按三倍实例文件大小加 128 MiB 估计。
3. 在 `/srv/mily-platform-e025/e029-交易编号/` 创建私有备份。核验文件摘要，保留 TLS 的 current 引用。锁库由候选实例重建，业务数据、身份、授权、审计和旧证据保留。空 WAL 由 SQLite 自行清理，未落盘日志会阻止切换。
4. 在关闭的副本重新计算差异，写入 production 业务、单账号查看授权、安装身份和应用计划。验证通过后用 Linux 原子目录交换切换整个实例。原实例保留在本次目录的 `previous/`。文件清单为 `before.json` 和 `after.json`。备份和 A 的凭据材料仅留在 B 的私有目录内，不下载到 Mac。
5. 重启同一个 E025 服务，验证启动批次、身份、8447 和 3011 监听、本机 HTTPS 200。记录成功输出中的 transaction。只有 `phase=stopping` 不能判断成功。

## B4 登录核对

在 [平台页面](https://mily.midimily.com:8447/)退出当前会话，再用本次指定账号登录。应同时看到原测试范围和生产范围。收到样本前 production 主机状态应为“已登记”、未知、0/5。若仍只有 test，先停止交接，检查是否登录指定用户、登记是否成功、是否发生回退。登录确认后回到[交接步骤](VPS_E029_RUNBOOK.md#2-登记成功后的凭据交接)。

## 失败及恢复

| 情况 | 操作 |
| --- | --- |
| 预览失败 | 未切换实例。核对现有版本、账号及撤权状态，不覆盖或手工改库 |
| 已停服但阶段输出中断 | 先查 `B status` 和 `B preview operator`。若事务仍持锁，等待结束。原子交换不会留下半对数据库 |
| 新版本启动检查失败 | 工具会尝试核对原备份和当前候选，未被更改才允许交换回原实例。见 `physicalRecovery=verified` 后再确认登录。若内容已变化，拒绝旧快照覆盖，可能保留停服状态 |
| 找不到首次签发编号或凭据可能泄露 | 停止 A 端操作，按下方轮换。不要查看令牌文件或继续复用不可信凭据 |

如 B 已停止且要求保留当前数据目录，可在确认现有数据完整后按下列命令启动。它只启动 E025 并检查状态。

```bash
bash field.sh B resume
bash field.sh B status
```

若在登记或轮换切换时中断、且尚无后续写入，可指定**该次切换编号**尝试物理恢复。它会停服，并核验当前目录与候选清单、原目录与备份清单。任一变化都禁止覆盖。单独 `backup` 的编号没有切换后清单，不能用于此命令。不使用该命令撤销已执行的安全撤权。

```bash
read -r -p '中断的登记或轮换 transaction > ' TX
bash field.sh B recover "$TX"
```

已产生业务写入时使用下列逻辑回退。先让 A 停止试验并归档。该命令重新备份最新实例，在副本停用生产采集令牌、撤销本次用户的生产查看权并记录审计。保留历史、其他账号及原 test 范围。它保留已撤销的安装记录，不能靠再次 enroll 绕过撤权。复核 B 仍可登录，原账号看不到 production，测试范围保留。

```bash
bash field.sh B rollback operator
bash field.sh B status
```

如只需轮换采集令牌，先在 A 核对两队列为空，备份并归档旧安装，再执行下列命令。只有新的 transaction 可以交接新令牌。A 重新 install、check，随后 transfer、once。新安装使用独立队列，旧队列留作查证，不自动补传。

```bash
bash field.sh B rotate operator
```

所有备份和候选均含敏感数据。保持在 B 私有目录，按运维保留策略处理。此版本没有自动清理历史目录。
