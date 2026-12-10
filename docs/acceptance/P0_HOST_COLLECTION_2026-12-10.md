# E019 · Linux 主机真实采集与 HTTPS 上报验证

日期：2026-12-10（Asia/Hong_Kong）。目标 `0.1.0-alpha.1`，实际开发制品 `alpha-dev-1796899029054`，profile `alpha-monitor-host-v1`。完成主机采集到持久接收、范围查询和主机视图的开发闭环；不是 vite-ai.com 生产接入或双包发布。

## 版本与环境

复用 E018 构建的固定 cloudflare-os 身份入口，SHA `2b51c1983aec2d6cf31822b8d540130f38c9aaf3`。本轮重建 alpha 的 24 文件制品；Node 24.19.0、workerd 2026-11-23。Linux arm64、Debian 12 容器用户态、Colima VM 4 CPU／8 GiB，容器 2 CPU／2 GiB、非 root、只读根、无外部网络、仅内部回环 HTTPS；macOS arm64 使用真实 Chrome。

Linux 实际读取 VM 可见的 `/proc/stat`、`/proc/meminfo`、`/proc/uptime` 和容器根文件系统 `statfs`，5 项有效指标成功经 TLS 上报、落盘、确认和授权查询。它不是 Debian VPS 宿主全盘监控，也不是 A 的生产数据。macOS 明确拒绝 Linux 采集，随后使用合成 HTTPS 协议样本验证页面，报告分别记录 `realCollection`。

## 实测结果

| 检查 | 结果 | 本地原始证据 |
| --- | --- | --- |
| Linux 最终制品 | 23/23 | `.local/p0/alpha-run-5BmkV1/driver-result.json` |
| macOS＋真实 Chrome 最终制品 | 27/27，23 服务端＋4 浏览器 | `.local/p0/alpha-run-SurSev/driver-result.json` |
| `pnpm check` | 119/119，零失败／跳过，类型／文档／包边界通过 | `.local/p0/host-collection-checks-GPwImB/foundation.log` |
| `pnpm upstream:check` | 固定 SHA／15 文件／干净基线通过 | 同目录 `upstream.log` |
| `pnpm readiness --strict` | 实际退出码 2，正式条件未齐 | 同目录 `readiness.log` |

[机器证据](p0-host-collection-2026-12-10.json)记录同一制品／当前源码散列、原始报告散列、环境、各测试结果和限制；不包含凭据或原始业务数据。[实现说明](../p0/HOST_COLLECTION.md)列出协议、资源上限、命令和待办。

新增 8 项基础测试覆盖解析失败不变零、安装业务范围、重复／乱序不续期、缺值／时钟偏差未知、真实 SQLite 写失败、凭据输出失败回滚、队列重开与严格确认、有界丢弃及撤销暂停。生命周期 8 项边界测试继续运行。

集成新增 7 项：零样本及跨范围拒绝、非浏览器安装认证／重复鉴权头／body 限制、真实 Linux 采集或 macOS 拒绝、主动丢弃确认后队列重开重复上报、SQLite 触发器模拟提交失败无确认、身份进程暂停仍可收读、在线撤销后拒绝上报／客户端暂停／主机未知。原 16 项生命周期检查全部重跑，重启与快照恢复增加接收数据检查，回退后主机读取继续拒绝已撤销的业务授权。

真实 Chrome 在 E018 的登录、过期与迟到响应、workerd 停机读取之外，增加主机视图／5 项覆盖／接入状态／业务健康不混算检查。三张全页截图已逐一目视核对，作为本地证据，不嵌入仓库凭据；主机截图仅代表合成协议展示。

## 结论和未验收范围

只确认开发切片通过。profile／storageContract 不同就拒绝，E018→E019 没有自动迁移；兼容候选仅是同源码不同 build ID。未测旧发布代码降级、24 小时断网、入门规格、实际 Debian 13、amd64、systemd 自启、签名分发、服务／数据库／任务语义、生产 PostgreSQL／Prometheus、事件、通知和外部失联。

当前队列 128 条／主库 1 MiB，接收端每安装 5000 条／主库 64 MiB；尚无清理和凭据轮换，不宣称已满足发布资源／保留承诺。早期同轮制品也跑通 23／27 项，之后补空 uptime 解析与重复鉴权头拒绝，再重建上述最终制品完整重跑。无跳过或占位成功。

P0 八项仍进行中，P1–P6 十四项未开始；14 AC＋8 V 未运行，alpha 六项发布门槛未通过。下一步是主服务／ready／任务摘要的固定适配与生产存储、安装管理；两个可安装发布包仍未生成。

本轮容器已移除，专用容器清单为空，本机 alpha 服务进程已退出；专用 Colima VM 已停止。没有操作其他容器或生产系统。
