# P0 HTTPS 监控浏览器入口

2026-12-10，工程切片 E008。接通真实工作台登录与独立监控页面；P0-02／06 仍为 `in_progress`。结果见[验收记录](../acceptance/P0_BROWSER_MONITOR_2026-12-10.md)，阶段以[进度台账](../progress/README.md)为准。

同日 E009 已补齐[工作台凭据关联退出](LINKED_LOGOUT.md)，并迁移监控 SQLite 至 v3。下文保留 E008 的实现边界，当前退出和迁移行为以 E009 为准；同名复现命令现在执行扩展后的用例。

## 运行结构

新增 [p0/browser](../../p0/browser/server.mjs) 是独立 Node HTTPS 适配进程，复用 E007 的真实工作台产物，没有改动上游补丁。浏览器在同一 HTTPS 源访问工作台和 `/monitor/`；适配进程只代理固定回环地址的 workerd 页面、受保护 WebSocket 和退出接口。监控页面及 API 由适配进程直接处理，连接独立监控核心。

1. 用户在原工作台页面完成真实密码登录，再访问 `/monitor/`，点击“使用工作台身份登录监控”。本切片没有向原工作台菜单添加入口。
2. 页面以现有工作台凭据发起同源 POST。适配进程调用私有核心的换票与一次性兑换接口；主体来自真实 `authenticate().whoami()`，客户端不能指定用户、角色或业务范围。
3. 监控 token 只通过 `__Host-mily_monitor` Cookie 设置，带 `Path=/; Secure; HttpOnly; SameSite=Strict`，最长 8 小时。响应正文、页面脚本及浏览器存储不接收监控 token。
4. 页面通过 Cookie 查询监控身份和授权业务。新增私有 `GET /monitor/v1/auth/session` 在事务中重新核验会话并写审计，仅返回主体和到期时间；业务查询仍逐次核验当前业务／环境授权并审计。
5. workerd 停机时，已有监控会话和监控页面仍可访问；新工作台身份交换失败。监控核心停机时返回不可用，页面不展示缓存业务资料或虚构健康结果。

监控适配入口只读业务资料；登录／退出属于身份生命周期。没有 Agent 工具、生产操作、监控样本、事件或通知。两个基础包不增加运行时依赖。

## 浏览器边界与退出

- HTTPS 监听 `127.0.0.1` 随机端口，固定 Host；API 要求 `Sec-Fetch-Site: same-origin`、`X-Mily-Request: monitor`，POST 还要求 Origin 严格匹配。没有 CORS 放行。拒绝正文、query、重复会话 Cookie 和读接口 bearer。
- 工作台代理剥离 Cookie，不向 workerd 传递监控凭据。WebSocket 只接受同源 `/api`，沿用已有逐帧鉴权；私有身份端口和撤权控制入口不对浏览器代理。
- 每次核心调用有 4.5 秒超时和 64 KiB 响应上限，不接受请求决定服务目的地址。页面有独立 CSP、禁止被嵌入、无 referrer；响应不缓存。
- 有效监控 Cookie 不允许被新登录静默覆盖，返回 409；页面展示监控核心确认的身份，不拿 localStorage 用户名当作监控身份。
- “退出当前监控会话”先在服务端撤销，再清 Cookie；其他独立会话保留。服务不可用时返回 503，不发送清 Cookie 指令。若回执丢失，重试时会话已失效可再次确认。
- 退出未确认时，当前标签页在 sessionStorage 只保存一个待重试标记，并隐藏业务资料；刷新后仍可重试。关闭标签页不保证后台完成退出。工作台凭据仍采用原 localStorage 机制，本切片未将其迁移为 HttpOnly。

## 复现

先按[工作台退出说明](SERVER_LOGOUT.md)准备 E005 fixture 与 E007 构建产物。运行器校验基线及补丁散列，修改补丁后必须先重建。已存在且散列一致的 E007 构建可以复用。

```bash
pnpm p0:monitor --local
pnpm p0:monitor:browser
colima start mily-os-p0 --mount none --activate=false --ssh-config=false --template=false
pnpm p0:monitor --docker
colima stop mily-os-p0
pnpm check
pnpm upstream:check
pnpm readiness --strict
```

每次创建新的 `.local/p0/workshop-*` 实验目录。HTTPS 证书／私钥在实验运行时临时生成，私钥继承 0600 权限；不写入仓库、镜像或系统信任库。Node 测试信任该次证书并验证回环 IP，Chrome 仅允许该次证书的 SPKI；未使用全局跳过 TLS 验证选项。浏览器使用系统 Chrome 的临时上下文；运行结束关闭服务与上下文。Linux 运行相同服务端用例，尚未运行 Linux 浏览器。

## 仍待完成

工作台退出和监控退出仍独立，已用实际调用验证并在页面提示；统一退出、全设备退出入口及签票在途／多标签页登录退出竞态仍待设计。已有本地业务副本不会被服务端撤权擦除。

TLS 是本机实验配置，不包含公网证书、域名、受信任反向代理、HSTS／CSP 对整个工作台的部署策略、限流与压力验证。监控页面是 P0 验证入口，尚非正式 P1 中文产品。Workspace 业务／环境绑定、其他认证渠道、密钥轮换、Code Mode、假模型和回滚均未因此完成。
