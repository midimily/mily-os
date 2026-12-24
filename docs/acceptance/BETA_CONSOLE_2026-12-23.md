# mily-os Beta · 产品接入管理工作台验证

2026-12-23 · 香港时间 · [工作台手册](../integration/beta/CONSOLE.md) · [下一产品排期](../plans/NEXT_PRODUCT_MONITORING.md)

**本机合成试接通过。正式 Beta 准入待验。** 基线 `9153ca5` 加工作区修改，macOS 26.6.2 arm64、pnpm 10.30.1、Node.js 22.22.3、本机 Chrome。服务端使用 Node.js 24.19.0、workerd 2026-11-23 及回环 HTTPS。临时三账号、合成产品、独立测试密钥、`0.4.0-beta.1` 接入套件。脚本执行，待维护人复核。

| 对象 | SHA-256 |
| --- | --- |
| 加入演示命令后的 Chrome 复验 `beta-test-1797993458357` 的 release.json | `fccb16cbf8acd22d89aa3ac09cee73d2bf4ba93a58bc4c4225cf6dc8a9a70720` |
| Chrome 工作台构建 `beta-test-1797993114384` 的 release.json | `949b7b438cf42ef2948730b86542569af603228fb639ea681fc757014d69cb4a` |
| 接口复测构建 `beta-test-1797993127787` 的 release.json | `90e04a08861d5f69cde86fd9df7379213b35b43a4382110ce77fd2bdf99eb520` |
| [工作台界面](../../p0/beta/intake-panel.js) | `19f39bde64c2a0cb466978fa1add0a3b9e600d2cf433e521ca4c0747aaa0a821` |
| [管理接口](../../p0/beta/management.mjs) | `187675b7ec912e5dfa731fc89e284e977d1febc2093c67a2ba72f716089fec82` |
| [验收脚本](../../scripts/beta/invitation-check.mjs) | `b05d1741460d1b9b50b8ba6b0fbb691c1c184fb2aec82168c65c049da11c1b90` |

## 复验结果

- `pnpm --silent beta:console:check --browser` 通过 25 组。操作员无监控查看权，可取消确认并重新发放。产品提交人看不到管理入口。独立审批人可批准和拒绝，不显示接收控制。Chrome 检查 1440、1024、390、320 像素宽度，管理页面无横向溢出。
- 预签期间未开放开发者入口。发放后完成工具验签、主机首报、业务审批、增删和新版本回退。此段另一产品有 15 个连续回执，服务端读回一致，首次记录观察 7.769 秒，加入演示入口后复验观察 7.746 秒，平台制品未改变。该短窗不能说明全天稳定性。
- 重启后网页暂停全部接收，主机写入和业务计划读取均被拒绝。恢复后重发主机原包得到 `duplicate`，业务计划一致。审计能区分操作员、提交人、审批人和本地维护人。撤回后开发者界面清空，业务拒收，主机仍有 5 个检查项。撤销主机凭据后旧请求返回 401。管理授权收回后旧会话看不到范围，管理写入返回 404。
- `pnpm --silent beta:console:check` 独立通过 14 组。另见[角色和邀请测试](../../tests/beta-invitation.test.mjs)、[暂停审计测试](../../tests/beta-intake.test.mjs)及[直接安装测试](../../tests/beta-onboarding.test.mjs)，覆盖取消预签、篡改工具包、过期、越权、提交途中撤权、重新授权后旧请求、审计失败回滚、错误安装和直接安装凭据撤销。
- 开发过程中另跑 `beta:invite:check --browser`、`beta:coexistence`、`beta:kit:check` 与 `beta:check` 均成功。共存复验包含 5,121 条主机样本、9 个归档块、同兼容标识切换和一次性冷恢复。上述复验使用分开的临时实例。
- `pnpm --silent beta:console:demo --smoke` 在 `beta-test-1797993342045` 用无头 Chrome 核对演示的三个独立登录上下文、发放前不可见、发放后提交和审批入口分别可见。未计时验证 30 分钟自动关闭。
- `pnpm check` 通过 562 项，失败、取消、跳过和待办均为 0。`pnpm upstream:check` 核对上游 15 个文件及干净检出，未据此推断上游运行时状态。

## 适用范围与限制

- 仅支持新建 `betaTest.console=1` 的本机测试实例。旧数据目录、旧备份不得直接切换到新存储契约。预签和交付密钥仍在本地，已下载的文件无法远程收回。网页最近 50 条审计按范围展示。暂停与恢复的审计和状态共用数据库事务。邀请文件改名、主机库、业务库与身份库跨存储，尚未证明进程异常中止时的原子性，超时后要复查实际状态和审计。
- 当前工作台未部署至生产，未联系真实产品、发信、调用模型或执行生产演练。早先[Linux 全天观察](BETA_OBSERVATION_2026-12-23.md)使用 `beta-test-1797990299747`，与工作台构建不同。12 月 23 日 10:27:02 的快照确认主机和任务各 43/1,440 轮，比例 3/96 窗口，均准时，容器仍运行。
- `pnpm readiness --strict` 和 `pnpm beta:readiness --strict` 返回 2。P0 仍有 8 项未通过，目标 SSD 容量及独立失联检测待确认。平台、标准、上报端版本与双方确认仍缺，未变更阶段记录。
