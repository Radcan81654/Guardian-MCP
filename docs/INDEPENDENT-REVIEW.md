# 独立复核记录与交接

第一轮：内置只读 reviewer `LifecycleReview`、`EvidenceReview`，基线 `8bb5bafe12eeace8230c226f30d951ab70bb85993e779552889d90014fbcd6b8`。两者均给出 **incorrect** 静态结论；审查时有并行改动，未验证独立实际模型、未运行原生接口或测试。下表为意见整理及施工者实际复现/修复记录，不是审查者对最终代码的签字。

|严重性、问题|复现和修复|复验位置|
|---|---|---|
|P1 取消被分页遮蔽；P2 已排队恢复未结算|51 个恢复意图后取消。控制优先排序先解决可见性，仍复现遗留 queued；改为无分页控制检查和取消时原子结算|`src/storage/store.ts` controlPending、`src/supervisor/controller.ts` controls，`integration/recovery` cancel is not starved|
|P1 冻结失败后重复开发|冻结瞬间移走临时根，恢复后派发数原为 2，改用临时 Flow 完成转换后发布，实测仅 1|Controller.inspect，transient freeze IO failure|
|P1 已被人答复的 prompt 卡死|第二次观察改为非 pending，原来没有调用却永远等待回执。区分调用前拒绝和调用后未知；后者仍不重放|Controller.effect，native answer checked twice|
|P1 二次观察 quota、延迟和截止变化；P2 预留时耗尽|旧计划在状态改变后仍启动，或异常穿透服务；补最后时刻复核和阻塞落盘|Controller.recover/reserve/effect、last boundary recheck 和 deadline at reservation|
|P2 崩溃后启动时间失真|对账晚 9 秒，原 started 等于重启时间；改存预留时刻作为报告时间下界|Controller.commit，reconciliation uses durable dispatch time|
|P1 首次活动会话漂移|active/s1→completed/s2 原未拦截，改为首次有可信观察即绑定|`tests/e2e/review.test.ts` session drift|
|P1 QA 仅校验自洽哈希|改成只打印 ok 的命令，重新生成一致产物，原可 PASS；改为强制与所有者 argv 一致|`src/domain/evidence.ts` verify，wrong command|
|P1 快照核验后 chmod 改变版本|重算权限清单不一致；改为保持文件权限、子进程限制写、执行前后复核|`tests/harness.ts`，snapshot|
|P2 QA 失败当作基础设施错误|恒返回 5 的函数静态样例通过但 QA 应失败；原 blocked，改为采集输出和非零退出、反馈缺陷、重审|QA bug，实测 PASS/FAIL/PASS/PASS|
|P2 敏感报告持久化|合成 Bearer 标记原能通过解析；对目标、报告、缺陷及命令统一拒绝明显敏感格式|sensitive report、`integration/security`|
|宿主契约|重派核对最新 dispatch_id，拒绝无法证明选择的备用 Profile，冲突与非对应单次选项回执拒绝。未获真实授权与回执，不升级为通过|`src/adapters/orca/index.ts`、`tests/contract/orca.test.ts`|

施工者在修复前运行 `node --test dist/tests/integration/recovery.test.js` 观察到 8 个失败；`node --test dist/tests/e2e/review.test.js` 观察到 5 个失败。修复后分别通过。最终证据以 [TEST-REPORT](TEST-REPORT.md) 的候选 E 为准。

## 第二轮：冻结候选 249735ed…

FinalRecovery 核对 42 文件摘要一致，执行 `node --test dist/tests/integration/*.test.js` 退出 0，24/24；另用独立临时 fixture 在断流退出退避后的第二次 observe 抛一次 TIMEOUT。首次查询超时对照正常，二次查询超时后重启观察数为 0、停在 d1，独立反例退出 1（A09 simulated FAIL）。施工者同样复现 blocked TIMEOUT，重启后仍仅一次启动。该反例针对尚未发出外部写入的查询，不能用来授权重放实际写入结果未知的动作。

FinalReview 核对候选摘要，运行 `node --test dist/tests/unit/*.test.js dist/tests/contract/*.test.js dist/tests/e2e/*.test.js` 退出 0，15/15。新增反例：审批预检首次观察到审查派发 d4 的会话 review-first，但未落库，完成时改用 s4，原实现仍 accepted。独立断言退出 1（A07 simulated FAIL）。施工者另行复现 binding=null。两个 reviewer 的环境报告模型为 gpt-6.3-astra，非原生 OMP 会话。

