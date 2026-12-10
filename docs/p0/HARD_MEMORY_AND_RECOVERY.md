# P0 执行任务硬内存限制与崩溃恢复

2026-12-10，E014。在 E013 的独立进程上加入真实 cgroup v2 内存限制、固定原生启动器、内核独占锁和 SQLite 任务记录。执行服务暂停时内存限制仍生效；服务强停后，重启先终止并清理有记录的遗留任务，不重放代码。[验收记录](../acceptance/P0_HARD_MEMORY_2026-12-10.md)。

## 运行边界

本轮复用 E013 的固定上游 bundle、原始 harness、E007 前端与 E005 fixture，没有修改上游补丁或重新声明上游类型／前端测试已运行。新增代码仍位于 P0 实验目录，两个监控基础包保持纯逻辑。

独立执行服务只接收合成代码，没有业务数据或资源委托。原生启动器只提供固定的 `lease` 和 `job <随机任务ID>` 两种内部模式；没有 shell、调用者路径、二进制选择或业务写工具。Agent 不持有启动器、cgroup、Docker 或监控控制能力。

| 范围 | 内存与进程上限 | CPU |
| --- | --- | --- |
| 专用实验根 cgroup | 2 GiB、禁用 swap、256 进程／线程 | 2 核额度 |
| 工作台／监控／执行管理容器 | 1536 MiB、禁用 swap、128 进程／线程 | 2 核额度，仍受父级限制 |
| 所有执行任务的父组 | 384 MiB、禁用 swap、64 进程／线程，最多 4 个直接子组 | 合计 1 核额度 |
| 单个任务子组 | 192 MiB、禁用 swap、32 进程／线程，OOM 按任务组处理 | 保留进程 CPU 1 秒软限／2 秒硬限 |

仍只允许 2 个并发执行，保留 4 秒执行服务超时和独立 5 秒兜底。`memory.max` 是内核内存限制，不能与 RSS 或“任何时刻绝不超量”混为一谈；内核文档说明某些情况下可短暂越界。限制分层继承，子组不能突破父组预算；`cgroup.kill` 用于终止整个指定任务组。[Linux cgroup v2 官方文档](https://docs.kernel.org/admin-guide/cgroup-v2.html)

RSS 现在仅作诊断采样，无采样时为 null，并保留样本数；内存失败由 `memory.events.local` 的 `oom_kill` 和 `memory.peak` 证明。共享页的计费可能使 cgroup 内存与 RSS 不同，不把两种数字混用。

## 最小委托与启动核对

[实验委托脚本](../../scripts/p0/cgroup-lab.sh)仅在专用 `mily-os-p0` VM 中，以随机名称创建资源树。应用仍为非 root、只读根、无网络、cap-drop ALL、no-new-privileges；没有 Docker socket、普通主机目录或端口发布。相比 E013，增加了一处可写的专用 cgroup 子目录挂载，并使用 host cgroup namespace，以允许任务从应用组迁入同一受限父级下的任务组。PID／文件系统／网络隔离未因此改为 host。

任务组父级的内存、CPU、进程和层级上限由 VM 初始化者持有，应用不能调高。任务迁移只获得专用公共父级 `cgroup.procs` 的权限；不会获得其他实验或宿主业务的资源树。启动器在进入任务组和启动 workerd **之前**，核对 cgroup 文件系统、192 MiB、swap=0、OOM 组及进程上限；配置不符即拒绝。完成／失败后由驱动移除专用委托，清理失败会让验收失败。

[launch.c](../../p0/executor/launch.c)在隔离 Docker 构建阶段编译，最终运行镜像不含编译器；构建记录和原生二进制 SHA-256 留证。Docker `--init` 负责回收执行服务强停后被接管的孤儿进程。

## 任务记录与恢复顺序

1. 原生启动器取得 `flock` 独占锁，并在 exec 到 Node 后继续持有。暂停不会释放锁，强停由内核释放；第二个服务不能并行恢复或执行。
2. [任务记录](../../p0/executor/journal.mjs)先以 SQLite WAL／FULL 同步提交随机 ID 和 running 状态，再建立任务目录、cgroup 和子进程。记录不含代码、提示词、输出或凭据。
3. 执行结束读取内核结果，提交终态，再清理进程、任务组和临时目录，之后才允许成功响应。记录完成失败时不释放输出，服务停止接纳新任务，等待恢复。
4. [恢复器](../../p0/executor/recovery.mjs)在监听前验证整个专用目录与 cgroup 名单。仅对有任务记录、路径合规、文件类型合规的对象操作；未知文件、未知任务组、软链接或不支持的数据库版本均拒绝，不猜测 PID 或删除不明文件。
5. 遗留 running 任务被终止、清理并记录为 `INTERRUPTED`；已完成任务只补清理，不改写成未执行。没有自动重放。重复恢复幂等，最近 32 条终态留存，未完成记录不被裁剪。

这里验证的是同一实验状态目录内的进程崩溃恢复，不包括磁盘损坏、VM 全机故障后的长期恢复或生产服务管理。E013 无任务记录的旧目录无法自动证明归属，仍会拒绝启动；不能直接删除后声称迁移完成。

## 复现与代码

已有 E013 构建时直接运行，无需改上游。首次原生构建会安装编译依赖，仅发生在构建阶段。

```bash
colima start mily-os-p0 --mount none --activate=false --ssh-config=false --template=false
pnpm p0:executor --docker
colima stop mily-os-p0
pnpm check
pnpm upstream:check
pnpm readiness --strict
```

驱动会创建和清理专用 cgroup 委托，需要专用 VM 内的初始化权限。缺少 cgroup v2／所需控制文件、父级预算不匹配或启动核对失败时，不退回 RSS 监测或无上限执行。

主要代码：[执行服务](../../p0/executor/supervisor.mjs)、[cgroup 适配](../../p0/executor/cgroups.mjs)、[固定策略](../../p0/executor/protocol.mjs)、[集成验证](../../p0/executor/runner.mjs)、[恢复边界测试](../../tests/executor-recovery.test.mjs)、[Docker 驱动](../../scripts/p0/lab-runner.mjs)。原始运行资料在 `.local/p0/`，不提交。

P0-04 的执行资源缺口取得本轮证据；受限业务读取、Workspace 范围与撤权委托尚未接通，任务仍为进行中。下一步优先真实只读业务能力的最小委托与跨范围拒绝，再继续生产隔离评审和 P0-08 兼容回退。
