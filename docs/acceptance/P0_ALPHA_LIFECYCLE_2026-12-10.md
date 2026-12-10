# E018 · alpha 启动与兼容回退验证

日期：2026-12-10（Asia/Hong_Kong）。目标 `0.1.0-alpha.1`，实际开发制品 `alpha-dev-1796898371469`，profile `alpha-monitor-only-v1`。本记录固定 E018 历史结果，E019 已新增主机接收且采用不同 profile，不能将本记录当作最新源码验证。

## 版本、环境与结果

固定 cloudflare-os `2b51c1983aec2d6cf31822b8d540130f38c9aaf3`；新增身份专用入口，以真实 UserDurableObject 初始化／登录／撤权。backend 类型与 dry-run 构建通过。Node 24.19.0、workerd 2026-11-23；独立 Colima Linux arm64／Debian 12 用户态容器与 macOS arm64／真实 Chrome。VM 4 CPU／8 GiB，容器 2 CPU／2 GiB；不等于入门 VPS 验收。

| 检查 | 结果 | 本地证据 |
| --- | --- | --- |
| Linux 服务端 | 16/16 | `.local/p0/alpha-run-HG4jiT/driver-result.json` |
| macOS＋Chrome | 19/19，含 3 项浏览器 | `.local/p0/alpha-run-S88hac/driver-result.json` |
| 基础检查 | 111/111，零失败／跳过 | `.local/p0/alpha-lifecycle-checks-DjwiHn/foundation.log` |
| 上游只读检查 | 通过，SHA／15 文件／干净基线 | 同目录 `upstream.log` |
| readiness strict | 实际退出 2，条件未齐 | 同目录 `readiness.log` |

脱敏制品、源码、补丁散列和完整检查名称见[机器证据](p0-alpha-lifecycle-2026-12-10.json)。实现与命令见[生命周期说明](../p0/ALPHA_LIFECYCLE.md)。

## 验证内容与局限

通过新目录内部账户初始化、登录／退出、TLS／CSRF、完整 RPC／注册／分享／Workspace／模型／Code Mode 双边界拒绝、活动锁、监管器强停清理、重启、停机快照、干净目录恢复、兼容候选切换、撤权后回退不恢复权限、未知 schema 和损坏制品拒绝、签名全设备退出、重试幂等及登录限流。浏览器检查凭据不入 localStorage、过期未知、身份暂停仍可读、跨标签退出后迟到响应不重绘；全页截图已核对。

兼容候选是相同源码不同标识，没有上一份已发布 alpha；因此未证明旧发布代码或 schema 降级。未实现生产 systemd／TLS 轮换／签名安装包、低配／24 小时／RPO-RTO 验收。该切片仅合成监控数据，无真实业务、通知或模型调用。

调试失败先修正运行参数、embed 相对路径、测试 TLS Host 断言、Docker 文件清单、Playwright CommonJS 导入，再以最终制品完整重跑；没有跳过失败用例。E019 当前状态另见[真实主机采集验收](P0_HOST_COLLECTION_2026-12-10.md)。全部正式阶段保持未通过。