候选 D：`Store.submit` 在同一事务保存预检绑定，`Store.save` 拒绝并发旧读覆盖，`Controller.effect` 区分二次读取超时和写入超时。新增 `tests/integration/recovery.test.ts` 四项回归。施工者分别重跑临时反例退出 0：会话绑定保留且后续 SESSION_CONFLICT 阻塞；读取超时重启后 d1→d2，写入超时仅一次且保持 UNCONFIRMED。额外验证 deny=1 次、suggest=0 次、quota 明确配置备用时切换，均为替身。

## 候选 D 独立工程复验

`c0188fdafc8930b5e88fff167ffdb15de023e04c7994b12a57457194d5b99794`，darwin arm64，Node 24.24.0。独立会话由内置 reviewer 承担，模型依据为会话环境标识 gpt-6.3-astra，非原生 Orca Dispatch、非 OMP/Sol 推理凭证。以下是审查者返回的执行结果摘要，施工者另行完成了报告中的干净回归。

**FinalReview：correct。** `node dist/tests/candidate.js` 退出 0，42 文件匹配。`node --test dist/tests/unit/*.test.js dist/tests/contract/*.test.js dist/tests/e2e/*.test.js` 退出 0，15/15，无跳过。另以 `node --input-type=module -e` 临时 fixture，退出 0：同会话与 provider 一致时 accepted，5 次模拟派发；原会话漂移反例在第 4 次阻塞。新增反例：第二 SQLite 连接在控制器观察 d4/s4 期间用不同 provider 首先登记预检；原控制器尝试预留时得到 CONTROL_PENDING、事务回滚，审批记录为 0，原请求保留，随后不同 provider 的完成报告触发 SESSION_CONFLICT，不进入 QA。对应 `src/storage/store.ts:124-140,263-269`。A02 和本机 A08 命令通过，A03/06/07/14/15 的本次覆盖通过；真实 A06/07 阻塞。

**FinalRecovery：incorrect。** D 的哈希一致，integration 28/28 退出 0；另测二次观察 TIMEOUT 和同时取消，均符合预期。但二次观察为 auth 或 safety 时，重启后仍会把 d1 重派成 d2，独立反例退出 1，A11 simulated FAIL。施工者在重派和审批路径各复现两例。改用 `Controller.observeCurrent` 统一识别 BLOCKED 和 POLICY_BLOCKED，优先保留终态拒绝。候选 E 的交叉反例四项均保持 starts=1、答复 0 次，退出 0；新增两项持久回归。

## 候选 E 独立复验（历史）

审查对象 `2f6fbe0ab184cd39cf19fdb15b8e9fd46dc8b42f12977faa406ad223f804211a`；与 D 的差异是统一终态分类和两条持久测试。复验使用独立内置审查会话，执行环境 Darwin arm64 / Node 24.24.0，环境标识 gpt-6.3-astra，非 OMP/Sol 实机结论。测试报告由施工者随复验结果更新；身份以候选哈希为准。

- FinalReview：correct。`node dist/tests/candidate.js` 退出 0，42 文件匹配 E；`node --test dist/tests/unit/*.test.js dist/tests/contract/*.test.js dist/tests/e2e/*.test.js` 退出 0，15/15 无跳过。独立一次性反例脚本退出 0，五组通过：同身份对照、会话漂移、双 SQLite 连接同派发同会话但 provider 漂移、审批前 auth 和 safety，后两者重启后仍然阻塞且答复 0 次。双连接反例详见 D，未纳入 45 项，E 仍通过。A02 与本机 A08 通过，A03/06/07/14/15 覆盖范围通过；真实 A06/07 未验证。

- FinalRecovery：correct。`node dist/tests/candidate.js` 退出 0，42 文件匹配 E；`node --test dist/tests/integration/*.test.js` 退出 0，30/30 无跳过。`node --input-type=module -e` 一次性独立反例退出 0：首次和二次查询超时均 d1→d2；新反例在退避后二次查询超时的同时由另一 SQLite 连接取消，重启 cancelled，观察 0 次、starts=1、retries=0；首次及二次 auth / safety 均持久阻塞且不重派。A09–12 本地及模拟范围通过，真实 A09 阻塞。

结论：两个与实现者分离的内置 reviewer 会话在 E 上分组复跑 45/45、分别执行额外反例并报告通过。满足 A16 的独立工程审查条件，不证明真实宿主、OMP/Sol 或 Windows 链路。以下为未来真实集成后重新审查的交接方式。

## 候选 F：A11 写预检拒绝

原 E 复核覆盖了 Supervisor 首次与二次观察，但未覆盖 MCP 写预检先观察到终态这一时序。施工者复现后按当前 Task/Dispatch 核实、终态分类、同一事务拒绝、旧读回滚的顺序修复。新增六项回归在修改前五项失败，修复后全部通过。已取消且有未确认动作的工作流仍可对账，不能被普通阻塞写保护卡住。


