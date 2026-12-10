# P0 独立 Code Mode 执行服务

2026-12-10，E013。新增 Linux 私有执行服务，每次 Code Mode 调用启动一个独立 workerd 进程。CPU、超时、内存监测或取消只终止当前任务；工作台和独立监控继续响应。[验收记录](../acceptance/P0_PROCESS_EXECUTOR_2026-12-10.md)记录真实结果，P0-04 仍为进行中。

后续 E014 已加入[硬内存限制与崩溃恢复](HARD_MEMORY_AND_RECOVERY.md)。本页保留 E013 的阶段记录；当前同一 `p0:executor` 命令执行 E014 的 37 项验证，部署边界也以 E014 为准。

## 代码与上游衔接

在 E012 固定只读补丁之上，追加[执行服务补丁](../../p0/upstream-executor/process-executor.patch)及[内核桥接](../../p0/upstream-executor/isolated-code.ts)。真实 SDK、Agent 调度和聊天记录继续由上游处理，`executeCodeMode` 改为调用固定私有服务绑定。服务缺失或失效时明确报错，不在工作台进程内回退执行。

构建时从固定上游 `overseer.ts` 提取原始 `CODE_MODE_HARNESS` 字符串，保存 SHA-256；子进程中的 WorkerLoader 仍执行这段 harness。新的 tail 接收器沿用上游对 `verify` 与 `run` 的区分，只有执行 trace 用于结果回传。前端复用 E007，参考仓库只读，独立 clone 保留历史与许可。

| 文件 | 职责 |
| --- | --- |
| [supervisor.mjs](../../p0/executor/supervisor.mjs) | Linux 私有 HTTP 服务、鉴权、并发控制、进程生命周期和资源监测 |
| [protocol.mjs](../../p0/executor/protocol.mjs) | 固定限额、输入白名单、有界流和 RSS 解析 |
| [worker.js](../../p0/executor/worker.js) | 可信子进程入口、动态 WorkerLoader 和 trace 结果收集 |
| [runner.mjs](../../p0/executor/runner.mjs) | 真实 Agent 集成、失控任务与恢复验证 |
| [协议测试](../../tests/executor-protocol.test.mjs) | 客户端不能扩大能力／限额、UTF-8 大小、缺失内存读数和分块上限 |

没有向 Agent 增加 shell、发布、重启或写业务数据的工具。宿主进程仅由可信执行服务以固定 argv 启动，不使用 shell，不接受调用者指定二进制、路径、资源上限或环境变量。两个监控基础包保持纯逻辑。

## 固定协议与能力边界

- 私有 `POST /execute` 只接受 `{code: string}`，内核从服务端绑定注入随机密钥；`GET /status` 同样鉴权，只供本地运维／验证查看有界状态。没有公开浏览器代理或 Agent 管理工具。
- 最多 2 个执行任务、4 个正在处理的执行请求，超过上限返回 429；任务不进入无界队列。代码最多 64 KiB、返回输出 16 KiB、子进程响应 24 KiB、标准输出／错误流累计 64 KiB。
- 子进程接收固定、最小环境，不继承父进程凭据。代码通过私有 HTTP 请求传递，不放入 argv、环境变量、日志或文件；临时目录仅保存固定配置及一次性子进程密钥，完成即删除。
- 动态 Worker 的 `env` 为空，无 self、restore forger、宿主文件系统或网络能力；可信引导 Worker 的 LOADER、harness、密钥不传给动态代码。Linux 整体实验仍在无网络容器内。
- 只有完全成功且未超限的结果可以返回成功；语法／执行错误、CPU／内存／超时／取消、服务不可用和输出超量均保留为工具错误。服务状态只存最近 32 条原因、时长和 RSS，不保存提示词、代码、结果或凭据。

业务权限尚未接入：本服务只计算合成输入，不接受业务 ID 或资源绑定。E011 的 Workspace 范围、撤权版本和审计委托仍需另外实现，不能因服务私有或工具只读就视为业务授权。

## 资源与生命周期

| 约束 | 实现及当前保证 |
| --- | --- |
| CPU | 每任务 Linux `prlimit`：1 秒软限、2 秒硬限；实测死循环收到 SIGXCPU。计量包含该 workerd 的启动和所有线程，不能宣称恢复了 50ms isolate 限额 |
| 运行时长 | 执行服务约 4 秒后终止；另有独立 GNU timeout 5 秒兜底。`--foreground` 只杀任务子进程，允许 timeout 回收，避免同时杀父子造成僵尸 |
| 内存 | 每 20ms 读取 Linux `/proc` RSS，超过 192 MiB 后杀任务；读数缺失／非法不能记成健康零。**这是监测后终止，存在超量窗口，不是每任务内核硬内存上限** |
| 取消 | 真实 `stopAgent` 中止内核请求，服务观察连接关闭后终止对应子进程；其他任务与工作台保留 |
| 结束与清理 | 正常、失败和取消均回收子进程并删除任务目录；不允许后台执行跨任务存活。服务启动发现旧任务目录会拒绝启动，未自动采用或删除不明任务 |

最终实验中内存采样峰值约 196 MiB，超过 192 MiB 约 4 MiB。突发分配可能在下一采样前更高，执行服务暂停时也无法采样。整个实验容器的 2 GiB 上限不是单任务内存保证；在接入业务前仍需受控的每任务 cgroup／容器硬上限和总资源预算。服务崩溃后的目录恢复、生产服务管理与长期运维也未完成。

## 复现

先准备 E005 fixture、E007 前端及固定依赖，见[原 Code Mode 入口](CODE_MODE.md)。本轮没有引入新下载依赖，现有 Debian 镜像已提供 timeout／prlimit。

```bash
pnpm p0:executor:build
colima start mily-os-p0 --mount none --activate=false --ssh-config=false --template=false
pnpm p0:executor --docker
colima stop mily-os-p0
pnpm check
pnpm upstream:check
pnpm readiness --strict
```

执行服务只支持 Linux；`p0:executor --local` 明确拒绝。构建、运行指针为 `.local/p0/executor-build.json` 和 `.local/p0/executor.json`，原始日志不提交。E012 `p0:codemode` 仍作为历史回归入口，不能把它的整工作台强停兜底与新执行服务混为同一能力。

29 项 Linux 检查包括已有 19 项身份／只读／假模型／重启场景，以及 10 项私有协议、CPU、RSS、超时恢复、输出上限、并发取消、真实 stopAgent、服务暂停兜底、服务停机恢复和无残留进程检查。没有真实云模型、生产业务、通知或监控样本。
