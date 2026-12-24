# mily-os 邀请 Beta · 第一个产品

2026-12-23 香港时间 20:16 上线 · [上线记录](../acceptance/BETA_LIVE_2026-12-23.md) · [试接时间表](../plans/NEXT_PRODUCT_MONITORING.md) · [权限与暂停](../integration/beta/CONSOLE.md)

**现在可以下载开发包，在下一个产品的仓库生成申请。** 邀请版独立运行在 mily-os 的服务器上，接收 `test` 和 `staging`。[E052 公网入口](https://mily.midimily.com:8447/) 已提供[统一登录](../acceptance/E051_SHARED_LOGIN_2026-12-23.md)。两个实例不共用账户、产品、会话或数据。无需向产品团队提供服务器管理权限。

## 访问和下载

1. 打开 [mily-os 统一登录](https://mily.midimily.com:8447/)。若原账号登录后提示「监控服务暂不可用」，按 Command + Shift + R 强制刷新，确认页脚显示 [e052](../acceptance/E052_ORIGINAL_LOGIN_2026-12-23.md)。原平台账号仍进入原平台。使用管理账号前请退出原会话或使用独立窗口。日常登录无需 SSH。
2. 用 `manager` 登录。初始材料分别保存在维护 Mac 的 `.local/beta-invite/manager.txt`、`developer.txt`、`reviewer.txt`，每份首行为账号，次行为临时密码。首次使用请在右上角修改密码，保管好新密码并销毁对应的旧材料。请勿把这些文件、维护连接、发送器或邀请签名材料交给智能体。各角色须分开保管。
3. 空实例首页点击「下载智能体开发包」。有产品后也可从账号菜单下载。这个 ZIP 仅含离线工具、示例和说明。核对 [交付摘要](../acceptance/BETA_LIVE_2026-12-23.md) 后解压，交给产品仓库的智能体。受邀后提供给运行维护人的完整套件另行验签。
4. 浏览结束请退出账号。受控维护可另用 [私有连接脚本](../../scripts/release/beta/Open-mily-os.command)。网页统一登录不改变主机或业务上报地址，不要将 SSH 管理权限发给产品方。

## 给下一个产品的智能体

> 先读解压包中的 README.md 和 mily-monitoring-onboard/SKILL.md。按当前产品的实际标识和测试环境，在获准的新目录准备 mily-os 接入。确定哪些异步汇总能证明成功、失败或未知，列明来源、计数单位、去重、周期和缺口。根据证据生成主机、业务或组合适配及合成测试。不要把投递示例当成业务事实。禁止读取凭据、生产日志和业务明细，禁止联网、安装服务或发送数据。执行离线测试与校验，生成 mily-request.json，附上改动、每日点数和停用步骤。

产品方需要 Node.js 22.22 或 24.19，无须安装 npm 依赖。在解压目录选择 `host`、`business` 或 `both`。下方产品名仅示例。若只做主机，无需更改业务逻辑。

```bash
node sdk/cli.mjs init both sample-product test ../monitoring
# 先替换示例定义、负责人、合成样本和适配测试
(cd ../monitoring && node --test && node verify.mjs)
node handoff.mjs ../monitoring ../mily-request.json
```

申请只包含范围、安装声明及适用的清单与合成样本。提交前检查内容。`reported:false` 表示未实际发报。没有可靠业务来源时可仅提交主机申请，首次登记前决定是否预留业务复核账号。

## 维护人接收申请

**先离线复核。** 在 mily-os 仓库用 `pnpm --silent beta:request 申请文件路径` 校验。核对产品、环境、主机标识、声明负责人、指标来源、频率、序列、每日预算和文件摘要。核对口径及申请人身份，确认操作者、产品提交人、独立审批人、停采联系人和测试通道。智能体不能指定平台账号或批准额度。确认前不会连接服务器、产生凭据或开始授权计时。

**登记和预签会修改邀请实例。** 首个团队正式获准且已能在当天试报时，维护人打开 [Connect-mily-os.command](../../scripts/release/beta/Connect-mily-os.command)，在另一终端于仓库根目录执行下列命令。将两个参数替换成实际路径和刚复核的申请文件 SHA-256，不能使用清单摘要。按终端提示输入产品、环境和模式。此操作不在智能体开发包内。

```bash
node scripts/release/beta/prepare.mjs 申请文件路径 已复核的申请文件摘要
```

- 向导限首次登记这组人员的一个范围，防止把其他团队的读权分配给相同账号。后续产品先安排独立人员与授权。主机单路申请只登记提交人，不预置审批人。若需先装主机再开业务，先准备组合申请，暂缓业务发放或使用[分步手册](../integration/beta/OPERATOR.md)指定两名查看账号。
- 业务模式按清单计算精确预算。签名材料仅在获准操作时经加密维护连接交给专用进程，在服务器临时内存文件系统使用，正常或异常退出时清理。维护人须保管 Mac 上的邀请私钥。预签起算 24 小时。**主机单独授权**，完成登记后暂不交付凭据，直至核对主机与停采安排。
- 向导按顺序登记、授予管理权、预检并预签业务、签发主机凭据。中断时可能已部分生效。凭据保存在服务器 `/srv/mily-beta/operator/first-product/`，不进入网页或聊天。中断后核对已完成步骤、状态与审计，勿删除目录重跑。维护连接可在操作结束后按 Ctrl+C 关闭。
- 维护人在服务器以 `mily-beta` 身份执行已有 [操作员命令](../integration/beta/OPERATOR.md)。使用 `/opt/mily-os/e025/bin/node` 和 `/opt/mily-os/beta-invite/maintenance/scripts/beta/operator.mjs`，实例为 `/srv/mily-beta/data/instance`。网页服务不可读取维护目录。使用专门的只转发通道或获准的本机测试进程接入，请勿给产品主机复制 SSH 管理密码。异机试报前需为该主机安排受限通道。浏览器访问成功不代表异机发报通道已建立。

## 站内发放和首报

1. `manager` 刷新「平台管理 → 产品接入管理」，核对「待发放」的来源、有效期、清单摘要和配额，确认发放。仅主机无需业务邀请。
2. `developer` 在[开发者接入](../integration/beta/INVITATION.md)选择指标并提交。`reviewer` 在管理页复核后批准或拒绝。变更和回退也须复核。分开登录时先退出上一账号。
3. 维护人按[接入工具手册](../integration/beta/KIT.md)核对签名、安装与测试通道，安全交付各自的写入凭据和公开证书。用产品自己的测试汇总验证序号、回执和读回。勿重放固定时间样例。
4. `manager` 可分别暂停或恢复主机、业务或全部接收，按安装撤权、撤回邀请并核对审计。异常时先停受影响通道，保留未确认队列。仅需延期时在到期前办理[续期](../integration/beta/RENEWAL.md)。

## 运行与退出

独立单元 `mily-beta.service` 只监听回环 HTTPS 18447 和身份内核 13011，应用在 `/opt/mily-os/beta-invite`，状态保存在 `/srv/mily-beta/data`，依赖 E025 提供的两个固定版本运行时。只读核对可用 `systemctl status mily-beta.service`。若经批准需撤下这次独立发布，仅停用该单元并保留状态与凭据以供复核，保留原生产监控。若需同时撤下统一登录，按 [E052 的回退说明](../acceptance/E052_ORIGINAL_LOGIN_2026-12-23.md)另行处理。首次安装器拒绝覆盖已有实例。

本轮完整签名套件于 2027-01-22 20:14 香港时间到期，新预签须保留至少完整的 24 小时有效期。应提前换发套件。服务器专用 HTTPS 证书于 2027-06-21 20:16 到期，换证时同步更新公网入口的证书信任及维护 Mac 的公开证书和浏览器配置。无自动续期承诺。
