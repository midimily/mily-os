# VPS 部署边界与 alpha 双包准备

2026-12-17，[E034 发布手册](../docs/releases/VPS_E034_PLATFORM.md)适用于 E030-B 加 E031-B 的单机增量试装。[升级工具](e034/upgrade.py)沿用原服务和运行时。Mac 发布包入口为 `artifacts/e034-platform/field.sh`，未授权时 v2 关闭。不要把源码目录直接传到主机。

2026-12-17，[E033-F 候选](../docs/acceptance/P0_E033F_2026-12-17.md)的[直连 HTTPS 入口](e033f/https-guard.mjs)只供本机隔离构建。没有变更已签名的 E025、E030-B 或 E031。请勿将单个文件复制到现网。

2026-12-16，[E031 操作手册](../docs/releases/VPS_E031_CONTINUOUS.md)适用于已升级 E030-B 的双机。[采集器](e031/collector.mjs)与[轮换器](e031/rotate.py)均由独立 systemd 单元控制。通过[签名构建](../scripts/release/e031/build.mjs)和[打包校验](../scripts/release/e031/pack.py)生成 Mac 操作包。

2026-12-16，[E030-B 操作手册](../docs/releases/VPS_E030_OVERVIEW.md)使用[签名应用包](../scripts/release/e030b/build.mjs)和[服务只读挂载](e030b/upgrade.py)。沿用 E025 实例和资源限制。操作人已反馈 B 现场升级成功。

2026-12-16，[E030-A 定时试运行](../docs/releases/VPS_E030_PASSIVE.md)复用 E029 安装。新增 [A 端限时单元](e030/a.sh)、[被动调度器](e030/passive.mjs)、[B 端只读容量检查](e030/capacity.py)与[签名构建入口](../scripts/release/e030/build.mjs)。本机已验证部分路径，未开启 VPS 定时任务。

2026-12-16，[E029 操作手册](../docs/releases/VPS_E029_RUNBOOK.md)提供 [B 管理入口](e029/b.py)、[实例切换](e029/instance.py)、[A 安装入口](e029/a.sh)和[签名打包工具](../scripts/release/e029/build.mjs)。仅从验签后的包执行操作。

2026-12-15，[E028 核对手册](../docs/releases/VPS_E028_INSPECTION.md)提供 [A 端只读入口](e028/inspect-a.mjs)与 [B 端只读入口](e028/inspect_b.py)。使用独立诊断包，不替换 E021／E025，也不启动采集或登记安装。

2026-12-14，B 的增量升级入口为 [E025 域名直连手册](../docs/releases/VPS_E025_RUNBOOK.md)。[发布脚本](../scripts/release/e025/publish.sh)在 Mac 端验签和上传，[升级程序](e025/deploy.py)在 VPS 核对 TLS、端口、资源和迁移状态。直接 HTTPS 8447，3011 回环。未调整 A 采集包。

2026-12-11 当前路线：用户已决定停止在 VPS 编译，后续采用[开发环境预编译、VPS 直接运行](../docs/releases/PREBUILT_PLATFORM_DEPLOYMENT.md)。B 已报告 Debian 12 amd64、1 CPU／954 MiB、运行检查可用 571 MiB；E024 已实现独立资源配置与[安装／配置／启动／状态手册](../docs/releases/VPS_PREBUILT_RUNBOOK.md)，原生容量仍待现场验证。下文 E022 源码路径保留作历史复现，不再作为下一轮 VPS 主流程。

E021 已提供双安装测试包；E022 新增 `source/` 下的 SDK 验证、源码构建和初始化脚本，历史流程见 [VPS 源码初始化手册](../docs/releases/VPS_SOURCE_RUNBOOK.md)，验证状态见 [E022 记录](../docs/acceptance/P0_HYBRID_BUILD_2026-12-11.md)。完整 alpha 及生产配置仍未验收。交付范围以 [alpha 双包定义](../docs/releases/ALPHA_PACKAGE_SCOPE.md)为准：B 平台包与 A 微搭AI采集适配包分开构建、版本化和验收。用户已确认目标为 Debian 12 入门 VPS B；微搭AI运行在 Debian 13 腾讯云轻量主机。完整 v1.0 能力、剩余条件及低配安排见[后续发布范围](../docs/releases/V1_VPS_CAPABILITIES.md)。A 精确资源仍待登记，B 现场规格见上文；当前 Linux 实验不构成最低容量证明。正式部署设计参见[架构草案](../docs/architecture/PHASE1_ARCHITECTURE_DRAFT.md)。

| 服务 | 后续配置目录 | 网络与数据边界 |
| --- | --- | --- |
| workerd | workerd/ | 原生DO/Facets、固定命名空间；私有卷和额外执行隔离 |
| HTTPS入口与监控API | compose/ | 仅入口可公网访问；应用服务不拿宿主Docker socket |
| PostgreSQL／对象适配 | compose/ | 私有网络、专用角色与卷、一致备份；不使用VPS A业务数据库 |
| Prometheus／exporter | prometheus/ | 内网采样、固定查询范围、容量与标签预算 |
| Alertmanager／通知Worker | alertmanager/ | 固定授权路由、独立备用通道、凭据分离 |
| 备份与恢复 | backup/ | 完整DO状态与命名空间、数据库一致快照、对象hash清单 |

P0必须先核实目标OS／架构、workerd版本、持久化语义和沙箱隔离，再生成可执行配置。镜像、域名、凭据与容量不得用虚构值填满模板并误当可部署版本。调试端口及数据库、指标、告警组件不得默认绑定公网。
