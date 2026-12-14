# E021 · amd64 VPS 离线安装测试操作手册

版本 `0.1.0-alpha.1-test.e021`，目标 `0.1.0-alpha.1`。日期 2026-12-10，Asia/Hong_Kong。

2026-12-11 更新：后续已选择[预编译包部署](PREBUILT_PLATFORM_DEPLOYMENT.md)。本页命令仍对应 E021，其平台预检要求总内存至少 1024 MiB；用户 954 MiB 主机不能直接套用。本页不代表新的低内存包已交付或准入已调整。

本包供指定测试 VPS 验证安装与采集。B 为 Debian 12 amd64，A 为 Debian 13 amd64（vite-ai.com 所在腾讯云轻量主机）。尚缺事件、主备通知、独立失联检测、生产保留／轮换、真实任务生产者和低配长期验收，不能当作完整 alpha 监控服务。本手册不代表已经操作这两台 VPS。

## 1. 文件与信任

交付目录含 B `mily-os-platform_0.1.0-alpha.1-test.e021_linux_amd64.tar.gz`、A `mily-os-vite-agent_0.1.0-alpha.1-test.e021_linux_amd64.tar.gz`、各自 `.sig`、`test-signing-public.pem`、`SHA256SUMS` 和 `release-index.json`。具体构建号与归档 hash 以同轮验收记录为准。签名私钥留在开发机忽略目录，不随包提供。这是本地测试签名身份，未建立正式发布密钥管理。

经已确认的运维通道分别传输归档、签名与公钥，先独立核对交付记录中的公钥 DER SHA256 指纹。以下命令在 Linux VPS 执行，`PACKAGE` 选择本机角色的完整文件名。不要以同一传输目录中的文本作为唯一信任来源。

```bash
openssl pkey -pubin -in test-signing-public.pem -outform DER | sha256sum
PACKAGE=mily-os-platform_0.1.0-alpha.1-test.e021_linux_amd64.tar.gz
openssl pkeyutl -verify -pubin -inkey test-signing-public.pem -rawin -in "$PACKAGE" -sigfile "$PACKAGE.sig"
sha256sum --strict -c SHA256SUMS --ignore-missing
# 只有签名与预期指纹都匹配后才解压；在空的暂存目录中执行。
tar -xzf "$PACKAGE"
```

A 将 PACKAGE 换为 `mily-os-vite-agent_0.1.0-alpha.1-test.e021_linux_amd64.tar.gz`。两个包自带 Linux x64 Node 24.19.0；B 另含 workerd 2026-11-23。不需要 Node/npm/pnpm 源码构建或下载运行依赖。Debian 必须具备 glibc、libstdc++6、CA 证书、OpenSSL 3、tar/coreutils 和 systemd；这些属于宿主依赖，不随包安装。包内保存运行时许可证、上游许可、来源 hash 和保守的构建依赖清单；完整运行时 SBOM 与许可证分发审计尚待正式发布。

## 2. 宿主准备与目录

先记录 `cat /etc/os-release`、`uname -m`、CPU／内存／磁盘规格及现有业务负载。两包仅接受 x86_64；B 仅 Debian 12，A 仅 Debian 13。预检要求至少 1 GiB 可用空间，B 宿主内存至少 1 GiB、A 至少 256 MiB；这是安装检查下限，不是已经测出的安全容量。升级和备份另需保留多个版本及状态的空间。

操作者为每机新建专用非 root 用户和独立父目录。以下以 B 为例，A 使用 `mily-collector`。确认名称与目录不存在再创建；不复用业务账号、目录或服务。

```bash
sudo useradd --system --user-group --home-dir /srv/mily-platform --shell /usr/sbin/nologin mily-platform
sudo install -d -m 0700 -o mily-platform -g mily-platform /srv/mily-platform
```

将已校验的暂存目录和公钥交由专用用户读取，输入材料放在该用户可读的私有目录，路径只用字母、数字、`_ . / -`，不能有空格或软链接。以下命令中的 `/srv/mily-input` 是现场准备的新私有输入目录示意，不是自动创建的位置。归档内部没有初始账号、令牌、业务数据或测试 fixture。

```bash
sudo -u mily-platform /absolute/extracted/package/install.sh /srv/mily-platform/current /absolute/trusted/test-signing-public.pem
sudo -u mily-platform /srv/mily-platform/current/milyctl preflight
```

