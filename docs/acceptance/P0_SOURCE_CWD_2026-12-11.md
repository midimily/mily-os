# E022 修订 · VPS 源码构建 cwd 故障

日期：2026-12-11（Asia/Hong_Kong）。SDK 保持 `e022-sdk-1`，候选版本仍为 `0.1.0-alpha.1-test.e022`。本轮只修正构建入口，不修改应用运行代码、存储合同或上游内核；正式阶段及完整 alpha 不升级。

## 现场现象与原因边界

用户提供的 VPS 日志显示根基础检查通过，打印 app 目录与 buildId 后，末尾打包 collector-config 时出现 `spawn .../builder/esbuild/bin/esbuild EACCES`。初始命令使用 sudo 切换账号但没有切换 cwd。

代码中前面的根检查和 alpha 子构建均使用源码 cwd，末尾 esbuild API 在导入时捕获调用 cwd，再以该目录 spawn 二进制。从 `/root` 等构建用户不能进入的目录调用时，子进程 chdir 失败也报告 EACCES。因此二进制可执行与该错误并不矛盾。用户实际 pwd／权限／挂载尚未取得，不能将所有 EACCES 都归因为 cwd。

修复：build-platform.mjs 先解析输入为绝对路径，再 `process.chdir(root)`，在导入 esbuild 之前固定工作目录。手册增加显式 cd、esbuild 版本检查及保留失败目录的恢复流程；不改 SDK 权限，不开放管理员目录，不以 root 编译，不修改 SOURCE.json 绕过来源检查。

## 实测结果

在专用 arm64 Colima VM 中运行 Debian 12 amd64 QEMU，容器非 root、断网、只读根文件系统、无 capabilities、no-new-privileges、2 CPU／2 GiB／256 PID。测试用户先进入自己拥有的目录，再撤掉 search 权限并 exec，构造与 sudo 继承不可进入 cwd 对应的行为。

| 检查 | 结果 |
| --- | --- |
| 同一 SDK 的 esbuild --version | 实际输出 0.28.2 |
| 在不可进入的 cwd 导入并执行真实 SDK esbuild | 复现与用户相同的 spawn EACCES |
| 仅改变 cwd，使用同一 SDK 内容和权限 | 构建恢复成功 |
| 修复后从不可进入的继承 cwd 调用 build.sh | 完整根检查、app 构建、collector-config 打包、候选清单均完成 |
| 专项结果 | 3/3，exit 0，OOMKilled=false |
| 本机 pnpm check | 142/142；失败／跳过 0 |
| pnpm upstream:check | 固定 SHA、15 文件、参考仓库干净状态通过 |
| pnpm readiness --strict | 实际返回 2，P0 未退出 |

专项生成候选 `e022-e354964aee72ae59f439e79a`；源码构建部分约 124 秒，只代表该模拟环境。测试驱动为 `scripts/release/source/check-cwd.mjs`，依赖上一轮固定测试镜像和原 SDK；不冒充空白 CI 验证。实际文件摘要、环境和日志摘要见 [机器证据](p0-source-cwd-2026-12-11.json)。

## 交付和恢复

修订源码与手册单独交付到 `artifacts/e022-cwd-fix/`，包含签名源码、公钥和 SHA256SUMS；继续使用原 SDK，首批交付目录保持不变。

已有 VPS 不必重新下载 SDK 或修改源码：按 [初始化手册第 4.1 节](../releases/VPS_SOURCE_RUNBOOK.md) 验证原源码归档，保留失败目录，恢复干净源码，显式 cd 后构建；成功输出 candidate／releaseId／signed:false 后再执行安装步骤。

容器／卷已清理，专用 VM 已停止。原完整 20 项安装回归本轮未重跑；用户真实 VPS 重试结果、systemd 自启、低配长期和完整 alpha 仍未验收。
