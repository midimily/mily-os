# E040-B 独立观察点与 E041-A 平台试验工具

> **旧版记录。** B 已完成首次试验，请改用 [E042 发布手册](VPS_E042.md) 的 `limit` 更新现有账本对应的计费程序。旧包的 100 美元限制已废止。无需重建账本或再次发起试验。

**B 首次试验请优先使用 [E041-A R2 操作手册](E041A_FIRST.md)。** 本页 B 端分步指令只适用于 R1 包 `91b6b84a1e6f`，请勿混用两版安装和停止命令。C 的观察器操作不变。

2026-12-19，测试签名候选。由维护人分步操作。**没有自动安装、启动、密钥配置、外发通知或付费调用。** 两个工具均为 Debian 12/13 amd64、systemd、Python 3、OpenSSL 3 和标准 Debian 管理命令准备，包内自带 Node 24.19.0。已做 [Mac 与隔离 Linux 自测](../acceptance/P0_E040B_E041A_2026-12-19.md)。原生常驻、完整安装与在线调用仍须另行验证。

| 位置 | 发什么 | 作用 |
| --- | --- | --- |
| Mac | 保留两个目录，各自含压缩包、校验清单、签名、公钥 | 本地验签和打包 |
| 独立常开 Linux 观察点 C | e040b-observer-99f45b6b7d8c | 观察 B 入口。无 OpenAI 密钥，不接收业务数据，不复制平台 |
| 平台 B 64.176.43.239 | e041a-trial-91b6b84a1e6f | 手动合成试验，独立账号，沿用统一费用账本 |
| 微搭 AI 主机 A 119.29.100.138 | 无 | 不重装、不新增定时器、不更改业务服务 |

平台 B 目前没有新的 Web 发布包。观察点还未选定时跳过 C 的全部操作。以下操作不需要停机或重启 E038。已有其他版本的观察器或账本时先停下核对，不要清理目录后重跑。

## 1. Mac 离线复核

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os
pnpm --silent platform:e040:verify observer artifacts/e040b-observer-99f45b6b7d8c &&
pnpm --silent platform:e040:verify trial artifacts/e041a-trial-91b6b84a1e6f &&
pnpm --silent platform:e040:selftest &&
pnpm --silent platform:e041:selftest
```

预期两条 Verified，随后返回 observer=verified 及 replay=blocked，externalRequests 均为 0。自测使用临时合成账本，不建 VPS 账号。构建命令为 `pnpm --silent platform:e040:pack`，由开发方使用既有本地测试签名密钥签发。传输仅选表格中对应的四文件目录，不传 .local。

## 2. 只传到对应主机

B 的维护人决定试装后，从 Mac 执行。目标目录使用首次独占创建，重复时先核对已上传文件。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os
ssh root@64.176.43.239 'mkdir -m 700 /root/mily-e041a-input' &&
scp artifacts/e041a-trial-91b6b84a1e6f/* root@64.176.43.239:/root/mily-e041a-input/
```

C 的维护人确定独立节点后，在 Mac 设置 C 为该机的 SSH 地址，再执行以下两条。不要填写 A 或 B 地址。

```bash
cd /Users/macstudio/Documents/MidiMily/mily-os
ssh "${C:?请先设置独立观察点的 SSH 地址}" 'mkdir -m 700 /root/mily-e040b-input' &&
scp artifacts/e040b-observer-99f45b6b7d8c/* "$C":/root/mily-e040b-input/
```

## 3. Linux 首次验签、解包和安装

登录相应主机的 root 终端。两组选择命令只运行本机对应的一组。B 使用下列命令。

```bash
cd /root/mily-e041a-input &&
archive=e041a-trial.tar.gz &&
expected=91b6b84a1e6fb524d5d9b0ec830b9c83c4db5e1c5593dadd5631a8ff9cbe63c7
```

仅 C 使用下列命令。

```bash
cd /root/mily-e040b-input &&
archive=e040b-observer.tar.gz &&
expected=99f45b6b7d8ca56692cd4a4b5f3a54c99931ad7991995f0b73c9e9187d5385cd
```

