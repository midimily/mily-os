# Linux 主机采集与安装身份上报

E019 历史切片说明；当前 E020 在相同主机协议上增加[应用采集](APPLICATION_COLLECTION.md)，接收 schema 已升为 v2，旧 profile 不自动迁移。

2026-12-10，E019，目标 `0.1.0-alpha.1` 的开发切片。实际 Linux 主机指标已通过隔离 HTTPS 链路进入独立监控读取；不是 vite-ai.com 的生产数据，也没有完成 A／B 安装发布包。生命周期见 [alpha 启动与回退](ALPHA_LIFECYCLE.md)，结果见[验收记录](../acceptance/P0_HOST_COLLECTION_2026-12-10.md)。

## 已实现的固定范围

| 模块 | 当前行为 | 边界 |
| --- | --- | --- |
| `p0/collector/sample.mjs` | `/proc/stat` 两次采样 CPU 比例；MemAvailable 内存比例；根文件系统容量／inode；`/proc/uptime` 运行秒数 | Linux 限定、每份文本最多 64 KiB；不用 shell；读取失败／无效计数返回 null |
| `queue.mjs`、`client.mjs` | SQLite 持久队列、固定 HTTPS、TLS 验证、5 秒请求超时、确认后删除、退避与暂停 | A 无监听端口、不执行服务端指令、不接受远程配置，不接生产数据库 |
| `receiver.mjs` | 安装 ID／令牌摘要绑定业务和环境；事务落盘再确认；重复幂等、冲突拒绝 | body 不能选择业务；旧样本不覆盖新样本，重复不刷新 TTL |
| `p0/alpha/installation.mjs` | 本地登记／撤销安装，0600 新文件输出随机凭据 | 不提供 HTTP 管理或 Agent 工具；新登记要求停机，撤销可以在线执行 |
| `p0/alpha/server.mjs`、`app.js` | 固定接收与授权主机视图，显示 5 项检查、时间、TTL、来源和接入状态 | 主机健康仅限主机资源；应用、DB、任务未覆盖，不推断整体业务正常 |

## 本地复现和命令

先执行 `pnpm p0:alpha:kernel`、`pnpm p0:alpha:build`。已有内核构建且上游补丁未变时可只重建 alpha。验证入口是 `pnpm p0:alpha --docker` 和 `pnpm p0:alpha --browser`；使用预先授权的独立 Colima profile，不访问生产。全部样本／实例／凭据保存在忽略提交的 `.local/p0/`。

固定 Node 24.19.0 下，产物提供：

```text
node <release>/cli.mjs install-collector <stopped-instance> <installation.json> <new-credential-file>
node <release>/cli.mjs revoke-collector <instance> <installation-id>
node <release>/collector.mjs once <collector-config.json>
node <release>/collector.mjs run <collector-config.json>
```

本地安装定义为 `id`、`businessId`、`environment`、`ttlMs`，业务必须已登记。TTL 可选 1–300 秒，实验使用 180 秒。登记失败不会留下有效但未交付的数据库身份；已有凭据文件从不覆盖。B 只存令牌摘要，A 保管专属令牌文件，不与浏览器 Cookie 通用。

采集配置的固定字段如下；示例仅说明格式，不连接此地址：

```json
{
  "endpoint": "https://monitor.example.invalid:8443/collector/v1/host",
  "credentialFile": "/absolute/private/installation-token.txt",
  "caFile": null,
  "stateDirectory": "/absolute/private/collector-state",
  "intervalMs": 60000
}
```

路径须为真实绝对路径，凭据为普通 0600 文件，状态目录为 0700。`caFile: null` 使用系统信任库，隔离实验可指定自签 CA 文件，不能关闭 TLS 校验。端点只接受 HTTPS 固定路径，无用户信息、查询参数、跳转或附带远程命令。实验尚未提供 Debian 13 安装器和 systemd 单元。

## 上报、持久化和失败行为

`POST /collector/v1/host` 只接受单条 JSON：协议版本 1、随机 stream ID、递增 sequence、采集时间与五项数值。最长 4096 字节，拒绝浏览器 Origin／Cookie、重复 Authorization、压缩或分块体以及未知字段。由安装令牌定位固定业务；每进程每分钟最多 120 个已认证请求、最多 2 个在处理请求，重启清空限流计数。

SQLite `FULL` 同步事务提交后返回相同 stream／sequence 的 `stored` 或 `duplicate`。接收失败不确认；客户端只删除准确匹配的最早队列项。相同序号不同内容返回 409；旧采样时间不变成新鲜样本，未来时钟偏差不被当作正常。缺值、空集、TTL 过期、撤销接入都保持未知。

采集队列最多 128 条，主数据库最多 1 MiB，满队列丢弃最旧条并累积丢弃计数；此上限不包含 SQLite 日志、lease 和运行时总占用。退避 1–60 秒；每周期最多发送 4 条以追赶积压。400／401／403／409 后持久暂停发送，队列保持有界；当前没有凭据轮换／手工解除暂停工具。`once` 输出采集与传输结果，未获确认时保留数据，不把进程正常退出等同于成功上报。状态日志不记录令牌和原始测量值。

B 限制最多 100 个安装、每业务环境一个安装、每安装最多 5000 条记录、主数据库最多 64 MiB。达到容量返回 503，不静默确认；尚无历史清理、7 天保留、安装替换或轮换流程。该 SQLite 接收端是开发原型，生产 PostgreSQL／Prometheus 决策不因本实现而被替代。

实例快照包含接收数据库；同兼容契约的版本切换保留当前接收与撤权数据。E019 profile 与 E018 不同，目前明确拒绝直接升级／回退，未提供数据迁移。候选版本切换测试仍为同源码不同 build ID，不代表跨 schema 降级已验收。

## 已验证与待办

真实 Linux 测试读到的是 VM 可见 `/proc` 和容器根文件系统；不代表宿主 VPS 的全部挂载点、cgroup 限额或真实微搭AI指标。macOS 主动拒绝采集，Chrome 用明确标记的合成协议样本验证视图，不冒充 Linux 采集。TLS 上报、服务停机、真实 SQLite 写失败、丢弃确认后重传、队列重开、撤销停报及业务权限均有测试。

尚缺主服务 systemd／本地 ready、MySQL 实例探针、任务／备份摘要、来源缺口细分诊断、生产历史存储、规则／事件／主备通知／外部失联、A/B 双包安装和资源限额实测。没有连接真实 VPS、发送外部通知或执行生产操作，P0–P6 与 alpha 六项门槛保持未通过。
