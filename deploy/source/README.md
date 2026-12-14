# VPS 源码部署工具

面向 Debian 12 amd64 的本机操作者工具，不接入 Agent／HTTP。

按 [初始化手册](../../docs/releases/VPS_SOURCE_RUNBOOK.md) 的顺序执行，不直接拼接网络下载脚本到 shell。当前 GitHub 附件尚未发布，可先使用 SDK 和源码的签名离线归档。已有 954 MiB 现场的内存重试单独按[受限构建说明](../../docs/releases/VPS_MEMORY_RETRY.md)执行；本轮为本机交付的实验诊断包，使用签名清单核对，尚未形成原生运行放行。

| 文件 | 用途 |
| --- | --- |
| `preflight.sh` | 只读核对 OS、架构、系统工具及 build 阶段资源；不把预检当 runtime 准入或容量证明 |
| `retry-memory-build.sh` | 已有 E022 现场的人工恢复与受限构建；交付同名副本须先验签再执行，保留独立备份与诊断，不安装／启动；参见[内存重试说明](../../docs/releases/VPS_MEMORY_RETRY.md)，本机交付并按签名清单核对 |
| `checkout.sh` | 发布后从固定仓库获取 ref，并固定到实际提交 SHA |
| `sdk.py prepare / verify` | 用宿主 OpenSSL 先验签，校验摘要、清单、解包路径；支持本地归档或固定 GitHub Release |
| `build.sh` | 用 SDK 的固定工具链检查并构建当前应用源码，不下载上游源码 |
| `seal.mjs` | 部署身份使用本机私钥签名候选；不持有发行私钥 |
| `initialize.sh` | 交互设置账号、初始化 TLS／业务范围、生成 systemd 单元；不自动安装系统单元 |
| `sdk.mjs` | SDK 与源码匹配、依赖准备和兼容合同计算的共享实现 |

安装、诊断、备份、恢复、兼容切换、回退和停用复用 `deploy/test-kit/`。运行工具只控制自身实例，不提供任意 shell、SQL 或服务管理接口。

当前工作区的 `resources.json` 使用 format 2：build 至少需要宿主总内存 900 MiB、MemAvailable 512 MiB、cgroup 有限上限 512 MiB／剩余估计 320 MiB；runtime（安装、初始化、启动）分别为 900、768、768／512 MiB。生成的平台单元 MemoryMax=768M；受限构建 scope 为 512M、MemorySwapMax=0。所有阶段 `capacityValidated:false`，本机 QEMU 结果不等于原生 VPS 最低容量。

用户构建后现场为总内存 954 MiB、runtime 检查可用 571 MiB，准入已拒绝，尚差 197 MiB，构建成功后不能直接执行 initialize 或启动服务。swap 不计入物理内存，不自动停止现有业务。资源策略 hash 纳入候选兼容合同，本轮按新前缀安装，不支持与旧策略包跨版本原地切换／回退。

本轮交付定位为 `experimental-build-diagnostics-only`。本机 QEMU 下当前源码 512 MiB 完整构建两次 SIGSEGV／139、OOM=0；同源 2 GiB 重复通过基础 172/172、混合源码流程 7/7、平台安装套件 20/20，exit=0、OOMKilled=false。其实际候选独立通过 768 MiB 安装 2/2、初始化 3/3、运行 4/4；首次 2 GiB esbuild SIGSEGV 仍保留。分阶段结果不合并成低配完整流程通过，也不放行原生 954 MiB 宿主；详细峰值和局限见[重试说明](../../docs/releases/VPS_MEMORY_RETRY.md)。

最新现场：用户已回传原生受限构建成功（峰值约 350.6 MiB、三个退出码为 0、OOM 计数未增加），见[原生记录](../../docs/acceptance/P0_NATIVE_VPS_BUILD_2026-12-11.md)。上文 512 MiB 段错误为本机 QEMU 历史。成功候选保留；运行准入已拒绝（571 < 768 MiB），先处理物理资源条件，再复检，不重新执行恢复工具。
