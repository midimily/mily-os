# mily-os 开发包

支持无网络的 Node.js 22.22 和 24.19。无需安装 npm 依赖。在解压目录运行以下命令，输出路径必须不存在。`host`、`business`、`both` 分别生成主机、业务和组合草稿。测试环境可选 `test` 或 `staging`。

```bash
node cli.mjs init both demo-queue test ../monitoring
node cli.mjs check ../monitoring
cd ../monitoring
node --test
node verify.mjs
```

`node cli.mjs diff OLD_MANIFEST NEW_MANIFEST` 对照本地清单。传入更多按时间排列的版本时会逐对比较，并依据先前版本识别恢复项。文件报告不会宣称已获授权。若用作升级依据，须另行核实实际生效版本和摘要。

生成目录的 `vendor/tools/beta-kit/sdk.mjs` 导出 `hostPacket(stream,sequence,snapshot)`、`createProposal(environment,"-",manifestPath)`、`reporter(expected,proposal,active)`、`review`、`validateSample` 和 `timeline`。`expected` 含 `project_key`、`environment`、`plan_revision`、`expires_at`，过期时间为毫秒。`active` 为维护人核对过的生效计划回执。编码函数接受流、序号和 `[{id,sample}]`，返回不可变的 `body` 和 `match(ack)`。匹配失败不可出队。模拟器通过 Node 内存 SQLite 检查入库、重试和时效，不连接应用数据库。示例见生成的测试。

可交给编码智能体的任务

> 只读检查获准的源码和测试，列出业务终态、来源、单位、去重、盲区和所需权限。按选定模式在获准的新目录生成接入代码与合成测试，比较版本和采集成本。保留未知、过期、零样本的区别。不要读凭据、个人数据或生产日志，不连接平台、安装服务或发送请求。交付离线报告、代码差异和停用步骤，真实试接留给维护人。