A 相应替换用户与前缀为 `/srv/mily-collector/current`。安装器拒绝 root、错误 OS／架构、签名或 hash 不符、软链接及已有目标。新目录内部版本只读，配置／状态由专用用户持有。初始化失败保留现场供诊断，不自动删除或覆盖；排除原因后使用新的安装前缀。

## 3. B 平台初始化

以下 `B=/srv/mily-platform/current/milyctl`。所有管理命令以 `sudo -u mily-platform` 执行。先复制包内 `examples/site.json`，填写真实 HTTPS origin、非特权外部端口（示例 8443）和只在 loopback 使用的 kernelPort（示例 3011）。输入 TLS 证书须在有效期内、匹配 origin 主机名且私钥匹配。私钥、账户登记文件权限 0600，属专用用户。

```bash
B=/srv/mily-platform/current/milyctl
sudo -u mily-platform "$B" enrollment operator vite-ai test /srv/mily-input/enrollment.json
# 在终端交互设置 12 字符以上密码；不通过命令行或环境变量传密码。
sudo -u mily-platform "$B" init-platform /srv/mily-input/site.json /srv/mily-input/enrollment.json /srv/mily-input/tls-key.pem /srv/mily-input/tls-cert.pem
sudo -u mily-platform "$B" install-collector /srv/mily-input/installation.json /srv/mily-input/installation-token.txt
```

`installation.json` 参考包内模板：`id= viteai-test`、`businessId= vite-ai`、`environment= test` 必须匹配账户业务授权；`ttlMs=180000`。令牌仅写入新的 0600 文件，不打印。通过已批准的保密传输渠道送 A，不能贴入聊天、普通日志或工单。`configure-application` 使用 `examples/application/application-plan.example.json`，实际 installationId、服务名、healthProfile 与任务键需同 A 一致；B 服务停止时设置，未确认来源可先只测主机。

B 仅允许 A 与测试操作人员的源 IP 访问 HTTPS 端口；不开放 kernelPort。防火墙、安全组、DNS 与证书由操作者按实际环境配置，本工具不修改。独立监控页面位于 `/`，登录后业务页面按服务端授权读取；AI、Code Mode、工作台、注册和分享关闭。

## 4. A 只读采集初始化

以下命令以 `mily-collector` 用户执行。编辑包内 `examples/collector.json`，填写 B 的 HTTPS `/collector/v1/host`、输入令牌绝对路径；公有可信证书用 `caFile:null`，内部 CA 则填绝对 PEM 路径，禁止关闭 TLS 验证。令牌权限 0600。安装器将令牌／CA 复制到自身私有配置目录，stateDirectory 固定为安装前缀下 data。

```bash
A=/srv/mily-collector/current/milyctl
sudo -u mily-collector "$A" init-collector /srv/mily-input/collector.json
sudo -u mily-collector "$A" once
sudo -u mily-collector "$A" diagnose
```

`once` 退出 0 表示该采集循环已完成，不等于上报成功；必须查看 `acknowledged`／`reportsAcknowledged` 与队列计数，再核对 B 的新鲜数据。网络失败仍持久排队；400/401/403/409 暂停发送并保留队列。`diagnose` 的 `liveHealth:not_checked` 不会伪装健康，不能替代真实端到端验收。

应用采集参考 `examples/application/collector-application.example.json`，按已经确认的单元、loopback 端口和摘要路径配置。固定 systemctl show 仅查询状态；采集用户不授予 sudo、服务控制、Docker socket 或数据库管理员权限。摘要由业务异步生产为可读 JSON；未知／过期／缺权限保持未知。当前业务生产者未交付，不能用示例文件冒充真实任务。应用 ready 不能代替 MySQL 实例探针。

## 5. 安装 systemd 服务与现场验证

工具只生成文件。以下为 B 示例，A 将用户／前缀和单元名改为 `mily-collector`。先确认 `/etc/systemd/system/mily-platform-test.service` 不存在，不覆盖任何现有服务。

```bash
sudo -u mily-platform "$B" unit /srv/mily-platform/mily-platform-test.service
sudo systemd-analyze verify /srv/mily-platform/mily-platform-test.service
sudo test ! -e /etc/systemd/system/mily-platform-test.service
# 上一步成功后再执行，不覆盖现有文件：
sudo cp --no-clobber /srv/mily-platform/mily-platform-test.service /etc/systemd/system/mily-platform-test.service
sudo chmod 0644 /etc/systemd/system/mily-platform-test.service
sudo systemctl daemon-reload
sudo systemctl enable --now mily-platform-test.service
sudo systemctl status mily-platform-test.service --no-pager
sudo journalctl -u mily-platform-test.service -n 80 --no-pager
```

