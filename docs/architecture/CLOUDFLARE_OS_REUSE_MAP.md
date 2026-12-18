# cloudflare-os 源码复用与差距清单

版本 v0.1；日期 2026-12-07；配套[架构草案](PHASE1_ARCHITECTURE_DRAFT.md)与[开发计划](../plans/PHASE1_DEVELOPMENT_PLAN_DRAFT.md)。

参考根目录：`/Users/macstudio/Documents/MidiMily/cloudflare-os`。核对 HEAD 为 `2b51c1983aec2d6cf31822b8d540130f38c9aaf3`，工作区无未提交修改。下列相对链接指向同级本机参考仓库；行号用于该基线定位，未来升级可能变化。本轮为有针对性的静态阅读，不是全仓逐行安全审计或部署验证。

“保留”表示拟保留实现但仍需回归验证；“扩展”表示保留主体并新增领域能力；“适配”表示保留契约而替换运行依赖；“新增”表示上游没有本项目所需的完整能力；“暂缓”不计入首期已完成能力。

## 1. 源码证据与借鉴动作

| 编号 | 已核对源码与定位 | 已有实现／事实 | 米立AI具体动作与边界 |
| --- | --- | --- | --- |
| S01 | [package.json](../../../cloudflare-os/package.json)、[pnpm-workspace.yaml](../../../cloudflare-os/pnpm-workspace.yaml)、[pnpm-lock.yaml](../../../cloudflare-os/pnpm-lock.yaml)，lock中 `workerd@1.20261123.1` | pnpm monorepo；TS、Vite、Cap'n Web统一catalog；Vite版本有装饰器兼容约束 | 保留构建组织和锁文件；新增包；先复现基线再升级，不能用最新版依赖代替可重复构建 |
| S02 | [README.md](../../../cloudflare-os/README.md)，28、192、196行起 | 本地Wrangler启动不用于生产；独立服务器部署仍为COMING SOON | VPS部署新增工作，不把 `pnpm run-local` 写入生产服务文件 |
| S03 | [backend/cloudflare.config.ts](../../../cloudflare-os/packages/workshop-backend/cloudflare.config.ts) | 云绑定、兼容标记、DO迁移；DO经`ctx.exports`访问 | 保留Workerd语义；新增生产配置生成及KV／R2等适配；生成的wrangler配置不手改 |
| S04 | [overseer.ts](../../../cloudflare-os/packages/workshop-backend/src/overseer.ts)，6091、6206、6476、10001、11205、12926行起 | loader、Gadget/Gatekeeper Facets、`prepareChatBindings`、`executeCodeMode`、Overseer DO | 保留Workspace与Agent执行；增加业务绑定和受限工具注入；不在巨型Overseer内实现采集、告警和通知 |
| S05 | [typed-storage/src/index.ts](../../../cloudflare-os/packages/typed-storage/src/index.ts)，416、769行起；[overseer-storage.ts](../../../cloudflare-os/packages/workshop-backend/src/storage-schema/overseer-storage.ts) | 直接依赖DO同步KV、事务和typed collections | 原内核继续使用；业务关系表新增PostgreSQL；不做“全局换SQLite/PG驱动”的承诺 |
| S06 | [workshop-shared/src/api.ts](../../../cloudflare-os/packages/workshop-shared/src/api.ts)，955、1221行起；[gatekeeper.ts](../../../cloudflare-os/packages/workshop-shared/src/gatekeeper.ts) | AuthenticatedApi、Workspace/Overseer、Gatekeeper公共契约 | 保留RPC类型；新增监控票据获取等最小接口；监控领域契约放新包并运行时校验 |
| S07 | [agent.ts](../../../cloudflare-os/packages/workshop-backend/src/agent.ts)、[ai-models.ts](../../../cloudflare-os/packages/workshop-backend/src/ai-models.ts)、[ai-gateway.ts](../../../cloudflare-os/packages/workshop-backend/src/ai-gateway.ts) | 原Agent loop、模型provider适配、直接API和Gateway相关路径 | 复用，增加证据清单、预算、错误分类；Gateway为可选外部依赖；不另造通用Agent框架 |
| S08 | [auth/config.ts](../../../cloudflare-os/packages/workshop-backend/src/auth/config.ts)，14、32、59行起；[admin-settings.ts](../../../cloudflare-os/packages/workshop-backend/src/admin-settings.ts)，495行起；[admin-audit.ts](../../../cloudflare-os/packages/workshop-backend/src/admin-audit.ts) | 部署认证配置、Admin capability、修改前审计 | 保留管理员与认证边界；新增业务RBAC、监控会话及审计；原Admin不自动拥有未授予的业务内容读取权 |
| S09 | [frontend/package.json](../../../cloudflare-os/packages/workshop-frontend/package.json)、[frontend/AGENTS.md](../../../cloudflare-os/packages/workshop-frontend/AGENTS.md)、[router/src/index.ts](../../../cloudflare-os/packages/router/src/index.ts) | React/Kumo/TanStack Router/Tailwind；`/api`、gatekeeper和版本路由 | 扩展正式前端监控页；保留路由契约、WebSocket和回调；静态资产由VPS入口托管 |
| S10 | [bundled-blueprints/README.md](../../../cloudflare-os/packages/bundled-blueprints/README.md)、[workspace-docs/blueprint.json](../../../cloudflare-os/packages/bundled-blueprints/blueprints/workspace-docs/blueprint.json)、[bundled-blueprints.ts](../../../cloudflare-os/packages/workshop-backend/src/bundled-blueprints.ts)、[blueprint-release.ts](../../../cloudflare-os/packages/workshop-backend/src/blueprint-release.ts) | manifest+files、构建、快照release、KV元数据与R2 packfile | 保留模板版本思路；新增接入评估／复盘模板；规则、资产和事件主数据不交给Gadget存储 |
| S11 | [gatekeeper-kit/README.md](../../../cloudflare-os/packages/gatekeeper-kit/README.md)、[credentials.ts](../../../cloudflare-os/packages/gatekeeper-kit/src/credentials.ts)、[credential-stage.ts](../../../cloudflare-os/packages/gatekeeper-kit/src/credential-stage.ts)、[connect-handshake.ts](../../../cloudflare-os/packages/gatekeeper-kit/src/connect-handshake.ts) | Layer 1独立叶子库；连接nonce、凭据协调、重连暂存；Layer 2仍是提案 | 按需要复用连接和凭据叶子模块；不把未实现的组装层写成现有框架；该包不是Worker |
| S12 | [write-gatekeeper/SKILL.md](../../../cloudflare-os/.agents/skills/write-gatekeeper/SKILL.md)、[observer-ledger.ts](../../../cloudflare-os/packages/workshop-backend/src/observer-ledger.ts)，190、210行起；[subresource-ids.ts](../../../cloudflare-os/packages/gatekeeper-kit/src/subresource-ids.ts) | 新Gatekeeper要求每次读显式报告subresources、逐观察者验证；内核有ObserverLedger | 新Monitoring Gatekeeper按新协议实现；空分页、缓存、历史报告同样授权；接口和资源依赖先评审再实现 |
| S13 | [mcp-shared/src/tools.ts](../../../cloudflare-os/packages/mcp-shared/src/tools.ts)，80行起；[gatekeeper-mcp/README.md](../../../cloudflare-os/packages/gatekeeper-mcp/README.md)，151行起；[portal/README.md](../../../cloudflare-os/packages/gatekeeper-mcp-portal/README.md)，185行起 | `classifyTool`信任readOnlyHint；vetted+非破坏+幂等可autoApprovable；共享访问受账户限制 | 只借鉴目录、范围和认证；生产读取优先原生Gatekeeper；不放开任意MCP或把声明当真实只读权限 |
| S14 | [scheduler/README.md](../../../cloudflare-os/packages/gatekeeper-scheduler/README.md)、[types.d.ts](../../../cloudflare-os/packages/gatekeeper-scheduler/src/types.d.ts)、[schedule-driver.ts](../../../cloudflare-os/packages/gatekeeper-scheduler/src/schedule-driver.ts)、[driver-state.ts](../../../cloudflare-os/packages/gatekeeper-scheduler/src/driver-state.ts) | 最小60秒、注册后启用、跳过错过时点、可能重复、有限重试；driver依赖DO alarm与持久capability | 借鉴runId幂等、重试及生命周期；仅用于可容忍延迟的辅助任务，核心采样和规则交给Prometheus；日报周报暂缓 |
| S15 | [observability/README.md](../../../cloudflare-os/packages/observability/README.md)、[metrics.ts](../../../cloudflare-os/packages/observability/src/metrics.ts)、[logger.ts](../../../cloudflare-os/packages/observability/src/logger.ts) | 平台结构化日志与产品／子服务指标；`METRICS`缺失时不写数据 | 保留日志规范；增加Prometheus健康出口；平台自身遥测与被监控业务指标分开建模 |
| S16 | [Cloudflare/AGENTS.md](../../../cloudflare-os/packages/gatekeeper-cloudflare/AGENTS.md)、[observability-api.ts](../../../cloudflare-os/packages/gatekeeper-cloudflare/src/observability-api.ts)、[observability-parse.ts](../../../cloudflare-os/packages/gatekeeper-cloudflare/src/observability-parse.ts)、[observability-session.ts](../../../cloudflare-os/packages/gatekeeper-cloudflare/src/observability-session.ts)，111行起 | Workers遥测API／解析／Session分层，统一observe与结果范围检查 | 借鉴三层结构与二次过滤；新增Linux/MySQL数据源，不冒充现有Workers连接器已支持VPS |
| S17 | [web-fetch.ts](../../../cloudflare-os/packages/workshop-backend/src/web-fetch.ts)、[fetch-loopback.ts](../../../cloudflare-os/packages/workshop-backend/src/fetch-loopback.ts)、[overseer.ts](../../../cloudflare-os/packages/workshop-backend/src/overseer.ts)，11205行起 | Code Mode bindings、受控网络出口、执行生命周期 | 保留出口控制；新专用内网服务binding；监控Gatekeeper不持有全网络访问权限 |
| S18 | [integration-tests/README.md](../../../cloudflare-os/packages/integration-tests/README.md)、[api-cli/README.md](../../../cloudflare-os/packages/api-cli/README.md)、[backend/AGENTS.md](../../../cloudflare-os/packages/workshop-backend/AGENTS.md)、[LICENSE](../../../cloudflare-os/LICENSE) | 脚本化模型／假服务的测试入口、API CLI、内核变更规范、Apache-2.0许可文本 | 继承测试方法；上游来源、许可和修改清单随fork保留；本轮不导入代码或运行测试 |