PreflightReview（F）：候选哈希一致。`node --test dist/tests/unit/*.test.js dist/tests/contract/*.test.js dist/tests/e2e/*.test.js` 退出 0，15/15 无跳过。额外独立反例 9 项中 8 PASS / 1 FAIL：同因终态旧读可把退避字段写回（发现 P2），Supervisor 队列结算缺少 stage 造成 MCP 重放 error=null（P2）。平台 darwin arm64，环境标识 aizex/gpt-6.3-astra；Guardian/Orca 实际运行模型 unknown。A16 F 未通过，施工者已按缺口修复并迭代至 G。

FinalReviewG（G）：候选哈希一致，15/15 unit/contract/e2e 通过，新反例 7/8 PASS（1 FAIL：同因终态旧读在旧格式 DB 上抛 CONTROL_PENDING）。发现 P2 升级兼容缺陷：pre-G DB 中 blocked 状态含退避字段，G 的写保护在 controls()→save() 时抛 CONTROL_PENDING，导致 Supervisor 无法退出 passive retry 循环。施工者在 tick() 中加旧格式规范化后修复，迭代至 H。平台 darwin arm64，Node v26.7.0，环境标识 aizex/gpt-6.3-astra；Guardian/Orca 实际运行模型 unknown。A16 G 未通过。

FinalRecoveryG（G）：候选哈希一致，38/38 integration 通过（recovery 30/30），新反例 7/7 PASS：退避字段不可恢复（8 种非法回写均 CONTROL_PENDING）、重启不重派、取消与 Supervisor 拒绝叠加（4 组合均 blocked 回执保留）、退避期间取消。平台 darwin arm64，Node v24.24.0，环境标识 aizex/gpt-6.3-astra；Guardian/Orca 实际运行模型 unknown。A16 G 恢复侧通过，不代替整体 G 通过（因 FinalReviewG P2）。
FenceReview：F 的候选哈希一致，`node --test dist/tests/integration/*.test.js` 退出 0，36/36 无跳过。额外双连接反例：Supervisor 观察期间另一连接提交 safety 拒绝，旧观察仍返回可批准的等待状态；旧审批预留触发 CONTROL_PENDING，阶段保持 blocked / POLICY_BLOCKED，启动数不变，无 pending、活动意图、审批记录或答复。临时脚本首次因重复关闭测试连接退出 1，修正测试清理后退出 0。施工者另以 auth 复验旧审批事务回滚，退出 0。仅使用模拟 Host 与真实 SQLite。

交给已授权的干净会话，使用任务书 §9 原提示词。锁定测试报告中的交付候选（当前 H），只读源码，在隔离副本安装并执行 README 回归及哈希；另写至少一个不修改候选的新反例。记录独立会话和实际模型的可信来源、平台、候选哈希、命令、退出码、产物、A01–A16 结论和剩余限制。不能确认模型时填写 unknown，不能把工程复核升级为 OMP/Sol 实机验收。未授权计费或跨项目操作，禁止直接批准、发布或变更真实配置。
## 候选 H：旧格式迁移与事务回滚边界

FinalRecoveryH（H）：候选 `4bfbf7f7bc0f90cb579ca4147c2a2568ae56e2873d05c401b0d4d1c2972846c8` 哈希一致，42 文件匹配。静态审查结论 correct，置信度 0.96。平台 darwin arm64，Node 24.24.0，环境标识 aizex/gpt-6.3-astra；Guardian/Orca 实际运行模型 unknown。

**执行限制**：FinalRecoveryH 自身无法运行 Node；`dist/tests/integration/*.test.js` 38/38 和事务回滚边界反例（TEMP TRIGGER 强制中止）均由主进程在本会话执行后传入 reviewer，不满足任务书 §8 A16"另一会话独立重跑测试"的定义。

**旧库冒烟（主进程执行）**：注入 schema 1 的 blocked/POLICY_BLOCKED + retryAt + retryAfterMs，排队 pause，重开 Controller，tick 后退避字段清除、pause succeeded、stage/reason 不变、不重派，退出 0。

**事务回滚边界（主进程执行）**：TEMP TRIGGER BEFORE UPDATE 强制首两次 tick 回滚，触发器期间 retryAt/retryAfterMs 保留、pause 仍 queued；DROP 后 tick 完成规范化并消费 pause；第二连接恢复退避字段被 CONTROL_PENDING 拒绝；resume+90s：stage=blocked、reason=POLICY_BLOCKED、starts=1、retries=0、host.launches=1。退出 0。

A16 状态：**BLOCKED**。需具备 Node 执行权限的独立会话在隔离副本重跑 `npm ci --ignore-scripts --no-audit --no-fund` + `npm run check`（53/53）+ `node dist/tests/candidate.js`（哈希匹配）+ 至少一个新反例，均退出 0 后方可升级为 PASS。

