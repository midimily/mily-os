# E020 · 主服务、本地 ready 与关键任务摘要采集验证

日期：2026-12-10（Asia/Hong_Kong），目标 `0.1.0-alpha.1`。最终开发制品 `alpha-dev-1796899900630`，profile `alpha-monitor-application-v1`、接收 schema v2。主机链路保留，新增应用采集→HTTPS 持久确认→业务授权查询→独立页面；没有生产接入或发布安装包。

## 源码与环境

cloudflare-os 基线 `2b51c1983aec2d6cf31822b8d540130f38c9aaf3`，复用 E018 身份内核构建，本轮未改上游补丁或两个纯监控基础包。只读核对 vite-ai-site `c49b48f142ed87bd9321025db259a397c9ac5faa`：网关 ready 为 database=ready，Product 为 business_ready；审批提醒心跳不足以证明任务成功。未改参考仓库、未读生产环境文件／数据库。

Node 24.19.0、workerd 2026-11-23，macOS arm64 与真实 Chrome；专用 Colima Linux VM 4 CPU／8 GiB，Debian 12 用户态容器 2 CPU／2 GiB、非 root、无外部网络、只读根、回环服务。Linux 主机指标真实读取，应用 HTTP 和任务文件为受控来源，业务样本合成。它不等于 Debian 12／13 VPS 宿主安装、amd64 或入门配置验收。

## 检查结果

| 检查 | 结果 | 原始证据 |
| --- | --- | --- |
| Linux 完整集成 | 30/30 | `.local/p0/alpha-run-Dlwva5/driver-result.json` |
| macOS＋Chrome | 36/36，30 服务端＋6 浏览器 | `.local/p0/alpha-run-3YGE4n/driver-result.json` |
| VM 真实 systemd 固定查询 | 2/2；docker.service 运行，不存在单元未知 | `.local/p0/application-systemd-CgfHJE/result.json` |
| `pnpm check` | 132/132，零失败／跳过，类型／文档／包边界通过 | `.local/p0/application-collection-checks-rOtAhh/foundation.log` |
| `pnpm upstream:check` | 固定 SHA、15 文件、干净基线通过 | 同目录 `upstream.log` |
| `pnpm readiness --strict` | 实际退出 2，阶段条件未齐 | 同目录 `readiness.log` |

[机器证据](p0-application-collection-2026-12-10.json)固定制品与源码散列、检查报告、测试名称、截图和局限。实现及配置见[采集说明](../p0/APPLICATION_COLLECTION.md)。

新增 13 项基础边界检查：源地址和 service 参数限定；systemd 解析；未配置服务未知；文件缺失／大小／软链接／字段／任务键；成功零样本、时钟与积压一致性；安装固定计划；心跳不等于成功；旧摘要重读与双 TTL；ready／任务失败分别表达；重复、乱序、存储失败和撤销；持久队列严格确认；旧 v1 接收库拒绝且字节内容不被升级改写。

新增 7 项完整集成：应用空覆盖／权限与运行期配置拒绝；真实固定 HTTP 与文件读取到 HTTPS；live 通过但 ready 失败／任务无成功；不同适配类型、重定向、权限、假 200、超长响应和 2 秒总超时；文件无权限／格式失败／过期；持久提交失败无确认、幂等／范围冲突；身份内核停机仍可上报查询。原生命周期和主机 23 项全部重跑，恢复与回退增加应用数据和撤权校验。

Chrome 新增服务／任务独立视图与读取失败／证据过期清除两项；页面显示 6/7 有效、主服务未知，不用其余六项通过掩盖缺少 systemd 证明。四张最终制品全页截图已逐一目视核对；截图中的主机、ready 和任务样本均是测试 fixture，不能用于线上健康结论。

systemd 检查是在专用 VM 中通过本地 SSH 执行完全相同的固定 show 参数，并用采集器解析函数处理真实输出。没有在 VM 内安装 Node 采集守护服务，没有停、重启、创建或启用任何单元；容器不挂载宿主 systemd／Docker 控制 socket，容器中的系统服务未知不是跳过用例。

## 局限和后续

B 计划限制一个安装的单服务／适配类型／任务，当前不能在线改计划。A 只读摘要文件，不进入业务数据库。**微搭AI生产者还没有这个摘要输出，本轮交付读取器和明确契约，尚未验证真实关键任务最后成功／积压。** 实际单元／端口／版本、来源语义与权限需联合核对。

E020 receiver v2／新 profile 拒绝 E019 实例直接启动或切换，迁移工具未交付；兼容回退仍仅为同源码不同候选标识。没有扩大旧版本、低配、24 小时或生产恢复的通过范围。生产存储／保留／轮换、规则／事件／通知／失联、Debian 安装双包仍未完成。

首轮代码已通过 30／36 项，随后源码复核发现 Product 和网关 ready 值不同，增加显式 profile 与跨类型拒绝，再用上述最终制品完整重跑。无失败跳过或占位测试。P0 八项保持进行中，P1–P6 十四项未开始，14 AC＋8 V 和 alpha 六项门槛均未通过。

最终原始运行日志保存在忽略提交的 `.local/`；容器已删除，专用容器清单和本机 alpha 临时进程清单为空。专用 VM 于 18:55:34（Asia/Hong_Kong）停止。没有生产或外部通知操作。
