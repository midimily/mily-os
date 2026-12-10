# P0 私有工作台入口

日期：2026-12-09。对应 P0-02／06，保持进行中。部署级关闭策略叠加在[撤权补丁](SESSION_REVOCATION.md)上，原始上游及 E005 的复现入口保留。结果见[本轮验收记录](../acceptance/P0_ACCESS_2026-12-09.md)。后续 E007 已补齐[工作台单会话服务端退出](SERVER_LOGOUT.md)；本页的本地退出限制属于 E006 产物，原复现入口继续保留。

## 实现与借鉴

| 上游模块 | 本轮改动 |
| --- | --- |
| `admin-config.ts:readAdminConfig` | 沿用管理员配置读取，将注册、用户搜索、快照分享的有效值封顶为 false；存储中的 true 不能覆盖部署策略 |
| `overseer.ts:open` | 未建立业务绑定前只允许 Workspace 所有者打开；旧协作授权和旧分享链接同样拒绝 |
| Overseer 分享方法 | 禁止新增协作者、创建／轮换链接、修改默认链接；保留所有者查看及撤销入口 |
| Blueprint 读取与发布 | 关闭公共元数据、下载、截图，以及导入／新建／更新／重试发布；内部只允许构建清单中的三个内置模板 |
| `LoginPage.tsx` | 依据服务端有效配置隐藏创建账户链接；直接 `/signup` 沿用原关闭提示 |
| `useAuth.ts` | 保留 RPC 流水线，等待 `whoami()` 成功才将界面标记为登录；鉴权失败或连接失效时清理当前浏览器凭据、释放引用并显示失败；代次检查防止旧响应覆盖新登录或退出 |

源码位于 [closed-access.patch](../../p0/upstream-access/closed-access.patch)、[access-policy.ts](../../p0/upstream-access/access-policy.ts)；测试位于 [access](../../p0/access/check.mjs) 和 [useAuth.access.test.tsx](../../p0/upstream-access/useAuth.access.test.tsx)。沿用上游前端规范，没有增加运行时框架或改动两个纯监控基础包。

关闭版没有环境变量、管理员开关或测试参数可重新开放上述路径。它是本轮 P0 的固定裁剪策略，后续只有在业务授权契约验证后才调整源码。管理员页面仍保留原上游存储值和开关，可能显示 true；真正执行的是服务端封顶后的值，正式产品需要把有效策略显示清楚。

现存协作者曾经收到的列表条目、标题或本地副本不会被删除。此补丁禁止继续打开 Workspace 和新增分享，不能撤回已经披露的数据；它也不把所有者身份当作业务范围权限。

## 构建与运行

先完成原上游依赖及 E005 构建，见[撤权复现](SESSION_REVOCATION.md)。然后运行：

```bash
pnpm p0:access:build
pnpm p0:access --local
pnpm p0:access:browser
colima start mily-os-p0 --mount none --activate=false --ssh-config=false --template=false
pnpm p0:access --docker
colima stop mily-os-p0
pnpm check
pnpm upstream:check
pnpm readiness --strict
```

构建在全新独立 Git 副本中按顺序应用撤权补丁和关闭策略，保留固定 SHA、历史及 Apache-2.0 许可。后端、前端分别类型检查，运行鉴权回归后生成真实 Worker bundle 与前端资源。独立副本禁止 pnpm 自动重装共享依赖；安装路径警告保留，失败步骤不忽略。

浏览器命令使用固定上游已安装的 Playwright 和本机 Google Chrome，创建临时隔离上下文；不下载浏览器、不使用用户资料、不访问生产。HTTP 请求仅允许本次回环地址，workerd 外连拒绝。Linux 命令只执行服务端集成，不把 macOS 浏览器检查计为 Linux 浏览器证据。

每次在新的 `.local/p0/workshop-*` 目录运行，先启动 E005 产物创建合成用户、旧链接／协作授权和上传的 Blueprint，关闭后以相同持久目录启动关闭版。`fixture-bundle` 和 `fixture.capnp` **仅用于测试前置条件，不是部署配置**；关闭版内核没有创建管理员或用户的旁路。正式账户预置、邀请与首位管理员流程仍待实现。

测试用管理员、密码和签名密钥均属合成环境，密钥在运行时生成，容器镜像不包含它们。Docker 使用专用 VM、无网络、只读根、非 root、无额外权限、无宿主挂载及无端口发布；结束清理容器。

## 尚未完成

- 工作台浏览器登录已推进；浏览器到独立监控页面的登录交换、HttpOnly 会话、TLS／CSRF、服务端业务绑定尚未实现。原监控 API 仍拒绝浏览器 Origin／Cookie。
- 上游“Sign out”只删除本机浏览器 token；已复制的 token 在服务端仍有效，只有现有签名撤权／停用链路会使其失效。产品级单会话退出和“退出所有设备”需继续编码。
- 连接失效采取拒绝访问并清理本地凭据，短暂网络故障也可能要求重新登录；尚未设计生产级恢复体验。
- 分享按钮和管理员页面尚未全面裁剪；服务端拒绝并不代表完整产品界面已完成。
- 合成业务查询没有健康样本、生产数据或模型调用。其他认证渠道、持续流及并发、安全部署、备份回滚仍按原 P0 缺口推进。

不能回退到忽略停用状态、恢复开放注册／分享的旧内核来处理启动失败；应停止入口并使用已验证且保留约束的版本。
