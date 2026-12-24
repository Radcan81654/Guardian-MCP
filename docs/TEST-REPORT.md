# Guardian v2 验收报告

候选 H：`4bfbf7f7bc0f90cb579ca4147c2a2568ae56e2873d05c401b0d4d1c2972846c8`。矩阵针对 H。G `0436b97b…` 因 FinalReviewG 发现旧格式兼容缺陷已被替代。

## 运行证据

macOS / darwin arm64，Node 24.24.0，npm 11.19.0，SQLite 内建。以下命令按顺序执行；安装在另建的空临时目录，仅复制上述输入，不复用 node_modules、dist 或测试数据库。复验时按 README 设置 Node。未使用新付费 Worker。

|代号|命令与实际结果|
|---|---|
|I|`npm ci --ignore-scripts --no-audit --no-fund` 退出 0，100 包|
|R|`npm run check` 退出 0：53 pass，0 fail/cancelled/skipped/todo。工作目录和干净目录均通过|
|C|`node dist/tests/candidate.js` 两次退出 0，42 文件、同一摘要|
|L|`node dist/tests/local-live.js <本机Orca绝对路径>` 工作目录退出 0。真实 CLI/runtime 1.4.316、installed dsh/omp、workspace_match=false、actual_models=unknown、两角色 MODEL_UNVERIFIED。真实 MCP 客户端断开后独立 Supervisor 从暂停恢复，登记意图、queued / requires_coordinator / starts=0，停止并对账；无原生写|
|H|[M0 探测命令和观察](CAPABILITIES.md)，`run-current` 为 null，`task-list` 为 run_required；版本、帮助和模型目录不算 Worker 成功|
|S|额外临时 CLI 替身试验（不计入回归总数）：实际调用编译后的 Orca.start/answer，用本地临时可执行替身返回合成 JSON；stdin 与独立工作区选择器匹配、两次启动和两次决定，旧版本/空 Run/旧派发拒绝，退出 0。未调用真实 Orca；测试方法见 CAPABILITIES|
|P|额外只读复验，三次退出 0：SDK 调 `get_capabilities({host_id:'local'})` 得 source=orca、schema_version=2.0、runtime=1.4.316、installed=[dsh,omp]；同实例调用 control_workflow 得 AUTH_REQUIRED。工作区不匹配时直接调用 `Orca.ready()` 抛 OUT_OF_SCOPE，未调用 start。临时填写本地目录 provider 后 `profiles` 得 development=configured_match、review=configured_mismatch（配置非实际模型）|
|F|独立原始 JSON-RPC 行帧冒烟：只读 `serve` 先 initialize（2025-06-18）、notifications/initialized、tools/list（7），再 tools/call get_run_snapshot（error=null）与 create_workflow（AUTH_REQUIRED），关闭 stdin 后 exit 0，多余 stdout 0 字节、stderr 0 字节。另用 `tests/harness.ts` 在模拟完成后调用 verify_evidence，旧版 STALE_REVISION，新版 verdict=PASS、source=simulated、accepted=false|

以下测试路径相对 `tests/`。单项复验：先构建，再将对应 `.ts` 改为 `.js`，如 `node --test dist/tests/integration/recovery.test.js`。所有模拟数据在临时目录中生成；产物含运行时刻和临时 scope，重跑应重新验证绑定，不能期待产物摘要固定。

