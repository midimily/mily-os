# VPS 部署边界与 alpha 双包准备

当前没有可启动的生产配置，也没有两个 alpha 安装包。交付范围以 [alpha 双包定义](../docs/releases/ALPHA_PACKAGE_SCOPE.md)为准：B 平台包与 A 微搭AI采集适配包分开构建、版本化和验收。用户已确认目标为 Debian 12 入门 VPS B；微搭AI运行在 Debian 13 腾讯云轻量主机。完整 v1.0 能力、剩余条件及低配安排见[后续发布范围](../docs/releases/V1_VPS_CAPABILITIES.md)。精确规格尚未确定，当前 Linux 实验不构成最低容量证明。正式部署设计参见[架构草案](../docs/architecture/PHASE1_ARCHITECTURE_DRAFT.md)。

| 服务 | 后续配置目录 | 网络与数据边界 |
| --- | --- | --- |
| workerd | workerd/ | 原生DO/Facets、固定命名空间；私有卷和额外执行隔离 |
| HTTPS入口与监控API | compose/ | 仅入口可公网访问；应用服务不拿宿主Docker socket |
| PostgreSQL／对象适配 | compose/ | 私有网络、专用角色与卷、一致备份；不使用VPS A业务数据库 |
| Prometheus／exporter | prometheus/ | 内网采样、固定查询范围、容量与标签预算 |
| Alertmanager／通知Worker | alertmanager/ | 固定授权路由、独立备用通道、凭据分离 |
| 备份与恢复 | backup/ | 完整DO状态与命名空间、数据库一致快照、对象hash清单 |

P0必须先核实目标OS／架构、workerd版本、持久化语义和沙箱隔离，再生成可执行配置。镜像、域名、凭据与容量不得用虚构值填满模板并误当可部署版本。调试端口及数据库、指标、告警组件不得默认绑定公网。