## 2. 借鉴的设计思想与必须补足的部分

| 设计思想 | 如何落地 | 需要防止的误用 |
| --- | --- | --- |
| capability而非全局权限 | 业务／环境／资源绑定决定可调用数据范围，逐请求复核 | 给Agent一把全业务数据库密钥再靠提示词限制 |
| Workspace组织协作 | 每业务每环境设默认工作空间，事件分析可建立子会话 | 把工作空间名称或共享链接当业务授权 |
| Code Mode组织工具查询 | 在workerd沙箱组合只读API，返回结构化证据 | 让代码直接SSH生产或调用任意SQL |
| Gatekeeper隔离外部服务 | 认证、范围、读取审计和观察者权限集中落实 | 只复制连接UI而漏掉所有真实读取路径 |
| Blueprint复用可编辑产物 | 接入评估、业务工作空间、复盘模板版本化 | 让模板承担唯一规则引擎或生产部署职责 |
| 事件驱动与幂等 | 稳定runId/eventId、有限重试、已保存状态恢复 | 声称端到端恰好一次、无限重试不设缓存上限 |
| 确定性与智能推理分工 | 独立采样／规则／通知；AI解释冻结证据 | 用一次模型判断决定告警是否发出或是否恢复 |
| 小内核、包边界清晰 | 新监控领域和适配在新包，内核仅身份桥／绑定／入口 | 将所有监控逻辑继续堆入`overseer.ts` |

