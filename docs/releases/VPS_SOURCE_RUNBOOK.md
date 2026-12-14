# E022 · Debian 12 amd64 源码构建与初始化手册

2026-12-11 路线变更：用户已决定停止在 VPS 编译，后续采用[预编译运行包](PREBUILT_PLATFORM_DEPLOYMENT.md)。本手册保留既有 E022 复现与现场记录，不再作为下一轮 VPS 主流程；已成功的候选和诊断保留，无需重复构建。

日期：2026-12-11。目标机器：mily-os-platform 的 VPS B；不在 vite-ai.com 的 VPS A 上执行本手册。版本为安装测试候选 `0.1.0-alpha.1-test.e022`，不是完整 alpha 发布。实际验证结果见 [E022 验收记录](../acceptance/P0_HYBRID_BUILD_2026-12-11.md)。

本轮分三批准备：① 预构建 SDK 和源码快照；② VPS 构建、签名、安装及初始化脚本；③ 原生宿主操作指引。SDK 含固定 Node 22／24、workerd、Linux esbuild、pnpm、检查依赖和内核；VPS 只构建米立应用。构建包不得被当作已初始化实例，里面没有默认密码、TLS 私钥或采集令牌。

E023 现场更新：用户已回传原生 954 MiB VPS 在 512 MiB scope 内完整构建成功，候选为 `e022-3a688afc388403567d0935dd`，峰值约 350.6 MiB。见[现场记录](../acceptance/P0_NATIVE_VPS_BUILD_2026-12-11.md)。已成功的现场保留候选；后续 runtime 检查已拒绝，可用 571 MiB，距门槛差 197 MiB。资源条件变更后再按[重试手册第 3.1 节](VPS_MEMORY_RETRY.md#31-原生构建成功后的只读检查)复核，不重新恢复／构建。**当前不能继续第 5–7 节安装、初始化或启动。** 已交付签名文件保持原样，无需重新上传。

当前源码两次 512 MiB QEMU 构建均以 SIGSEGV／139 失败，OOM=0。同源 2 GiB 重复已通过基础 172/172、混合源码流程 7/7、平台安装套件 20/20，exit=0、OOMKilled=false；其实际候选独立 768 MiB 安装／初始化／运行通过 2＋3＋4 项，无 OOM。首次 2 GiB 的 esbuild SIGSEGV 仍保留；后续成功不代表低配完整构建通过，也不改变原生 VPS 准入。本轮包固定标为 `experimental-build-diagnostics-only`。

## 0. 首次交付文件与 SDK 准备

以下是首次准备完整 SDK 与源码的 E022 流程。**已有 SDK 的 E023 内存诊断只按[重试说明](VPS_MEMORY_RETRY.md)上传新目录全部文件，不重复下列 SDK 传输。** 首次交付需要这五个文件：

- `mily-platform-sdk_e022-1_linux_amd64.tar.gz` 及同名 `.sig`。
- `mily-os-source_e022.tar.gz` 及同名 `.sig`。
- `sdk-public.pem`：测试发行公钥，私钥不交付。

目前使用本机生成的上述文件，可通过自己的 SSH／SCP 渠道送到 B。本轮没有创建 GitHub Release，也未把未提交的新脚本说成远端 main 已具备的功能。**先按下文离线传包流程使用；只有对应源码提交和附件实际发布后，再使用第 9 节的 GitHub 下载流程。**

SDK 发布公钥的 DER SHA-256 指纹：

```text
37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160
```

通过与制品下载不同的已可信渠道核对此指纹。不能只因为公钥与归档在同一个目录就信任它。SDK 的文件摘要、版本和公钥指纹还固定在源码 `config/platform-build-lock.json` 中。源码快照通过 `SOURCE.json` 逐文件记录，标明基线提交及未提交修改状态；不冒充 main 的提交内容。

本机最终交付目录为 `artifacts/e022-vps-hybrid/`，另含本手册、`release-index.json` 和签名的 `SHA256SUMS`。在 Mac 的项目根目录传送，先把下面 SSH 地址替换成实际管理员账号和 B 的地址：

```bash
B_SSH='admin@YOUR_VPS_B'
ssh "$B_SSH" 'umask 077; mkdir "$HOME/mily-e022-input"'
scp artifacts/e022-vps-hybrid/* "$B_SSH":mily-e022-input/
ssh "$B_SSH"
```

远端目录已存在时第一条命令会失败；先确认现场内容，再选择新的输入目录，不覆盖未知文件。传送目录不包含发行私钥、服务密码或 TLS 私钥。

## 1. 管理员准备宿主

先记录结果，不要用“入门配置”代替实际规格：

```bash
cat /etc/os-release
uname -m
nproc
free -m
df -h /
ps -p 1 -o comm=
```

要求 Debian 12、x86_64，运行服务使用 systemd。初始构建工作区先保留至少 3 GiB 可用空间，另给运行数据、两个版本和备份留空间。内存必须按收到的签名源码与包内策略检查，不是只看 VPS 标称规格。不要自动增加 swap 或停止其他业务腾资源。

历史首批 E022 构建及平台安装／初始化／启动预检要求总内存至少 1024 MiB，因此拒绝用户报告的 954 MiB 主机；该报错不是实际构建 OOM。早期 QEMU 的 512 MiB 构建确曾 OOM，之后精简并存进程的构建实验通过，完整失败和修订过程保留在 [E023 记录](../acceptance/P0_SMALL_VPS_2026-12-11.md)，不能混为同一源码结果。

本轮实验诊断包采用 format 2 准入，须通过签名清单核对新修订后使用，旧归档不随之改变：

| 阶段 | 宿主总内存至少 | MemAvailable 至少 | cgroup 有限上限／剩余估计至少 |
| --- | --- | --- | --- |
| 源码构建 `build` | 900 MiB | 512 MiB | 512／320 MiB |
| 安装、初始化及启动 `runtime` | 900 MiB | 768 MiB | 768／512 MiB |

构建后现场 free 显示 MemAvailable=572 MiB，runtime 检查时为 571 MiB，距运行门槛差 197 MiB；可见 cgroup 未观察到有限上限。swap 2399 MiB 中已用 208 MiB，不能计入物理内存。所有阶段的 `capacityValidated` 仍为 false，本机 QEMU 限额测试不等于原生 VPS 的最低内存或长期容量。不要删除检查、修改 SOURCE.json 或停掉其他服务来绕过这项边界。

管理员安装宿主工具。这一步需要访问 Debian 软件源；后续 SDK 到位后的应用构建可离线。

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates openssl git python3 tar coreutils libstdc++6
```

选择未使用的两个专用账号；若已经存在，先核对其用途，不直接复用或改权限：

```bash
sudo useradd --system --user-group --home-dir /var/lib/mily-build --shell /usr/sbin/nologin mily-build
sudo useradd --system --user-group --home-dir /srv/mily-platform --shell /usr/sbin/nologin mily-platform
sudo install -d -m 0700 -o mily-build -g mily-build /var/lib/mily-build
sudo install -d -m 0700 -o mily-platform -g mily-platform /srv/mily-platform
```

不要给服务账号 sudo、Docker socket 或业务数据库管理权限。安装使用新目录，已有 E021 目录和信任公钥保持原样；本轮采用新前缀安装，不提供跨发行信任身份的自动替换。

所有传给安装管理工具的路径使用真实绝对路径，只含字母、数字、`_ . / -`，不含空格或软链接；不要使用 `current` 符号链接部署。

## 2. 验证传入文件、展开源码

以普通管理员登录用户，将五个文件放到一个新的私有目录（示例 `$HOME/mily-e022-input`），然后：

```bash
cd "$HOME/mily-e022-input"
umask 077
openssl pkey -pubin -in sdk-public.pem -outform DER | sha256sum
# 确认结果与第 0 节一致后继续。
openssl pkeyutl -verify -pubin -inkey sdk-public.pem -rawin \
  -in SHA256SUMS -sigfile SHA256SUMS.sig
sha256sum -c SHA256SUMS
openssl pkeyutl -verify -pubin -inkey sdk-public.pem -rawin \
  -in mily-os-source_e022.tar.gz -sigfile mily-os-source_e022.tar.gz.sig
mkdir source-unpack
tar --no-same-owner -xzf mily-os-source_e022.tar.gz -C source-unpack
SRC="$PWD/source-unpack/mily-os-source"
KEY="$PWD/sdk-public.pem"
```

只有签名成功才执行 tar 或归档中的程序。后续 SDK 在宿主 Python 中完成摘要、外层签名、路径与内部清单校验，再使用其 Node；不执行未经验证的下载脚本。失败保留现场，排查后选择新目录，不覆盖半成品。

## 3. 准备共享只读 SDK、专用构建源码

仍在同一终端，沿用 SRC、KEY：

```bash
python3 "$SRC/deploy/source/sdk.py" prepare \
  "$SRC/config/platform-build-lock.json" "$KEY" "$PWD/sdk-prepared" \
  --archive "$PWD/mily-platform-sdk_e022-1_linux_amd64.tar.gz"
```

成功输出 SDK 绝对目录。管理员把校验后的公开代码和公钥安装成 root 持有、普通用户只读的路径。下面路径须尚不存在：

```bash
sudo install -d -m 0755 /opt/mily-sdk /etc/mily-os
sudo cp -a sdk-prepared/extracted/mily-platform-sdk /opt/mily-sdk/e022-1
sudo chown -R root:root /opt/mily-sdk/e022-1
sudo chmod -R a+rX,go-w /opt/mily-sdk/e022-1
sudo install -m 0644 -o root -g root sdk-public.pem /etc/mily-os/sdk-public.pem
sudo cp -a "$SRC" /var/lib/mily-build/source-e022
sudo chown -R mily-build:mily-build /var/lib/mily-build/source-e022
```

SDK 是公开代码；运行数据和密钥不要放进 `/opt/mily-sdk`。根工具链与运行工具链都在 SDK 中，不需要全局安装 Node/npm/pnpm。

## 4. 在 VPS 从源码构建应用

```bash
sudo -u mily-build sh -c 'cd /var/lib/mily-build && ./source-e022/deploy/source/preflight.sh'
sudo -u mily-build sh -c '
  cd /var/lib/mily-build/source-e022 &&
  exec ./deploy/source/build.sh /opt/mily-sdk/e022-1 /etc/mily-os/sdk-public.pem /var/lib/mily-build/output-e022
'
```

脚本会再次验签、核对内核补丁和依赖锁、使用 Node 22／pnpm 10 跑 `pnpm check`，然后使用 Node 24／esbuild 构建当前应用源码。不会拉 cloudflare-os 或从 npm 补依赖。构建成功输出 candidate 路径和 releaseId，`signed:false` 表示还没有经过本机部署身份签名。

源码快照必须保持完整；构建前拒绝多余文件或修改，不能把 `.env` 放在源码里。重试时重新展开一份源码和新输出目录，不能删除 SOURCE.json 来绕过来源检查。后续使用 Git checkout 时要求工作区干净；现场修改应形成明确提交。

### 4.1 E022 首批源码包的 esbuild EACCES 恢复

若根检查通过、打印 app 的 buildId 后，打包 `collector-config.mjs` 时出现 `spawn .../esbuild EACCES`，先检查调用目录。首批构建脚本最后一次 esbuild 调用继承终端 cwd；从 `/root` 或其他构建用户无权进入的目录执行 `sudo -u mily-build`，会使 esbuild 的子进程 chdir 失败，即使二进制本身可执行也报 EACCES。此前根检查和 alpha 子构建指定了源码 cwd，因此仍能通过。

先运行只读诊断：

```bash
pwd
sudo -u mily-build sh -c 'cd /var/lib/mily-build && /opt/mily-sdk/e022-1/builder/esbuild/bin/esbuild --version'
```

第二条应输出 `0.28.2`。若仍为 EACCES，暂不按 cwd 原因重试：记录 `namei -l /opt/mily-sdk/e022-1/builder/esbuild/bin/esbuild` 和 `findmnt -T /opt/mily-sdk/e022-1/builder/esbuild/bin/esbuild`，另查文件／父目录权限、挂载 noexec 或访问控制；不要使用 chmod 777、开放 `/root` 或以 root 构建。

若版本检查通过，以下命令使用原签名源码归档恢复干净源码，保留失败目录并沿用第 5 节的原路径。把下面的 `cd` 行改为实际原始传包目录；整段在管理员的 bash 中执行，任一步失败即停止：

```bash
(
  set -eu
  cd "$HOME/mily-e022-input"
  openssl pkeyutl -verify -pubin -inkey /etc/mily-os/sdk-public.pem -rawin \
    -in mily-os-source_e022.tar.gz -sigfile mily-os-source_e022.tar.gz.sig
  sudo -u mily-build sh -c '
    set -eu
    cd /var/lib/mily-build
    test -d source-e022
    test -d output-e022
    test ! -e source-e022.failed-cwd
    test ! -L source-e022.failed-cwd
    test ! -e output-e022.failed-cwd
    test ! -L output-e022.failed-cwd
    mkdir -m 700 retry-e022
    mv source-e022 source-e022.failed-cwd
    mv output-e022 output-e022.failed-cwd
  '
  sudo -u mily-build tar --no-same-owner -xz -C /var/lib/mily-build/retry-e022 \
    < mily-os-source_e022.tar.gz
  sudo -u mily-build mv /var/lib/mily-build/retry-e022/mily-os-source /var/lib/mily-build/source-e022
  sudo -u mily-build sh -c '
    cd /var/lib/mily-build/source-e022 &&
    exec ./deploy/source/build.sh /opt/mily-sdk/e022-1 /etc/mily-os/sdk-public.pem /var/lib/mily-build/output-e022
  '
)
```

出现 candidate／releaseId／`signed:false` 才代表完整候选生成；只有 app buildId 不是完成。只有独立 runtime 准入也满足时才继续第 5 节，当前 571 MiB MemAvailable 的现场不满足。此次 cwd 恢复不需要修改原源码或 SOURCE.json，也不需重下 SDK。`*.failed-cwd` 保留供排查，重试中断后不要盲目重复整段命令。

开发侧已在 build-platform.mjs 固定 cwd；原首批归档不原地覆盖、不修改签名。即使换用修订源码，也仍按本节显式切换目录执行，SDK 锁保持不变。

### 4.2 954 MiB 现场的内存重试入口

不要重复第 4.1 节的固定 `*.failed-cwd` 目录恢复来处理内存问题。把本机交付目录 `artifacts/e022-memory-fix/` 中全部平铺文件上传到 `/root/mily-e022-memory-fix-input/`，按[受限内存重试说明](VPS_MEMORY_RETRY.md)先验证签名清单，再执行交付的 `retry-memory-build.sh`。工具使用唯一备份目录、512 MiB／0 swap scope 并保留失败诊断；沿用 `/opt/mily-sdk/e022-1` 及已经信任的公钥，只传新源码和配套工具。该流程到候选构建结束即停止，不自动安装或启动。

## 5. 部署身份签名并安装

本节仅适用于收到的签名候选已通过相应验证、现场满足 runtime 准入且安装目录未使用的情况。E023 修订将资源规则 hash 纳入 `kit.compatibility.resourcePolicy`；新旧策略包之间不支持原地 `switch`／`rollback`。若以下 staging、current、keys 或后续 enrollment 目录已经存在，保留现场并先对齐新目录及已有部署身份，不能直接覆盖或重新生成信任密钥。

构建用户不持有运行密钥。管理员检查构建输出和 `provenance.json`，再把候选和部署工具移交服务账号。以下 staging 目录必须是新的：

```bash
sudo install -d -m 0700 -o mily-platform -g mily-platform /srv/mily-platform/staging-e022
sudo cp -a /var/lib/mily-build/output-e022/mily-os-platform /srv/mily-platform/staging-e022/candidate
sudo cp -a /var/lib/mily-build/source-e022/deploy /srv/mily-platform/staging-e022/deploy
sudo chown -R mily-platform:mily-platform /srv/mily-platform/staging-e022
sudo install -d -m 0700 -o mily-platform -g mily-platform /srv/mily-platform/keys
sudo -u mily-platform sh -c 'umask 077; test ! -e /srv/mily-platform/keys/local-build.pem && openssl genpkey -algorithm ED25519 -out /srv/mily-platform/keys/local-build.pem'
sudo -u mily-platform /opt/mily-sdk/e022-1/runtime/bin/node \
  /srv/mily-platform/staging-e022/deploy/source/seal.mjs \
  /srv/mily-platform/staging-e022/candidate \
  /srv/mily-platform/keys/local-build.pem \
  /srv/mily-platform/staging-e022/signed
sudo -u mily-platform /srv/mily-platform/staging-e022/signed/install.sh \
  /srv/mily-platform/current \
  /srv/mily-platform/staging-e022/signed.public.pem
```

本机私钥仅用于本机应用构建的审批／完整性记录，不是发行私钥。不得放进 SDK、源码、GitHub、实例备份共享目录或发给构建账号。后续同一安装升级需保留这把私钥及受信任公钥；不能每次换一把然后改安装目录的公钥。备份私钥需使用批准的加密保管方式。

`/srv/mily-platform/current` 是真实目录，不能换成 symlink。安装器拒绝 root、已存在目录、错架构／OS、错误签名和不完整制品。

## 6. 配置 HTTPS、账号和业务范围

在服务账号可读的私有目录准备：

1. `site.json`：示例见 `deploy/test-kit/examples/site.json`，填写实际 HTTPS 主机名、端口及内核端口。
2. `tls-key.pem`：匹配证书的私钥，0600。
3. `tls-cert.pem`：有效且匹配 origin 主机名的 PEM 证书／证书链；客户端信任该颁发机构。

示例配置，**请替换域名**：

```json
{"listenHost":"0.0.0.0","port":8443,"kernelPort":3011,"origin":"https://monitor.example.com:8443"}
```

当前 origin 的端口必须等于服务监听端口。内核固定在 loopback，3011 不开放公网；首次不要直接配置 443→8443 反向代理。先在 DNS 指向 B，并仅允许测试管理员和 A 的源 IP 访问 8443。防火墙／云安全组由管理员根据实际规则配置，脚本不会自动放开端口。

管理员把准备好的文件复制到新目录 `/srv/mily-platform/input`，归属 `mily-platform:mily-platform`，目录 0700、私钥及配置 0600。不要在命令行参数或环境变量里放密码。以下例子初始化内部操作员和 `vite-ai/test` 业务范围，生产范围需经现场确认：

```bash
sudo -u mily-platform /srv/mily-platform/staging-e022/deploy/source/initialize.sh \
  /srv/mily-platform/current \
  /srv/mily-platform/input/site.json \
  /srv/mily-platform/input/tls-key.pem \
  /srv/mily-platform/input/tls-cert.pem \
  operator vite-ai test /srv/mily-platform/enrollment-e022
```

在终端输入并确认至少 12 字符密码。成功后生成私有 enrollment 文件和 `mily-platform-test.service`；服务尚未启用。初始化中途失败不覆盖部分实例，保留诊断后使用新的安装前缀重做；不要手改数据库或版本指针。

## 7. 安装单元、启动和验收

管理员先阅读生成单元，核对 User／Group、ExecStart、ReadWritePaths 和资源限额。当前 B 模板为 MemoryMax=768M、CPUQuota=100%、TasksMax=128，是 runtime 的实验限额，与源码构建的 512M scope 分开。它没有预留整机内存，也不代表目标主机容量已通过；571 MiB MemAvailable 的当前现场仍不得执行下面的启动步骤。

```bash
sudo cat /srv/mily-platform/enrollment-e022/mily-platform-test.service
sudo systemd-analyze verify /srv/mily-platform/enrollment-e022/mily-platform-test.service
sudo install -m 0644 /srv/mily-platform/enrollment-e022/mily-platform-test.service /etc/systemd/system/mily-platform-test.service
sudo systemctl daemon-reload
sudo systemctl enable --now mily-platform-test.service
sudo systemctl status mily-platform-test.service --no-pager
sudo journalctl -u mily-platform-test.service -n 80 --no-pager
```

必须逐项核对：

- 日志出现本次 buildId 的 ready，且 identityAvailable=true；false 表示身份降级，不能标成初始化完成。
- 浏览器打开实际 HTTPS origin，证书正常，内部账号可以登录／退出，授权业务列表正确；注册、分享、AI／Code Mode 不可用。
- 尚未接 A 时页面显示未接入／未知；没有数据不是正常。`milyctl diagnose` 的 liveHealth=not_checked 也不是健康验收。
- `sudo systemctl stop mily-platform-test.service` 后无残留自身进程；再 start 能保留账户和数据。
- 在允许的维护窗口由管理员进行主机重启验证，自启成功后重新登录并核对数据；本轮隔离容器测试不代替这一步。
- 留存 CPU、RSS、OOM／重启计数、磁盘及 24 小时结果；日志脱敏后再共享。

不要为了使预检通过而降低密码派生参数，或隐藏失败／未知状态。TLS 续期与安全重载还没有自动化；证书到期前需按受控停机和备份流程处理。

## 8. 备份、升级、回退及接 A

资源允许时，构建新版本可保留旧服务运行；若现场无法同时满足构建与运行预算，停止在线构建安排，不能假定限额可共享或自动结束旧服务。只有候选通过且兼容时才进入短暂停机窗口。新版本使用本机同一私钥签名，保留对应 releaseId。平台现有管理工具支持：

```bash
sudo systemctl stop mily-platform-test.service
sudo -u mily-platform /srv/mily-platform/current/milyctl backup /srv/mily-platform/current/backups/before-upgrade-001
sudo -u mily-platform /srv/mily-platform/current/milyctl switch /absolute/new-signed-package /srv/mily-platform/current/backups/switch-001
sudo systemctl start mily-platform-test.service
```

切换必须满足相同 runtime、profile、schema、storageContract 和候选兼容合同；E023 另包括 resourcePolicy hash，因此本轮新旧资源策略之间必须走新前缀安装，不能使用上述切换命令。失败时检查实际指针和诊断，不手工改 current.json。对兼容的已安装版本，启动或登录失败时停止自身服务，执行 `milyctl rollback <已安装旧releaseId> <新的备份目录>` 再启动核对。回退保留当前数据库及撤权状态；不要用旧快照自动覆盖。跨 schema／运行时迁移、无人值守自动升级与自动失败回退仍未交付。

恢复仅向新前缀执行，快照包含凭据，需要私有保管。停用使用自身单元 stop／disable 和 `milyctl retire`，不自动删除数据。初始版本还承担启动工具职责，不删除初始 versions 目录。

接 A 的令牌签发、应用计划、只读采集和撤销按 [E021 VPS 操作手册](VPS_TEST_RUNBOOK.md) 第 3–8 节执行，先确认真实来源与业务环境。本轮不要求修改 vite-ai.com，也不提供 Agent／HTTP 发布或重启工具。

## 9. 对应版本发布后的 GitHub 路径

此段只有在新代码提交及 SDK Release 实际可用后执行。当前 main 不包含未提交的 E022 脚本；不存在的 tag／附件会失败，不会自动换版本。

拿到经过审阅的 checkout.sh 后，以构建用户执行：

```bash
sh /trusted/path/checkout.sh main /var/lib/mily-build/source-next
python3 /var/lib/mily-build/source-next/deploy/source/sdk.py prepare \
  /var/lib/mily-build/source-next/config/platform-build-lock.json \
  /etc/mily-os/sdk-public.pem /var/lib/mily-build/sdk-next
```

checkout.sh 将选定 ref 固定为实际 SHA。sdk.py 的下载地址只能来自该源码锁定的 `midimily/mily-os` Release tag／asset，不使用 latest。校验完成后按第 3–8 节进行只读 SDK 移交、构建、签名、配置及安装。依赖包只按匹配 ID 复用；内核补丁变更而没有新 SDK 时应停止。

## 10. 开发机制作与批次记录

开发机复现顺序：

```bash
python3 scripts/release/fetch-runtimes.py
python3 scripts/release/source/fetch-inputs.py
# 当前 SDK 生成器复用已完成且 hash 匹配的固定内核及 E021 运行时包；输入缺失就失败。
pnpm release:sdk:build /absolute/new-sdk-output /absolute/private-publisher-key.pem
pnpm check
pnpm upstream:check
pnpm readiness --strict
pnpm release:source:export /absolute/new-source-output /absolute/private-publisher-key.pem
```

SDK 构建器目前是开发机打包入口，依赖已验证的 `.local/p0/alpha-build.json`、alpha-release 及 `.local/test-kits.json`；这不影响目标 VPS 脱离上游源码构建，但“空白 CI 自动重建所有 SDK”的流水线仍待后续交付。`readiness --strict` 当前应如实返回 2，不能改为假成功。

隔离验证使用 `fetch-test-python.py` 准备 Debian 依赖，再以专用 Colima VM 运行 `node scripts/release/source/check-platform.mjs <SDK输出目录> <源码导出目录>`，复用既有 `mily-kit-test:platform` 测试镜像。测试结束删除容器和卷；原生宿主 systemd、Github 在线下载和长期低配仍须分别留证。
