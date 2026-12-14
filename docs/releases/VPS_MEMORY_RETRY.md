# E022 · 受限内存源码构建重试

日期：2026-12-11（Asia/Hong_Kong）。**状态：实验构建诊断包（`experimental-build-diagnostics-only`），本机交付，使用签名清单核对；尚未形成原生 VPS 运行放行。** 本页仅尝试受限源码构建并收集诊断，不执行安装、账户初始化或启动。
最新现场反馈：用户已完成本轮原生 amd64 受限构建，三个退出码均为 0、OOM 计数未增加，构建峰值约 350.6 MiB，候选为 `e022-3a688afc388403567d0935dd`。见[原生构建记录](../acceptance/P0_NATIVE_VPS_BUILD_2026-12-11.md)。已经成功的现场不要再执行第 2 节恢复／构建。后续第 3.1 节 runtime 检查已拒绝：可用 571 MiB，距门槛差 197 MiB；只在资源条件发生变化后复检，当前不继续安装或启动。


适用现场：Debian 12 amd64，已有 `mily-build` 和 `mily-platform`；原 SDK 为 `/opt/mily-sdk/e022-1`，已信任公钥为 `/etc/mily-os/sdk-public.pem`。用户报告 1 CPU、总内存 954 MiB；构建前 MemAvailable 曾为 574／562 MiB，构建后 free 为 572 MiB，runtime 检查时为 571 MiB。当前可用内存会变化，不能用这些快照替代重试时的检查。

构建后 `free -m` 显示 used=382、free=78、buff/cache=659 MiB；swap 总量 2399 MiB，已用 208 MiB、剩余 2191 MiB。swap 不是物理内存，不能加入 MemAvailable 通过准入；单次快照也不能说明持续换页速度。进程列表最大的 wireproxy RSS=62864 KiB（约 61.4 MiB）、hysteria=23416 KiB（约 22.9 MiB）；这些行不能覆盖内核和全部进程占用，也不足以认定某项业务异常。脚本不会停止这些已有服务。

本轮交付目录为开发机 `artifacts/e022-memory-fix/`，全部文件平铺上传到 VPS `/root/mily-e022-memory-fix-input/`。目录须包含新源码归档 `mily-os-source_e022.tar.gz`、其 `.sig`、`SHA256SUMS`、`SHA256SUMS.sig`、恢复工具和交付索引；文件摘要和修订信息使用本轮签名清单及交付索引核对。本轮只传新源码及配套工具／说明，不需要重传 SDK 或替换已信任公钥。摘要以交付目录的清单为准，不从旧包复制。原 SDK、原签名源码包及旧失败目录保留，不覆盖旧上传目录。

## 1. 本轮路径与准入含义

| 路径 | 用途 |
| --- | --- |
| `/root/mily-e022-memory-fix-input` | 新签名输入；仅 root 读取 |
| `/opt/mily-sdk/e022-1` | 沿用原只读 SDK，不重下、不改权限 |
| `/etc/mily-os/sdk-public.pem` | 使用已信任公钥，不用上传文件替换它 |
| `/var/lib/mily-build/source-e022` | 新源码；保持 SOURCE.json 及源码内容完整 |
| `/var/lib/mily-build/output-e022` | 本次新候选；构建前必须不存在 |
| `/var/lib/mily-build/e022-memory-retry.XXXXXX` | 每次由 mktemp 创建的独立现场，保存旧源码／输出和本次日志 |

候选资源规则采用 `format:2`，区分构建和运行阶段。各数值单位为 MiB，来源为 [resources.json](../../deploy/test-kit/resources.json)：

| 检查项 | 源码构建 `build` | 安装／初始化／启动 `runtime` |
| --- | --- | --- |
| 宿主总内存至少 | 900 | 900 |
| 宿主 MemAvailable 至少 | 512 | 768 |
| cgroup 有限硬上限至少 | 512 | 768 |
| cgroup 剩余内存估计至少 | 320 | 512 |
| 本轮受控限额 | 构建 scope 为 512、swap 为 0 | 生成服务单元 MemoryMax 为 768 |

原生构建已成功；构建后 runtime 检查的总内存 954 MiB 满足总量条件，可用 571 MiB 低于 768 MiB，**按显示值差 197 MiB，当前不能安装、初始化或启动平台**。可见 cgroup 未观察到有限上限，报告的 null 不表示物理内存无限；此次拒绝仅来自宿主可用内存门槛。