选择后，在同一个 Bash 会话执行。核验独立公钥指纹、签名和绑定版本的摘要后才解包。

```bash
(
  set -euo pipefail
  umask 077
  pin=37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160
  test "$(openssl pkey -pubin -in test-signing-public.pem -outform DER | sha256sum | cut -d' ' -f1)" = "$pin"
  openssl pkeyutl -verify -pubin -inkey test-signing-public.pem -rawin -in SHA256SUMS -sigfile SHA256SUMS.sig
  printf '%s  %s\n' "$expected" "$archive" | cmp - SHA256SUMS
  sha256sum --strict -c SHA256SUMS
  work=$(mktemp -d "$PWD/verified.XXXXXXXX")
  tar -xzf "$archive" --no-same-owner -C "$work"
  cd "$work"
  sha256sum --strict -c FILES.sha256
  bash deploy/e040/install.sh
)
```

预期出现 Signature Verified Successfully、压缩包 OK、文件逐一 OK、offline 结果与 Staged。任一步失败就停止。安装器只处理首次新装。B 要求已有 E025 平台数据目录与活动服务，C 拒绝已知 A、B 标记。账号、目录或单元冲突时禁止覆盖。中途失败时记录已创建项，不要删除历史状态或强行重装。

## 4. C 的观察与停止

确认节点独立、能持续在线并允许每分钟一次对固定入口的 HTTPS 读取后，在 C 执行。只观察，不配置通知。

```bash
systemctl start mily-observer.service &&
systemctl show mily-observer.service -p ActiveState -p NRestarts -p MemoryCurrent -p MainPID
cd /opt/mily-e040b
runuser -u mily-observer -- bin/node scripts/platform-observer.mjs resident-health
runuser -u mily-observer -- bin/node scripts/platform-observer.mjs resident-timeline
```

服务启动后给首次检查留 10 秒。正常取证需要 observer=current、reachability=reachable、issues 为空。若返回退出码 2，查看 issues 与时间线。单次失败为 suspect，连续两次失败打开事件，连续两次通过才恢复，间隔达到 90 秒会打断连续性。时钟倒退或过期显示未知。入口可达不代表登录、A 上报或业务正常。无通知配置时 notifications 可为 null。channelReadiness 固定为 not_checked，单靠历史回执无法确认当前渠道。建议独立值守系统定时检查此命令退出码及进程状态。

至少核对两轮后，如确定要开机常驻，才执行 `systemctl enable mily-observer.service`。停止与取消自启用 `systemctl disable --now mily-observer.service`。保留 /var/lib/mily-observer 中的事件库。

**可选主备通知**先由责任人分别授权两个独立 HTTPS 中继。按 [E033-C 渠道约定](../p0/E033C_OPERATIONS.md)在 C 设置 root 专用 0600 的 /etc/mily-observer/channels.json。禁止粘贴令牌到聊天。先在无外网测试环境运行 `/opt/mily-e040b/bin/node /opt/mily-e040b/scripts/platform-channels.mjs` 验证本地模拟。启用前核对没有未结事件和未处理待发送项。确认可真实外发后才安装 drop-in。

```bash
(
  set -eu
  dir=/etc/systemd/system/mily-observer.service.d
  mkdir -m 755 "$dir"
  install -m 644 /opt/mily-e040b/deploy/e040/notify.conf "$dir/notify.conf"
  systemctl daemon-reload
  systemctl restart mily-observer.service
  systemctl status mily-observer.service --no-pager
)
```

退回只观察时先停止观察器，将上述新建的 notify.conf 移到该目录下未使用的 notify.conf.disabled，再 daemon-reload 和 start。历史 pending 项仍存在，重新接入渠道前需复核。值守端收到回执不能证明人员已读。

## 5. B 的准备与验收

仅在 B 执行。进入测试工具目录，先做离线验签后自测。它不访问平台实例或真实模型。

```bash
cd /opt/mily-e041a &&
sha256sum --strict --quiet -c FILES.sha256 &&
bin/node deploy/e041/offline.mjs
```

