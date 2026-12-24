# 恢复操作手册

下文 `G` 表示 `node dist/src/cli/main.js`，`STATE` 表示既有受控目录的绝对路径。不要新建同一 Run 的状态副本。

1. 查 `G supervisor status STATE`、`G run status STATE`、`G audit export STATE`，保留 generation、heartbeat、pending、当前 Dispatch、候选及预算。heartbeat 仅表示最近一次循环，不证明进程死亡。`CONTROLLER_BUSY` 时保留原进程，不按 PID 抢占。先 `G supervisor pause STATE` 或 `G supervisor stop STATE`，等待原控制器主动释放。stop 不停止在途 Worker；意图尚未生效时仍须对账。
2. `G config validate STATE`、`G doctor STATE`、`G profiles STATE` 复查同一主机、项目、目录和确切路由。`PLAN_CHANGED` 先恢复原受控配置，不能靠重置库降低预算。`requires_coordinator` 核对同一测试 Run 的合法调用者，不复制 ORCA_* 会话变量或使用 --from。若仅 Bot 有权，停止自动执行，交还原生协调者；不要让两个调度器并行。
3. 仅查询自有记录：`orca orchestration run-current --environment local --full --json`，`orca orchestration task-list --run RUN --environment local --full --json`，`orca orchestration worker-show --dispatch DISPATCH --environment local --full --json`。核对确定的 ID、活动派发、宿主与版本。不要把未读消息标成已处理。未确认外部动作时，在原 Supervisor 停止后运行 `G reconcile STATE`。`confirmed:false` 不代表没发生；原生 CLI 未提供 Guardian intent_id 关联查询，当前不能自动消除该不确定性。保留记录，交原协调者核查，不重放、不编辑库、不新建同任务；必须获得可验证关联的宿主回执才能自动继续。
4. 等人审批、后台长任务、请求层重试期间不恢复。`lost`、`unverifiable`、输出静默、查询超时均被动对账。安全拒绝保留，权限/认证/配置错误由所有者修复。429 尊重 Retry-After；quota 仅考虑所有者明列的不同备用账户。502、503、529、断流、超时或明确异常退出仅在可信失败、底层重试结束、已退出、checkpoint 一致、无外部副作用后可重新派发。退避 15/60 秒加抖动，时间、启动和任务/全局次数全部受限。retry-of 不是会话恢复。不得以新 Run 逃避预算。
5. `STALE_REVISION`、`INVALID_EVIDENCE`、`MODEL_UNVERIFIED`、`SIDE_EFFECT_UNKNOWN` 或预算耗尽时停止。核查 diff、未跟踪文件、外部动作、实际路由及独立报告，重新验收必须绑定新候选。终态 blocked 不会因 resume 自动解锁。在可确认已结束且无残余动作后，由所有者另行决定新计划；不要删除历史或改旧报告。正常可恢复暂停用 `control_workflow` 的 `resume` 或 `G supervisor resume STATE` 对应原暂停层；退出后仅显式重启一次 `G supervisor start STATE`。

## 真实验收解阻顺序

仅在所有者指定的全新已注册测试仓库、明确费用/启动上限、独占协调者及可回滚测试数据齐备之后：

- 先执行 README 的 `local-live`。核实精确 worktree、受控独立审查路径、DSH Opus 和 OMP Sol 的 provider/model，不修改全局默认值。由合法协调者创建专用空 Run（`orca orchestration run-create --environment local --objective 'Guardian isolated test' --full --json` 会改变绑定，需授权）。在未交 Guardian 调度的专用预检 Run，分别发极小无写任务，例 `orca orchestration worker-start --environment local --run RUN --agent dsh --worktree id:WORKSPACE --spec '只报告就绪并按协议结束，不读写文件，不启动子任务' --full --json`。OMP 使用其独立测试 workspace。跟踪 task-list、worker-show 及 worker_done，不借别人的身份，不自行重试失败命令。
- 收集脱敏契约样本：实际 provider/model、session 与 dispatch 的绑定、只读报告和 QA 退出码/产物、待审批动作及 hostAllows 详情、一次性答复回执和可可靠查回的 ID、退出与请求重试耗尽。缺项需宿主提供受信结构化证明。先补原生适配与契约测试再开真实链路，**仅配置 JSON 不足以解锁**。隔离项目按 `tests/e2e/workflow.test.ts` 的缺陷复现，逐次保留候选、反馈与新证据。
- 只在专用权限策略下让测试 Worker 请求一次精确 `git status`。没有代批权则仅建议，不能改开关。分开记录用户抢答、重复、过期和回执。中转站试验只用授权测试端的受控断流，不能干扰正式服务。每次记录派发谱系和恢复前后 side effects，验证同一时间只有一个 Attempt。
- Windows 和 macOS 各自执行安装、`npm run check` 和 `npm run local-live -- <CLI绝对路径>`，提交原机结果和候选，不互相替代。独立会话按复核材料重跑。