共享检查分别核对宿主总内存、MemAvailable、cgroup 硬上限及各可见祖先的剩余内存估计；`inactive_file` 只作为可回收缓存估计，cgroup 命名空间之外的限制可能不可见。准入不代表内存已预留，也不是完整容量验收，`capacityValidated` 必须仍为 false。

本机 QEMU amd64 的结果按源码修订和阶段分别记录：

- 历史初始化路径在 512／640 MiB 限额下出现 OOM；900 MiB 下安装 2 项、初始化 3 项及运行 4 项通过且 OOM 未增加。它们不替代当前修订的结果。
- 当前 test8 的两次 512 MiB 完整构建均失败：分别在 all-logout 和 executor-recovery 测试发生 Node SIGSEGV／退出 139，两次 oom／oom_kill 均为 0。未完成完整构建，也未由这两轮进入 768 MiB 运行阶段。
- test8 首次 2 GiB 回归流程通过 172 项基础检查后，esbuild Go 程序 SIGSEGV、OOMKilled=false，此失败仍保留。同源重复最终通过基础 172/172、混合源码流程 7/7、平台安装套件 20/20，exit=0、OOMKilled=false；候选为 `e022-602b0431873bf367a98ef796`。平台套件包含真实登录、备份恢复、兼容切换、保留当前数据回退及停用。
- 使用这个 **2 GiB 构建所得候选**、不覆盖应用文件，独立执行 768 MiB runtime-only 验证，安装／初始化／运行全部通过，结果如下。它不构成“512 MiB 完整构建后运行通过”。

| 768 MiB 独立阶段 | 结果 | memory.peak（字节） |
| --- | --- | --- |
| 安装 | 2/2 | 768065536 |
| 初始化 | 3/3 | 627572736 |
| 运行 | 4/4 | 735346688 |

三个阶段各自 `memory.max=805306368`、`memory.swap.max=0`，`memory.events` 的 max／oom／oom_kill 均为 0。运行检查包括约 60 秒采样、真实登录及业务范围拒绝、SIGTERM 子进程回收和同实例重启后会话保持。实验基于 Debian 12 amd64 QEMU、合成 loopback 数据，未运行原生宿主 systemd；峰值含缓存和实验工具，不是原生 954 MiB VPS 的物理内存最低值或长期容量。

`--jitless` 诊断因 TypeScript 需要 WebAssembly 而不可用，未采用此改法，也未修改 SDK。非 OOM 崩溃不能直接归因为物理内存不足；本轮交付定位为 `experimental-build-diagnostics-only`，构建后现场 571 MiB 可用内存仍不满足运行准入。完整失败及通过记录见 [E023 实验记录](../acceptance/P0_SMALL_VPS_2026-12-11.md)。