## 3. 按需求编号的复用／差距映射

以下“新增”不表示忽略上游；表示这项监控领域能力需要在上游通用框架之上建设。所有需求编号均来自需求v0.1。

| 需求 | 处理方式 | 模块与源码依据 | 计划与验收 |
| --- | --- | --- | --- |
| BIZ-01、BIZ-02、BIZ-03 | 新增业务／环境、生命周期、覆盖档案 | monitoring-domain/core；Workspace仅作关联，S04/S06 | P1/P3；AC-01/09 |
| BIZ-04 | 扩展业务隔离与授权汇总 | 权限服务、查询模板、Gatekeeper；S08/S12 | P1/P5；AC-09/13 |
| ADP-01、ADP-02、ADP-03 | 新增适配评估、固定工具包与改动清单 | adapters、adapter-agent、接入模板；S10 | P3；AC-09/10 |
| ADP-04、ADP-05、ADP-06 | 新增验证、版本管理、升级回退、退出 | 安装记录、协议、接入UI；S11部分连接思路 | P3/P6；AC-10/11 |
| MON-01、MON-02 | 新增主动探测、主机／服务指标 | blackbox/node exporter；S16仅作分层参考 | P2/P3；AC-01/02 |
| MON-03 | 新增实例与应用DB访问双证据 | 实例探针和微搭AI独立上报的应用访问摘要 | P3，AC-03 |
| MON-04 | 新增每任务进展、成功、积压及最老等待 | 语义事件和规则，不使用S14替代采集 | P3；AC-04 |
| MON-05、MON-06 | 新增依赖错误分类及业务结果状态机 | 通用模板、微搭AI按标准独立上报的业务结果与资源影响映射 | P3/P5，AC-05 |
| MON-07 | 新增时间、TTL、缺口、历史及状态归约 | evidence、Prometheus、monitoring-domain | P2；AC-01/06 |
| MON-08 | 新增备份与恢复验证独立事实 | backup适配器和人工验证记录 | P3/P6；专项V-08 |
| MON-09 | 扩展平台自身健康，新增监控链路健康 | S15日志；Prometheus平台指标 | P2/P6；AC-06/14 |
| ALT-01、ALT-02 | 新增版本化规则、持续／恢复、关联合并 | Prometheus、Alertmanager、incidents | P2/P4；AC-02/03 |
| ALT-03、ALT-04 | 新增路由升级、维护静默和到期 | 通知配置／Worker／Alertmanager | P4；AC-02/12及V-07 |
| ALT-05 | 新增认领、备注、恢复核验和关闭 | incidents API/UI | P4；AC-08 |
| ALT-06 | 新增Outbox、渠道受理与人工确认分离 | notification-worker，不复用聊天通知充当告警 | P4；AC-12 |
| ALT-07 | 新增独立运行链路 | 与S07 Agent解耦的监控服务 | P2/P4；AC-07 |
| AI-01、AI-02、AI-03 | 扩展原Agent的状态／故障／趋势分析 | S04/S07 + Monitoring Gatekeeper | P5；AC-01/03/05 |
| AI-04、AI-05、AI-06 | 扩展影响、建议、总结及证据归档 | evidence、analysis、S10复盘模板 | P5；AC-05/08 |
| AI-07 | 扩展授权、撤销及分析失败行为 | S08/S12/S17；禁用S13任意MCP | P1/P5；AC-07/13 |
| NFR-01、NFR-05 | 新增进程隔离、队列上限与预算 | 运行资源限制、采集限额、模型配额 | P0/P3/P6；AC-07/10 |
| NFR-02、NFR-03 | 扩展真实数据边界、凭据隔离和脱敏 | S11/S12/S17 + RLS和受限API | P1/P5；AC-13 |
| NFR-04 | 扩展平台审计，新增领域审计与投递记录 | S08/S12/S15 + audit_events | P1/P4/P5；AC-08/12/13 |
| NFR-06 | 适配内核持久化，新增整套恢复与回退流程 | S03/S04/S05/S10；运行时发布清单 | P0/P6；AC-11/14 |
| NFR-07 | 微搭AI独立迭代与双向交接 | 版本化接入标准、回执、隔离和通知路由、升级回退记录 | P6，AC-09 |
| NFR-08 | 新增独立故障域失联检测 | 外部探测 + 主监控链路心跳 | P2/P6；AC-14 |

