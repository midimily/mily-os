# E021 安装测试包构建说明

当前 B 的主线为 [E025 预编译升级包](../releases/VPS_E025_RUNBOOK.md)。按[Mac 开发自测与双 VPS 分工](../progress/MAC_VPS_WORKFLOW.md)执行，目标 VPS 不构建源码。下文保留 E024 基线及历史包构建流程。

开发者先运行 `pnpm check`，在非 root Debian 12 amd64 开发环境用 SDK Node 24 执行 `scripts/release/prebuilt/build.mjs prepare SDK SDK_PUBLIC_KEY NEW_CANDIDATE`；此步从签名 SDK 和当前应用源码组装，不需 upstream checkout／node_modules／dist。将候选带回签名机，运行 `pnpm release:prebuilt seal CANDIDATE PRIVATE_KEY NEW_DELIVERY`。签名器再次核对 SDK、应用／工具／手册来源，来源变化后须重新 prepare；私钥不进入容器或 VPS。`pnpm release:prebuilt:check SIGNED_PACKAGE PUBLIC_KEY` 在专用 Colima 验证实际 512M／Swap512M／CPU100% 控制，测试 VM 须有至少 256 MiB 空闲 Swap。现场操作见[E024 手册](../releases/VPS_PREBUILT_RUNBOOK.md)，以下保留 E021 复现。

E024 当时优先交付到 VPS 原生实测，不等待完整 QEMU 应用测试；上述可选集成入口尚未在放宽配置上运行，不能算作已通过证据。`refresh` 可以在严格核对旧包签名、SDK 与应用源码未变后复用已编译应用，随后重新 seal。

当前 E024 测试环境的控制器运行于应用 cgroup 外；应用仍为 Debian 12 amd64／QEMU。因 QEMU 的来宾 PR_SET/GET_THP_DISABLE 返回 EINVAL，驱动只读挂载专用 VM 的原生 Python 3.12 与所需库，在应用 cgroup 内以非 root 身份执行已验签 vps.py 中的同一固定内存策略，然后 exec 原 amd64 应用；所有服务后代都核对 THP_enabled=0。挂载仅用于测试，不进入交付包。此组合证据不能替代 Debian 12 原生 Python、VPS systemd 全流程或长期容量验收；目标 VPS 始终按手册使用自己的原生 Python。

交付目标是 `0.1.0-alpha.1-test.e021`，属于完整 alpha 之前的受控安装验证。现场流程见 [VPS 操作手册](../releases/VPS_TEST_RUNBOOK.md)。它不把原 P0–P6／AC／V 或 alpha 六项门槛自动标为通过。

2026-12-11 新增 E022 [SDK＋VPS 源码构建与初始化](../releases/VPS_SOURCE_RUNBOOK.md)，结果见 [E022 验收](../acceptance/P0_HYBRID_BUILD_2026-12-11.md)。下列命令继续用于已有开发输入的 E021 复现；E022 平台单包走新入口，A 采集包沿用 E021。实施前分析保留在 [源码部署评估](../releases/PLATFORM_SOURCE_DEPLOYMENT_ASSESSMENT.md)。

## 来源与复现

沿用 E020 `alpha-monitor-application-v1` profile，E021 修正正常停止退出码后重建 alpha 制品；构建前逐项核对 48 个源码 hash、补丁 hash 与制品内容。cloudflare-os 固定基线 `2b51c1983aec2d6cf31822b8d540130f38c9aaf3`，参考仓库只读。E021 安装包构建时源码尚未提交，provenance 中 revision 为 null，以文件 hash 标识当时的源码；后续 Git 归档不回填或改写历史制品元数据。

```bash
# 网络读取仅用于准备构建输入，目标 VPS 安装不联网下载运行依赖。
python3 scripts/release/fetch-runtimes.py
pnpm release:test:build
# 专用 Colima VM 已启动后，为可删除的测试镜像准备固定基础镜像与 OpenSSL：
python3 scripts/release/fetch-test-images.py
python3 scripts/release/fetch-test-openssl.py
# 将两个已校验 Docker save 归档导入专用 VM，再执行：
pnpm release:test:check
pnpm check
pnpm upstream:check
pnpm readiness --strict
```

`config/test-kit-runtimes.json` 固定 npm tarball URL／SHA512、workerd tag 许可证 URL／SHA256。构建重新解包已校验 tarball，核对包名／版本和 ELF x64 头。Debian 测试镜像由固定 amd64 manifest digest、压缩层与 diff_id 校验；OpenSSL 测试依赖按 Debian 官方 Packages 索引 hash 核对，实际选中版本写入本地 source.json，它们不是交付包中的运行时。

默认私钥位置 `.local/release-signing/test-ed25519-private.pem`，权限 0600；首次生成后复用。只交付公钥与指纹。内部清单覆盖每个文件，拒绝额外文件、软链接与路径穿越；归档固定 uid/gid、空用户标识、零时间戳，并去除宿主扩展属性；外层归档另签名，必须先验证外层再执行包内脚本。签名描述开发测试来源，不代表正式发布审批。

B 保留完整 24 文件 alpha 制品及 release.json，附 Node、workerd、安装管理工具。A 仅附 collector 应用与 Node，不附 workerd 执行文件或工作台。两包 run／once 校验完成后使用固定 Node 的 execve 替换管理进程，减少常驻内存；B 的 alpha CLI 本身继续承担真实监督职责。应用依赖通过既有构建工具打包，VPS 无需 npm/pnpm。许可证与构建依赖清单为保守的上游构建集合，明确不是完成审计的 runtime SBOM；正式分发审计仍待补齐。

## 工具边界

`milyctl` 为本机操作者工具，不是 HTTP／Agent 工具。它不能执行任意 shell、SQL、服务控制或消息发送。安装和所有操作要求独立非 root 私有目录；systemd 单元仅写到指定新文件，由操作者核对后安装。凭据仅写入新私有文件，管理输出不回显令牌或密码。

平台 current.json 为实际版本指针；采集端 active.json 为版本指针。兼容切换核对角色、架构、运行时、schema，先停机备份再切换。回退保留当前状态，恢复只允许新前缀。初始版本承担固定管理引导，当前不支持跨运行时升级及删除初始版本。

测试使用无网络、非 root、只读根文件系统、无 capabilities 和新命名卷。平台在 Debian 12 用户空间真实运行 x64 workerd、内部登录及 HTTPS；采集端在 Debian 13 实采容器可见主机信息，TLS 确认为受控接收器，不冒充 vite-ai.com 或两个 VPS 联调。测试结束删除容器和命名卷，原始结果留在 `.local/test-kit-run-*`，交付归档在 `artifacts/`，均不提交。

实际 systemd PID1、原生 amd64 VPS、宿主整体资源及 24 小时稳定性仍需现场验证。容器 cgroup 短探针仅验证所列进程和单轮动作，不能代替宿主或长时间低影响验收。
