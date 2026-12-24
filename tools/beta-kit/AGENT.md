# mily-os 邀请 Beta · 智能体开发包

给产品仓库的编码智能体使用。先由维护人核对 ZIP 的 SHA-256，再解压到独立目录。Node.js 22.22 或 24.19 即可。全程离线，无需填写服务器地址、密码、令牌或安装依赖。

## 给智能体的任务

> 阅读本包 `mily-monitoring-onboard/SKILL.md`。在已授权的当前产品仓库确认业务标识和测试环境。检查可证明业务终态的异步汇总来源与去重规则，在新的 monitoring 目录生成主机和业务适配代码以及合成测试。不要直接套用投递示例。没有可靠业务来源就只做主机，并列明缺口。不要查看凭据、环境文件、生产日志或业务明细，不访问线上、不发报、不安装服务。执行离线检查，生成申请文件，交付指标口径、来源、代码差异、每日点数、缺口和停用步骤。

## 开始接入

在解压目录执行。把 `sample-product` 换为产品实际标识，路径换为获准的新目录。支持 `host`、`business`、`both` 和 `test`、`staging`。技能脚本和 SDK 的 init 二选一。

```bash
node mily-monitoring-onboard/scripts/starter.mjs init both sample-product test ../monitoring
# 先按实际口径修改清单、合成样本、适配和测试
(cd ../monitoring && node --test && node verify.mjs)
node sdk/cli.mjs check ../monitoring
node handoff.mjs ../monitoring ../mily-request.json
```

- 阅读 [SDK](sdk/README.md)、[协议](standard/README.md)和[复核清单](mily-monitoring-onboard/references/review.md)。业务支持任务和窗口比例。请核对负责人、分母、超时、未知和零样本含义。
- 人工核对 `mily-request.json`，只把申请和脱敏口径交给平台维护人。申请包含产品、环境、安装声明、清单和合成样本，不含仓库代码和身份授权。不要用真实样本。
- `reported:false` 表示还未上报。平台登记后，操作员发放邀请，产品方提交，独立审批人批准。主机单独授权。维护人负责配置发送器和核对首报。生产环境不在试接范围。