下面的受限构建使用 `MemoryMax=512M`、`MemorySwapMax=0`、`CPUQuota=100%`，包含完整检查与构建，不修改系统 swap，不结束其他业务来腾内存。systemd 的 scope 同步等待命令结束，仍会继承调用环境，因此命令内显式 cd；用 sudo 切为构建用户，不把构建本身交给 root。见 Debian 12 的 [systemd-run 文档](https://manpages.debian.org/bookworm/systemd/systemd-run.1.en.html)和[资源控制文档](https://manpages.debian.org/bookworm/systemd/systemd.resource-control.5.en.html)。

## 2. 上传诊断包、验签并执行恢复工具

本包通过本机目录交付，尚未发布 GitHub 附件，也未形成原生 VPS 运行放行。先核对本轮签名文件完整，再按以下步骤执行；交付不包含发行私钥。恢复逻辑只维护在 [retry-memory-build.sh](../../deploy/source/retry-memory-build.sh) 中，交付目录放置它的同名副本，避免复制两套长脚本造成偏差。

### 2.1 在 Mac 上传全部平铺文件

本轮只上传 `artifacts/e022-memory-fix/` 中的全部文件到 `/root/mily-e022-memory-fix-input/`，不上传整个项目、不重传 SDK，不混入旧 `e022-cwd-fix` 目录。诊断目录至少包含：

| 文件 | 用途 |
| --- | --- |
| `mily-os-source_e022.tar.gz`、同名 `.sig` | 新源码归档及发行签名 |
| `retry-memory-build.sh` | 与仓库一致的人工恢复工具，摘要必须包含在签名清单中 |
| `SHA256SUMS`、`SHA256SUMS.sig` | 全部交付文件的摘要清单及发行签名 |
| `release-index.json`、操作说明 | 本轮修订、来源、验证结果和执行边界；实际文件集合以签名清单为准 |

在 **Mac 终端**的仓库根目录执行，先将 `root@YOUR_VPS_B` 改为实际 B 主机 SSH 地址。目录创建失败会停止，不覆盖远端已有文件：

```bash
bash <<'BASH'
set -euo pipefail
MILY_B_SSH='root@YOUR_VPS_B'
test -f artifacts/e022-memory-fix/SHA256SUMS
test -f artifacts/e022-memory-fix/SHA256SUMS.sig
test -f artifacts/e022-memory-fix/retry-memory-build.sh
ssh "$MILY_B_SSH" 'umask 077; mkdir /root/mily-e022-memory-fix-input'
scp artifacts/e022-memory-fix/* "$MILY_B_SSH":/root/mily-e022-memory-fix-input/
BASH
```

若远端目录已存在，先核对其中是否就是本轮文件，不删除旧目录或再次覆盖。若只是上传中断，保留现场并核对缺失文件后再补传；不要直接开始执行未完整上传的目录。

### 2.2 在 VPS 验签后执行交付工具

登录 **VPS 的 root SSH 终端**，执行整个代码块。它启动子 bash，失败只结束子脚本，不结束 SSH。先验证清单签名和各文件摘要，再明确检查恢复工具已包含在受信任清单中，最后才执行工具；工具内部会再次验证输入。

```bash
bash <<'BASH'
set -euo pipefail
umask 077
cd /root/mily-e022-memory-fix-input
test -f /etc/mily-os/sdk-public.pem
test -f retry-memory-build.sh
test ! -L retry-memory-build.sh
openssl pkeyutl -verify -pubin -inkey /etc/mily-os/sdk-public.pem -rawin \
  -in SHA256SUMS -sigfile SHA256SUMS.sig
sha256sum -c SHA256SUMS
grep -Fx -- "$(sha256sum retry-memory-build.sh)" SHA256SUMS > /dev/null
openssl pkeyutl -verify -pubin -inkey /etc/mily-os/sdk-public.pem -rawin \
  -in mily-os-source_e022.tar.gz -sigfile mily-os-source_e022.tar.gz.sig
bash ./retry-memory-build.sh
BASH
```

不需要给上传脚本补可执行权限，也不要执行旧源码目录中的同名工具。现有 `/opt/mily-sdk/e022-1` 和 `/etc/mily-os/sdk-public.pem` 保持不变。

工具验签后创建 `/var/lib/mily-build/e022-memory-retry.XXXXXX` 独立现场，在其中安全解包新源码。解包成功后才把原 `source-e022` 和已有 `output-e022` 移到该现场的 `previous/`。随后放入新源码、以 `mily-build` 执行 build 预检，并在 `MemoryMax=512M`、`MemorySwapMax=0`、`CPUQuota=100%` 的 scope 内构建。构建日志、退出码和内存计数保留在本轮现场；源码树内不写包装脚本、不改 SOURCE.json。

此工具要求标准 Debian 12 systemd／cgroup v2 挂载。若 cgroup 路径、`memory.peak` 或其他计数不可读，工具在构建前停止，不把未知计数当成零；保留日志后适配宿主，再继续。工具没有自动重试，**不会安装平台、初始化账户或启动服务**。

## 3. 怎么判断结果

以本次终端打印的 `e022-memory-retry.XXXXXX` 为准，先保留该路径。成功需要同时满足：

1. `preflight.log` 最后资源报告为 `phase:build`、`admitted:true`，同时 `capacityValidated:false`；前者只表示本次构建准入条件满足，不是运行准入。
2. `build.log` 的完整基础检查没有失败／跳过，并输出最终 candidate、releaseId、`signed:false`；只输出 app buildId 不算完成。
3. 脚本自动确认 `scope-exit-code.txt`、`log-exit-code.txt` 和 `build-exit-code.txt` 均为 0，`memory.events.after` 的 oom／oom_kill 与 before 一致；缺失、非数字或计数变化均失败，不会打印最后的构建成功提示。
4. `memory.peak.after` 是此 scope 生命周期峰值，单位字节，包括其进程及被计入该组的缓存；它不是整台 VPS 峰值，也不是纯应用 RSS。宿主同时运行的其他程序仍有自己的内存需求。

若进程被杀、日志出现 137／139、OOM 计数增加或资源记录不可用，不要改小检查阈值、取消 scope 限额、修改 SOURCE.json 或直接重跑半成品目录。保留本轮现场；后续若需要另一轮试验，再从新的签名包和 mktemp 目录开始。预检失败且 build.sh 尚未运行时，不会生成本轮候选。退出 139／SIGSEGV 与 OOM 是不同信号；即使 OOM 计数不增加，也不能把失败构建当作通过或直接断言物理内存不足。

读取结果时，把下列路径的 `XXXXXX` 换成此次工具打印的实际后缀。在 VPS root 终端执行；缺失文件会显示“未生成”，不会被当作成功：

```bash
bash <<'BASH'
set -euo pipefail
MILY_RETRY_DIR='/var/lib/mily-build/e022-memory-retry.XXXXXX'
test -d "$MILY_RETRY_DIR"
python3 - "$MILY_RETRY_DIR" <<'PYREAD'
from pathlib import Path
import sys
root = Path(sys.argv[1])
for name in (
    'scope-exit-code.txt', 'log-exit-code.txt', 'build-exit-code.txt',
    'scope-properties.txt', 'memory.peak.after',
    'memory.events.before', 'memory.events.after',
):
    print(f'[{name}]')
    file = root / name
    print(file.read_text() if file.is_file() else '未生成；不能据此判为成功')
PYREAD
if test -f "$MILY_RETRY_DIR/preflight.log"; then
  tail -n 30 "$MILY_RETRY_DIR/preflight.log"
fi
if test -f "$MILY_RETRY_DIR/build.log"; then
  tail -n 100 "$MILY_RETRY_DIR/build.log"
fi
BASH
```

诊断共享优先提供 `preflight.log`、`build.log` 末尾、退出码、`scope-properties.txt`、memory.peak 与 memory.events 的前后记录。`kernel-recent.log` 可能包含其他程序名称／路径，先脱敏；不发送服务私钥、账号密码或数据库。

## 3.1 原生构建成功后的只读检查

适用于已得到候选 `e022-3a688afc388403567d0935dd`、诊断目录 `/var/lib/mily-build/e022-memory-retry.HPhStT` 的现场。保留成功候选、原始日志及当前源码；不重新执行恢复脚本，不覆盖输出，也不需要新上传包。

本现场已执行此检查并返回 admitted=false（571 < 768 MiB）。以下命令保留作资源条件变更后的复检；无需现在反复执行。在 VPS 的 root 终端执行时，命令只读取当前内存及既有共享策略，使用 mily-build 读取其私有源码目录，不要求 mily-platform 访问构建输出：

```bash
free -m

sudo -u mily-build sh -c '
  cd /var/lib/mily-build/source-e022 &&
  exec /opt/mily-sdk/e022-1/runtime/bin/node --input-type=module
' <<'NODE'
import {assertPlatformMemory} from './deploy/test-kit/resources.mjs';
let report;
try {
  report = assertPlatformMemory(undefined, {phase:'runtime'});
} catch (error) {
  report = error.report;
  console.error(error.message);
  process.exitCode = 2;
}
if (report) {
  const fields = [
    'phase', 'admitted', 'hostMemoryMiB', 'availableMemoryMiB',
    'cgroupLimitMiB', 'cgroupAvailableEstimateMiB',
    'capacityValidated', 'failures'
  ];
  console.log(JSON.stringify(
    Object.fromEntries(fields.map(key => [key, report[key]])), null, 2
  ));
}
NODE
```

输出 `admitted:false`／退出 2 表示这次只读资源准入未满足，不会撤销已经成功的构建。若 `availableMemoryMiB` 仍小于 768，保持候选原样，暂不安装、初始化或启动；不因构建峰值较低而下调运行规则。若 `admitted:true`，也只说明当前检查进程可见的内存条件通过，仍需后续安装完整预检及原生运行验收；它不表示最终 systemd 服务 cgroup、配置、TLS 或长期容量已经通过。将 free 输出和此 JSON 回传即可，不需发送密钥、账户文件或数据库。

## 4. 后续安装边界

本页只构建候选，不执行安装。实际构建完成后，候选仍位于 `/var/lib/mily-build/output-e022/mily-os-platform`，源码仍位于 `/var/lib/mily-build/source-e022`。**第 3.1 节已实测拒绝（571 < 768 MiB）；先改变物理资源条件，再复检，不直接执行 [主初始化手册](VPS_SOURCE_RUNBOOK.md)第 5–7 节。** 本机 2 GiB 完整回归和独立 768 MiB 运行测试已经通过；仍须在现场满足 runtime 的独立准入条件，并另行对齐原生安装验证步骤，才能继续本机签名及新目录安装。

本轮候选将资源规则文件的 hash 纳入 `kit.compatibility.resourcePolicy`。旧包与新阶段策略不兼容，不能通过旧实例的 `switch`／`rollback` 跨越这项变更；首次采用新策略必须安装到未使用的真实前缀。若 `/srv/mily-platform/current` 或 staging／enrollment 目录已经存在，不覆盖它们，也不替换旧实例信任公钥。新前缀及后续启用动作须在现场资源达标后另行对齐。

只有原生目标 VPS 的安装、初始化及服务运行验证也得出可接受结果后，才能给出该机器的完整试用结论；不能由本机构建或短时运行成功推出平台可长期运行。正式阶段、完整 alpha、真实宿主 systemd／自启和 24 小时验收仍分别记录。

## 5. 本机交付与尚未完成的验证

交付目录 `artifacts/e022-memory-fix/` 只包含实验构建诊断所需的新源码、工具和说明，实际文件摘要、来源和验证记录以 `release-index.json`、`SHA256SUMS` 及其签名为准。SDK 和已信任公钥沿用原件；没有发布 GitHub Release，也没有上传或操作目标 VPS。

已完成的本机结论分别是：最新 512 MiB 两次构建失败、同源 2 GiB 完整回归通过、2 GiB 所得候选独立 768 MiB 运行通过。它们不能合并为低配完整流程通过。本页固定使用 512 MiB／0 swap 构建诊断限额；runtime 768 MiB 预算与其分开，不因诊断包交付下调。

现已取得用户回传的一次原生受限构建成功片段，完整原始诊断尚待核对；仍缺资源达标后的原生安装／初始化／运行、systemd 与开机自启、24 小时容量证据。构建后 runtime 检查可用 571 MiB，已拒绝运行准入；`capacityValidated:false`，正式阶段及完整 alpha 状态不升级。若现场诊断再次失败，保留记录后评估原因，不无限重试、不取消限额、不停止已有服务。

## 6. 当前资源结论与恢复推进条件

当前结果是“原生构建成功，现有负载下运行准入不足”，不是平台启动后 OOM，也不能认定所有 954 MiB 主机物理上必然无法运行。保留 `/var/lib/mily-build/output-e022/mily-os-platform` 和 `/var/lib/mily-build/e022-memory-retry.HPhStT`；不重传、不重建、不修改阈值或已签名源码。

继续测试前先增加可用物理资源，或改用专用宿主。下一轮可采用总内存 2 GiB 的工程测试配置，参考本机已完成的 2 GiB 对照回归；这不是已验证的原生最低值或长期容量承诺，也不是自动扩容、购买、迁移或停止既有业务的授权。若暂时维持原配置，就保留构建结果，暂不部署平台。

资源实际变更后，复用第 3.1 节确认 MemAvailable 至少 768 MiB 且整个 runtime 检查 admitted=true，再进入原生签名安装、初始化与运行验收。同机增内存且文件保持完整时，可以继续使用现有 SDK 和成功候选；新主机需重新核对 OS／架构、可信公钥、文件来源和权限。最终 systemd／自启及 24 小时容量仍需实际验证。

不扩容的替代路线另见[现有主机运行方案评估](SMALL_VPS_RUNTIME_OPTIONS.md)：新增独立受限试验配置及进程优化均需编码和验证，不能用本文默认 768 MiB 规则的拒绝直接推断原生无法运行。当前签名包不因评估自动获得新的启动选项。