**首次建账**仅在维护人确认 B 从未存在平台费用账本、没有待恢复或待核销用量时执行一次。恢复或迁移必须保留原账本。若状态目录已经存在，初始化拒绝。不要通过改名或删库重置预算。

```bash
cd /opt/mily-e041a
python3 -I -B deploy/e041/operator.py initialize-new-ledger &&
python3 -I -B deploy/e041/operator.py budget
```

首次空账本应为 calls=0、pending=false。账本在 /var/lib/mily-analysis/cost.sqlite。每 UTC 月已结算估算达 60 美元时生成预警记录，含未核销预留最多 100 美元。该候选包不向外部发送预算通知。平台外用量不在此账本内，价格与真实账单须另行对照。

**暂时停在这里。** 需先批准单次付费合成试验并核实[模型与实际计价](https://developers.openai.com/api/docs/pricing)。首轮建议模型须支持 [Responses 结构化输出](https://developers.openai.com/api/docs/guides/structured-outputs)。确定固定日期快照、适用的最高输入和输出费率、日限额、项目用量归属后再继续。无需把密钥发给开发者。

费率单位为每 token 的十亿分之一美元。若官方价为每百万 token 的美元数，乘 1000 并向上取整，覆盖任何附加费。日限额同样使用十亿分之一美元，1 美元写作 1000000000。这是此次试验工具的最高可填日限额，可调低。预留额为 8192 × 输入费率 + 256 × 输出费率。仅允许合成输入，每 UTC 日最多一次，共享平台账本。请将审定值分别填入 MODEL、INPUT_RATE、OUTPUT_RATE、DAY_CAP 变量，不要将密钥设为变量。

```bash
cd /opt/mily-e041a
python3 -I -B deploy/e041/operator.py prepare "${MODEL:?}" "${INPUT_RATE:?}" "${OUTPUT_RATE:?}" "${DAY_CAP:?}"
```

prepare 不使用密钥或联网。核对 scope=synthetic_only、policyCheck=matched、模型、费率和最坏预留。switchEnabled=false 表示磁盘上没有长期启用开关。保存 trialId 为 TRIAL、digest 为 DIGEST。有效期最长 15 分钟，遇 UTC 午夜提前终止。新建计划不等于授权，重复创建也无法重置当日余额。

```bash
python3 -I -B deploy/e041/operator.py review "${TRIAL:?}"
```

**唯一付费步骤**必须由负责人在 B 本地交互终端完成。仅在明确批准后才执行下列命令，核对摘要后键入 SEND-ONCE，并在隐藏提示中输入专用 API key。拒绝未授权调用，禁止命令行带密钥、重定向或录屏。凭据通过进程管道输入，不写入配置文件。

```bash
python3 -I -B deploy/e041/operator.py send-once "${TRIAL:?}" "${DIGEST:?}"
```

无论成功失败都先核对以下结果。

```bash
python3 -I -B deploy/e041/operator.py receipt "${TRIAL:?}"
python3 -I -B deploy/e041/operator.py budget
systemctl is-active mily-platform-e025.service
```

| 状态 | 处理 |
| --- | --- |
| ranked 与 settled | 核实模型、UTC 日期、输入输出 token、amountNanoUsd 与项目用量，确认是否需要预警。仅代表合成排序成功 |
| local_only 与 settled | 确认用量已计入，结果未采纳。检查授权及响应格式 |
| held 或 pending=true | 可能已产生费用，保留最坏预留，后续调用冻结。禁止重试、删库或手工改账。先查服务商项目用量，再交给平台维护人核销 |
| not_reserved 或 cancelled | 检查该编号、授权摘要、时钟、有效期、限额与剩余预算。不可据此推断其他编号没有消费 |

无后台常驻模型服务、无自动重试。必要时停止仍在执行的临时单元 `systemctl stop mily-ai-trial.service`，然后复核预留。停止期间可能发生已发送未核销。保持原监控平台和账本不动，撤回未用审批文件，必要时在服务商处撤销本次专用项目密钥。