单元为非 root、无 capabilities、只读系统及家目录，写目录仅 B instance／A data。B 暂设 MemoryMax=768M、CPUQuota=100%、TasksMax=128；A 为 128M／10%／32。这些是待实测的配置，不能宣称已满足入门 VPS 总资源预算。采集 root statfs 的指标不代表所有挂载点，/proc 不代表容器专属资源。

按顺序现场留证：安装预检 → B 登录／跨业务拒绝 → A 一次采集与 B 对应新鲜样本 → 配置真实应用来源后核对服务／ready／任务各项 → 正常停止重启后状态仍在 → 经批准再做主机重启自启、网络异常／权限失败与预算观测 → 24 小时稳定性。不要在未授权情况下停止微搭AI或注入故障。日志先脱敏，证据注明本机原生 amd64、系统版本、构建号、资源和未测项。仓库中的本机 QEMU amd64 结果不替代这些步骤。

## 6. 备份、恢复与兼容切换

变更前先停止自身 systemd 单元；保持微搭AI服务运行。备份路径必须是新目录，建议位于安装前缀 backups。备份包含 TLS 私钥、令牌、账户和业务状态，权限保持私有并用批准的加密存储保存。快照不能冒充可随意分享的诊断包。

```bash
sudo systemctl stop mily-platform-test.service
sudo -u mily-platform "$B" backup /srv/mily-platform/current/backups/before-change
# 已完成外层签名验证并解压的同 schema、同运行时候选包：
sudo -u mily-platform "$B" switch /absolute/new-package /srv/mily-platform/current/backups/before-switch
sudo -u mily-platform "$B" diagnose
sudo systemctl start mily-platform-test.service
```

回退使用 `milyctl rollback <原 kit.json 中 releaseId> <新的备份目录>`。代码切换保留当前数据库、撤权及 A 队列，不恢复旧快照；跨 schema／运行时升级明确拒绝。测试只使用同内容重新标识的候选版本，尚无旧正式发布版本迁移证据。失败会保留未激活候选目录和部分备份，不能当作切换成功；诊断确认指针，必要时对已安装候选用 rollback，绝不手工改 current.json。不要删除初始版本目录，它仍承担受信任启动工具职责。

灾难恢复：在同角色 Debian 机器，以同用户权限安装到全新前缀后执行 `新前缀/milyctl restore /absolute/backup`，然后生成新单元。B 的 Node/workerd 路径、A 的令牌／CA／队列路径重写到新前缀；原端口、域名与应用摘要路径仍须人工核对。不能同时启动使用同凭据和同队列 stream 的原件与恢复件。恢复包含旧凭据和撤权状态，生产接入前必须制定重新签发／撤销计划；本版尚无一键轮换。

## 7. 停采与卸载保留

先在 B 执行 `milyctl revoke-collector viteai-test` 撤销安装令牌，再停止 A 自身单元。令牌撤销不可用重启复活；重新接入用新安装身份及新队列。对自身服务执行 stop、disable，随后以专用用户运行 `milyctl retire`，run／once 将拒绝执行。需要时先 backup。

确认路径和归属后，操作者可移走自己安装的 `/etc/systemd/system/mily-collector-test.service` 并 daemon-reload；B 同理。工具不自动删除配置、队列、数据库、用户、业务文件或任意服务。此版“卸载”为停用并保留数据，彻底清理需要另行确定保留策略。

## 8. 开发复现与限制

源码入口 `deploy/test-kit/`，构建 `pnpm release:test:build`，隔离验证 `pnpm release:test:check`。构建依赖固定 E020 alpha 制品及与源码一致的 hash、固定 npm runtime 归档和许可证；来源清单写入包内 provenance.json。`.local/test-kits.json` 指向本地构建，`artifacts/`、运行数据和私钥不提交。

正式发布仍需完整 SBOM／许可审核、稳定签名密钥管理、原生 Debian 宿主 systemd／资源实测、真实任务生产者、生产存储保留、轮换／审计、通知与独立失联。发布操作在现场操作者授权范围进行，本轮仅完成本地材料与隔离安装测试。