|ID|结果 / 验证层|命令、观察、证据与限制|
|---|---|---|
|A01|PASS platform_live (macOS)|I/R/C，干净安装与全套回归|
|A02|PASS local_live|R `contract/mcp.test.ts`：SDK stdio 子进程 initialize/list/call，7/11 工具、读与授权登记、无权调用拒绝，无协议解析错误；L 再运行真实客户端|
|A03|PASS unit/simulated|R `unit/core`、`integration/security`、`contract/orca`、`integration/recovery`：跨 scope、非法路径、伪造字段、旧派发拒绝；H 的上级项目不被接受|
|A04|BLOCKED local_live|H/L 仅查到 DSH 0.3.0-rc.1 和目录，未启动真实独占派发，缺实际会话/模型|
|A05|BLOCKED local_live|H/L OMP 18.13.1 默认非目标 Sol，未获得独立派发及模型证明|
|A06|BLOCKED local_live；PASS simulated|R `unit/core`、`integration/recovery`、`contract/orca`：精确 git status、抢答/失联/过期/旧派发、相反或长期选项拒绝，重复及崩溃不再答。未获得真实授权 prompt 与 native 回执|
|A07|BLOCKED local_live；PASS simulated|R `e2e/workflow`、`e2e/review`：Git 样例 2+3 实得 -1；模拟独立角色 FAIL→修复→新审查→QA。另一个恒返回 5 的实现触发 QA exit 1，修复后重新 Review。旧报告无效；无真实 OMP|
|A08|PASS local_live（命令）/ simulated（角色）|R `harness.ts`、`e2e`：真实 Node 子进程在独立副本执行，前后哈希核对；命令见下。伪造等价回显、修改产物、错平台拒绝。真实宿主报告仍缺|
|A09|PASS simulated；BLOCKED local_live|R `integration/limits`、`integration/recovery`：注入 disconnect、429、5xx、超时和退出观察；未证实退出或仍处底层重试时不重派；确认后按时钟产生 d1→d2→d3。未中断真实网络服务|
|A10|PASS simulated/local_live|R `integration/lifecycle`、`integration/recovery`：真实多进程锁竞争、子进程在副作用后 exit 70、重启不重发、拒绝重复审批、冻结 I/O 故障不再开发。外部动作和回执是替身|
|A11|PASS unit/simulated|R `integration/limits`、`integration/recovery`、`unit/core`：53/53，含退避不变、重放一致、旧库迁移、旧读阻塞、交叉竞态及跨页审批结算，细节见下|
|A12|PASS local_live/simulated|L 真实独立前台服务 pause/resume/stop；R `integration/lifecycle` 断开后五次模拟派发完成，未对其他会话发送停止指令|
|A13|BLOCKED platform_live|I/R/L 仅 macOS arm64，Windows 未执行|
|A14|PASS unit/local_live（本机范围）|R `integration/security`、`e2e/review`、`contract/orca`：敏感内容、注入、配置篡改、链接与权限拒绝。未修改全局、正式 Bot 或其他项目；不是同 UID 防篡改证明|
|A15|PASS simulated / local_live 只读范围|R `contract/orca`、`unit/profiles`：缺失字段不当成功，无 agentWait 不等于 null，BOM/CRLF/中文/截断/超时/非零；L 真实版本探测。无旧宿主实机与真实写入样本|
|A16|BLOCKED independent_review|[复核材料](INDEPENDENT-REVIEW.md)。FinalReviewG 发现 P2，修复至 H。FinalRecoveryH 对候选 H 完成静态审查并给出 correct 结论（置信度 0.96），但 reviewer 自身无法执行 Node；38/38 integration 和事务回滚边界反例均由主进程代跑后传入，不满足任务书 §8 A16"另一会话独立重跑测试"的要求。需具备 Node 执行权限的独立会话在隔离副本重跑 `npm ci` + `npm run check` + 候选命令 + 至少一个新反例后方可升级。|

A08 干净运行记录：业务候选 `e1745075a81552352197c1ca58c7bdb3dfd125cb11993652a448e1e82dafd708`，`examples/owner.json` 的 `checks[id=spec].command`，即 `node --permission --allow-fs-read=. -e "const add=require('./math.cjs');const out=[add(2,3),add(-1,1)];console.log(JSON.stringify(out));if(out[0]!==5||out[1]!==0)process.exit(1)"`，退出 0，证据 SHA-256 `75e491652bae73591a7a55e29ca97f5230c82ca91522d213a9c12f13143d5464`。

A11 补充（H）：`node --test dist/tests/integration/recovery.test.js` 30/30，全套 53/53。旧格式迁移：备份旧 blocked 流并注入 retryAt/retryAfterMs，重开 Controller 后 tick 完成规范化，`retryAt=undefined`、`retryAfterMs=undefined`，stage/reason 不变，不抛 CONTROL_PENDING；再 tick 后无重派。

A11 补充（G）：`node --test dist/tests/integration/recovery.test.js` 30/30，全套 53/53。新增两条回归：退避不变断言（stale snapshot 被 CONTROL_PENDING 拒绝，重启仍 blocked/retryAt=undefined、starts=1）；Supervisor 队列结算回执含 stage，MCP 重放返回 POLICY_BLOCKED；均含退避清除验证。F 的反例中 MCP 预检终态回执已含 stage，Supervisor 结算路径此前遗漏，现已统一。


另在临时测试库先排队有效审批与 pause，第二连接对同一派发的恢复请求观察到 permission。测试专用 SQLite `TEMP TRIGGER` 在写拒绝时中断事务：未留下半条拒绝，原审批及控制仍在，阶段未变。移除该临时触发器后重放原请求，审批与恢复均 rejected，pause 仍可消费，变参复用 request_id 得 REQUEST_CONFLICT；脚本退出 0，starts=1、answers=0。此试验只使用临时 Guardian 库，不接触 Orca 数据库。

跨页对照：另一临时库排队 63 个同派发审批和 1 个取消请求，再用恢复预检注入 safety。63 个审批全部 rejected，取消请求按正常控制路径消费，最终 cancelled，零次答复；退出 0。

## 结论

```text
ENGINE_VERIFIED=TRUE
ORCA_LIVE_VERIFIED=UNVERIFIED
AUTOMATED_APPROVAL_VERIFIED=UNVERIFIED
RECOVERY_LIVE_VERIFIED=UNVERIFIED
CROSS_PLATFORM_VERIFIED=UNVERIFIED
INDEPENDENT_REVIEW_VERIFIED=UNVERIFIED
```

ENGINE 仅表示本地引擎及其替身契约验证。原生适配未完成真实审批、模型身份、审查报告、重试依据和回执对账；不能将此版本当作无人值守生产系统。解阻流程见 [恢复手册](RECOVERY-RUNBOOK.md)。
