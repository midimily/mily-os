# E023 · 原生 VPS 受限源码构建反馈

日期：2026-12-11（Asia/Hong_Kong）。证据来自用户回传的终端片段；没有连接 VPS，尚未取得完整原始诊断文件。脱敏结构化记录见 [机器记录](p0-native-vps-build-2026-12-11.json)。本次只确认一次原生构建成功，正式阶段及完整 alpha 状态不升级。

## 已取得的现场结果

此前用户确认 B 为 Debian 12 amd64、1 CPU、总内存 954 MiB。用户执行已交付的 `e022-memory-fix-1` 工具后回传：

| 项目 | 用户回传结果 |
| --- | --- |
| 源码候选 | `/var/lib/mily-build/output-e022/mily-os-platform` |
| releaseId | `e022-3a688afc388403567d0935dd` |
| app buildId／文件数 | `alpha-dev-1796985120555`／24 |
| 候选签名 | `signed:false`，尚未进行部署所有者签名 |
| 诊断目录 | `/var/lib/mily-build/e022-memory-retry.HPhStT` |
| scope／日志／build 退出码 | 脚本摘要确认三者均为 0 |
| OOM | 计数未增加；未回传 before／after 的绝对值 |
| 构建 scope 峰值 | 367665152 字节，即 350.6328125 MiB |
| 相对 512 MiB 限额余量 | 161.3671875 MiB，仅表示本次 scope 峰值与上限之差 |
| foundation | 41 需求、22 任务、14 验收＋8 补充、文档与包边界通过 |

恢复脚本在构建前核对 scope 成员、memory.max=536870912、memory.swap.max=0；原始属性及计数仍待核对。终端末尾的 `tests 6 / pass 6` 是最后一个测试文件，不能写成完整套件只有 6 项，也不据此宣称已逐项核验现场全部 172 项。

本机交付的预期源码归档 SHA256 为 `d3c8742972774ef0c4f2f8bba30888a841d7ba8a0d796891d5822ef5a37558d6`，SOURCE.json SHA256 为 `40a3eb44649f701b788e400d313a758373c1e8f5b7ad9364cdaa60f08c957e63`。这是交付来源，不冒充本轮从 VPS 重新读取的摘要；现场 provenance 可在后续只读核对中补齐。

## 结论与下一步

此前总内存 1024 MiB 门槛和构建过程的阻塞，已在本次修订、原生执行中走通。保留成功候选和诊断目录，不重新运行恢复脚本、不搬移输出、不修改 SOURCE.json；无需重传 SDK 或重建候选。

用户随后完成只读 runtime 检查：`free -m` 显示 available=572 MiB，稍后的检查进程报告 availableMemoryMiB=571，唯一拒绝原因是 `host MemAvailable below 768 MiB`，按显示值尚差 197 MiB。两次读取的 1 MiB 差异不影响判断，不能归因为同一时刻数据矛盾。

| 后续现场数据 | 值 |
| --- | --- |
| 宿主总内存／检查时可用 | 954／571 MiB |
| free 的 used／free／buff-cache／available | 382／78／659／572 MiB |
| swap 总量／已用／空闲 | 2399／208／2191 MiB |
| runtime admitted／capacityValidated | false／false |
| cgroupLimitMiB／cgroupAvailableEstimateMiB | null／null，错误文案明确为可见层级未观察到有限上限 |

这里的 null 不是 0，也不是宿主物理内存无限；检查只覆盖当前进程可见的 cgroup。MemAvailable 已估计可回收缓存，659 MiB 缓存不能再相加；Swap 不属于此策略要求的物理可用内存。参见 [Debian free 文档](https://manpages.debian.org/bookworm/procps/free.1.en.html)。没有启动平台，因此本次结果是预检拒绝，不是运行 OOM，也不能据此断言 954 MiB 原生硬件绝对无法运行。

当前结论是“原生源码构建已成功，现有共存负载下不满足本版运行准入”。保留候选，暂不签名安装、初始化或启动；不继续机械重复相同检查，不下调门槛或清缓存来制造通过。若继续运行测试，应先增加可用物理资源，或另用专用宿主；本机已有 2 GiB 对照回归，因此建议将 2 GiB 总内存作为下一轮工程测试配置，但它不是原生最低配置或容量承诺，也不授权购买／扩容／迁移操作。

资源实际变更后，再按[重试手册第 3.1 节](../releases/VPS_MEMORY_RETRY.md#31-原生构建成功后的只读检查)核对，至少要求检查时 MemAvailable 达到 768 MiB 且其他准入条件全部满足，随后仍需原生安装和运行验收。同机扩内存且文件完整时，无需重建 SDK 和成功候选。

构建峰值不能代替服务运行内存需求；一次成功不能给出长期容量结论，也不能证明此前 SIGSEGV 的根因是 QEMU。原生安装、账户初始化、服务启动／登录、systemd 自启及 24 小时容量仍待验证。历史本机实验保留在 [E023 实验记录](P0_SMALL_VPS_2026-12-11.md)，已签名交付目录保持原样。
