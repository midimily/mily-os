# P0 只读 Code Mode 与本地假模型

2026-12-10，E012。真实上游 SDK、Agent 工具调度、WorkerLoader、执行结果回传与聊天持久化已接通；模型 HTTP／SSE 由本地脚本服务响应。只处理合成输入，没有业务数据能力委托。P0-04／07 继续 `in_progress`，详见[验收记录](../acceptance/P0_CODE_MODE_2026-12-10.md)。

后续 E013 已将执行移至[独立进程服务](PROCESS_EXECUTOR.md)，其资源与生命周期证据单独记录；下文保留 E012 的同进程实验结果。

## 复用与改动

固定上游 `2b51c1983aec2d6cf31822b8d540130f38c9aaf3`。在独立 clone 上依次应用 E005／E006／E007 补丁与[只读补丁](../../p0/upstream-codemode/readonly-code-mode.patch)，保留历史和许可；参考仓库只读。没有创建上游同名空包，两个监控基础包不依赖模型或运行时。

| 上游模块 | 本轮处理 |
| --- | --- |
| `workshop-backend/src/agent.ts` | 保留真实模型适配与调用循环；最终工具声明和实际 dispatch table 仅保留 `executeCode`，直接伪造写工具调用也被拒绝；固定实验提示词不宣称业务权限 |
| `workshop-backend/src/overseer.ts` 的 `executeCodeMode` | 保留真实 WorkerLoader、harness、tail、执行记录；动态 Worker 的 `env` 为空、`globalOutbound` 为 null，不传父聊天回调和持久 stub forger |
| 上游 `integration-tests/src/mock-model.ts` 的协议思路 | 本地测试服务按真实提供方协议返回脚本化 SSE；正常执行、503 重试和悬挂请求都经过 SDK；未定义的模型请求返回失败 |
| 上游真实 User／Workspace RPC | 配置合成模型、创建聊天、等待／取消执行、读历史、重启恢复；模型没有获得这些父对象能力 |

本轮是单独的实验构建，未替换 E007 监控浏览器构建。所谓只读是动态代码不具备业务／外部写能力；内核仍持久化聊天和执行记录。整个 Workshop 的直接 RPC、聊天数据范围、Gadget 和导出权限没有因此完成改造。

## 能力与网络边界

执行函数收到空 `env` 和 undefined `self`。不传 `RestoreForger`，移除 `allow_irrevocable_stub_storage`，保留上游 `disallow_importable_env`。实测 `import { env } from 'cloudflare:workers'` 仍能导入空对象，不能描述为禁止 import；导入对象不包含父级 LOADER 等能力。`ctx.restore` 探测被拒绝，跨执行的全局变量不会保留。

Workshop 的默认出口只连本进程的 `scripted-model` 服务。它仅接受固定合成账号的模型 POST 路径，不转发任何请求；其自身和存储服务没有网络出口。动态 Worker 无出口，回环、元数据、公网及模型路径的直接 fetch 全部失败。模型计划和结果查看使用另一个仅回环的测试控制入口，不向动态 Worker 绑定。原始提示词和凭据不写入模型报告，报告只保存工具名及合成工具结果。

脚本模型只是确定性测试协议，不是可上线模型代理。SDK 内的提供方名称和 URL 不代表访问了真实 Cloudflare 服务；整个 Linux 验证容器采用 `--network none`。未使用真实模型凭据，也不把假模型输出当作监控健康证据。

## 资源限制的实测缺口

动态 Worker 配置请求 `cpuMs: 50`、`subRequests: 0`。两环境死循环均未被该 CPU 配置终止；测试控制进程约 3 秒后 SIGKILL 整个实验 workerd，并验证独立监控查询仍成功。`resourceLimit.nativeCpuRefusal` 因此为 false，`processWatchdog` 为 true。20 项测试中的最后一项验证的是这个明确的兜底行为，**不是 CPU 限制验收通过**。

本轮没有验证单 isolate 内存限制。容器的 2 CPU／2 GiB 上限也不能替代它。上游同进程超时不能可靠中断同步死循环，因此在加入业务数据能力前，下一步须落实独立执行进程／容器与外部超时、内存约束，或验证实际支持这些限制的执行宿主；要实测失控任务结束且工作台其他请求可用。本轮进程兜底只存在于验证器，尚非产品执行服务。

## 复现

先按[注册分享关闭](CLOSED_ACCESS.md)和[工作台退出](SERVER_LOGOUT.md)准备固定依赖、E005 fixture 与 E007 前端资源，再运行：

```bash
pnpm p0:codemode:build
pnpm p0:codemode --local
colima start mily-os-p0 --mount none --activate=false --ssh-config=false --template=false
pnpm p0:codemode --docker
colima stop mily-os-p0
```

构建执行 Blueprint／浏览器运行时生成、上游 TypeScript 7 检查及 Wrangler dry-run bundle，不发布。前端直接复用 E007，未重复声明其 43 项测试在本轮运行。每次验证准备独立目录，先运行已有 10 项关闭注册分享／身份／恢复检查，再运行 10 项 Code Mode 场景。

主要代码：[模型服务](../../p0/codemode/fake-model.js)、[真实集成验证器](../../p0/codemode/runner.mjs)、[构建器](../../scripts/p0/revocation-build.mjs)、[运行入口](../../scripts/p0/access.mjs)。指针为 `.local/p0/codemode-build.json` 和 `.local/p0/codemode.json`，后者指向最近一次运行；原始日志、数据库和 fixture 不提交。

## 后续

先解决资源隔离缺口，再将 E011 的固定业务／环境绑定转化为服务端受限委托，逐次检查身份、撤权版本与审计；不直接将已有账号的全部绑定交给模型。还需完善无云功能裁剪与失败 UI、真实模型的单独授权验证、正式入口和 P0-08 版本回退。P0 仍未退出，P1–P6 及正式 AC／V 不变。