## 4. 尚未验证的结论

- 未证明基线workerd版本在目标VPS的OS／CPU架构上满足全部Facets、stub持久化和恢复语义。
- 未证明上游所有KV／R2调用均已被最小适配接口覆盖；P0需生成准确调用清单。
- 未验证真实模型、通知渠道、微搭AI线上状态与新增工具资源开销。
- 未审计微搭AI源码；不在本清单中捏造它的文件名、框架版本、任务名称或数据库表结构。
- 未计算源码复用百分比。代码体量比例不能代表新增监控域、部署适配和授权验证的工作量。

## 5. 外部资料的使用范围

外部资料核对日期为2026-12-07；只用来校验组件能力和选型约束，不能替代上述本机基线。当前网页可能随版本变化，实施时需保存固定版本依据。

- [workerd仓库与运行说明](https://github.com/cloudflare/workerd)：独立运行与沙箱隔离条件。
- [workerd配置schema](https://raw.githubusercontent.com/cloudflare/workerd/main/src/workerd/server/workerd.capnp)：loader、本地持久化配置；主分支不等于本机锁定版。
- [Dynamic Workers](https://developers.cloudflare.com/dynamic-workers/)：动态执行、bindings与Facets的功能边界，不证明独立部署兼容性。
- [Prometheus安全模型](https://prometheus.io/docs/operating/security/)与[存储](https://prometheus.io/docs/prometheus/latest/storage/)：网络保护、容量与持久化限制。
- [Alertmanager](https://prometheus.io/docs/alerting/latest/alertmanager/)：通知分组、路由、静默与抑制。
- [PostgreSQL行级安全](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)：应用身份与RLS的纵深边界。
