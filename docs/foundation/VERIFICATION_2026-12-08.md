# 工程基础验证记录

日期：2026-12-08，Asia/Hong_Kong。范围：P0前工程准备。执行环境：本机macOS，Node22.22.3、pnpm10.30.1。

| 检查 | 实际结果 |
| --- | --- |
| 固定依赖安装 | 安装TypeScript5.9.3、Ajv8.17.1及锁定的传递依赖；未运行依赖安装脚本 |
| `pnpm install --frozen-lockfile --ignore-scripts --offline --store-dir .pnpm-store` | 退出0；锁文件一致，本机缓存可复用；不等于全新离线机器可安装 |
| `pnpm check` | 退出0；严格类型检查、编译、22项测试全部通过，无跳过 |
| 规划与架构检查 | 41项需求、22个工作项、14个AC场景及8个V场景覆盖；文档链接及包边界检查通过 |
| `pnpm upstream:check` | 退出0；参考HEAD与15个关键文件hash一致，参考仓库干净 |
| `pnpm readiness --strict` | 预期退出2；独立子进程再次核对退出码。P0未验证，必需环境输入未提供 |
| `pnpm demo` | 退出0；合成上报批次有效，fresh为healthy，TTL到期为unknown；无外部连接 |
| 基本文本检查 | 新文件末尾换行、无尾随空格、无冲突标记 |
| CI | 已编写GitHub Actions配置，尚未推送和远端执行，不标为CI已通过 |

测试覆盖：关键／非关键失败、缺失与过期数据、时钟偏差、未来服务器接收时间、重复／外来检查、无必要覆盖、optional缺口、业务结果状态、备份与恢复独立语义、schema额外字段拒收、未完成阶段依赖和无证据通过。

上游基线为 `2b51c1983aec2d6cf31822b8d540130f38c9aaf3`，详见[校验清单](../../config/upstream-baseline.json)。本仓库当前尚无Git提交，本记录对应本次工作区交付；首次提交后应以提交SHA关联后续验证，不能伪造当前提交号。

未验证：cloudflare-os完整构建／导入、workerd独立运行与持久化、VPS B、真实微搭AI数据、鉴权/RLS、数据库、模型、通知、故障演练和生产恢复。所有P0–P6工作项仍保持未完成状态。本记录不可用作任何正式阶段的替代验收证据。
