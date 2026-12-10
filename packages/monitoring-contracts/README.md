# monitoring-contracts

无运行时依赖的共享类型与待评审v1线协议，服务实现尚未建立。

- `src/index.ts`：领域状态、时间与证据、上报批次及结构化回执。
- `schema/ingest-batch.v1.json`：JSON Schema 2020-12，kind与payload严格匹配、额外字段拒收、每批1–200条。
- `tests/contracts.test.mjs`位于仓库根目录，验证协议边界；用 `pnpm check` 运行。

时间均为UTC epoch毫秒。批次不接收business_id/environment_id，未来服务从已认证安装解析；schema本身不校验凭据、resource_id范围、256KiB大小、事件去重或事务持久化。这里不是HTTP接收服务。

变更类型时同步修改schema和正反样例；破坏兼容性需新schema版本与兼容说明，不能悄悄改变已安装工具的语义。
