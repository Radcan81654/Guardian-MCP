# M0 能力普查

基线：只有任务书，无旧实现或依赖锁。Darwin arm64，git 2.54.0，预装 Node 26.7.0/npm 11.19.0。项目选择 Node 24 LTS、node:sqlite、官方 TS SDK；不依赖全局 npm 安装。

|复验命令（Orca 使用 `--environment local`）|观察|边界|
|---|---|---|
|`orca --version`、`orca --help`、`orca status --json`|CLI 和 result.runtime.appVersion 1.4.316，app.running、runtime.reachable 真；存在 orchestration.worker-launch-preferences.v1|不是代批授权|
|`orca skills get orca-cli`、`orca skills get orchestration --full`、`orca orchestration worker-start --help`|原生 Run/Task/Dispatch；--spec-file、--run、--agent、--worktree、--retry-of；失败链 3 次宿主熔断|不另造 DAG，不使用 --from；重试仅指向最新已证失败|
|`orca worktree current --json`、`orca orchestration task-list --json`|result.worktree 有 hostId、projectId、repoId、id、path、environment.id；本项目只匹配上级，非精确路径；task-list 无 Run 返回 run_required|禁止借父项目；run-create 会绑定调用者，不能修改现有会话。没有授权的独立计费测试项目/预算|
|`orca orchestration {task-list,worker-show,dispatch-show,run-show} --help`（分别执行）|--run、--dispatch、--task、--id；worker-show 的 observation.agentWait 缺失不是 null；lost/unverifiable 不等于 exited|只读快照，不用会消费邮件的 check。未取得自有成功派发 JSON|
|`orca orchestration approve --help`、`deny --help`|--dispatch --prompt --reason；approve 需执行机开启 Let coordinators approve worker permission prompts，首次有效答复胜出，限一次|没有实测可重读的完整 argv/cwd、代批权、有效期及 native 回执，不能仅靠 escalation 文本代批|
|`orca agent installed --json`、`orca agent models --agent dsh --json`、同命令 omp|安装 ID dsh、omp；result.models[].id/isDefault，listingNamesConfiguredModel 真。DSH origin live-session，ID 为 JSON 二元组字符串；OMP probe，provider/id。默认均为同一路由的 claude-opus-5-5；目录另有 gpt-6.1-sol 等，提供商别名不外传|OMP 默认不是目标 Sol。目录不是运行证据。--model 帮助与文档支持列表有差异，未经启动核验不能推断覆盖生效|
|`dsh --version`、`dsh --help`、`dsh --profile acp --help`、`--dump-config`（仅本地筛字段）|0.3.0-rc.1，ACP stdio 可用，acp 配置含 Opus 及其他模型；tui dump 退出 1|不导出原始配置，不另起 ACP 调度器|
|`omp --version`、`omp --help`、`omp config --help`|18.13.1，profile、模糊 model、RPC、acp、restore；config get model 非有效键，配置有 modelRoles|不能把 restore 当成同 Dispatch 安全续跑|
|`orca plugin list --json`|两条记录，未见 Pipeline 或 Auto-Recover|不安装。Pipeline 已提供流程/结果/历史，Auto-Recover 用 agent.status.changed、终端恢复和模型交接；本项目须按原生派发证明退出，不叠加任务恢复器，不重写拒绝|

依据：[原生编排](https://orca.dev/docs/cli/orchestration)、[MCP 接入](https://orca.dev/docs/agents/mcp-servers)、[Pipeline](https://github.com/Alexander-64/orca-pipeline)、[Auto-Recover](https://orca.dev/plugins/mel0day/agent-auto-recover)。

解阻：所有者准备 Orca 精确注册的本机隔离测试仓库及独立 Coordinator，指定计费上限、角色和只读审查环境；先记录自有 Run 的脱敏 full 结果、实际路由与会话，再做单次状态审批。若缺字段，宿主最小增量为可重读的授权范围/当前 Attempt、模型与会话证明、完整结构化 prompt 及一次性回执查询、确认退出/重试耗尽和幂等写键；不开放通用 shell、私有 socket 或身份转交。

## 实现与未覆盖的契约

`orca orchestration run-current --environment local --full --json` 实测 `ok:true,result.run:null`。另核对 `worker-list`、`worker-read` 和 `worktree show --help`。未读取任何第三方会话。CLI 适配使用本地环境选择器、严格任务列表与 worker-show 子集，生产写入限定已匹配版本。`--spec-file -` 从 stdin 送目标；重派带 `--task` 和 `--retry-of`，要求最新 dispatch 一致。CLI 启动不继承其他会话的身份变量；当宿主只支持聊天绑定，独立进程无法因此获得权限。

`src/adapters/orca/index.ts` 的 parseWorker 不从 projection 或终端推断实际模型/会话；无可信结构化审批及报告来源，不能自动进入真实 Review、自动代批或恢复。不能从未知确认状态按同名 Task 自动认领；reconcile 可复查列表，但没有原生关联证明就保持 unconfirmed。真实备用 Profile 切换无验证入口，拒绝非默认 Profile。控制器和策略可在 `tests/harness.ts` 的隔离契约中运行，不能将其接为生产数据源。`doctor` 的 requires_coordinator 是权限要求，不是已授权结论。未取得其他 OS 或旧版 Orca 实机。

在独立临时所有者目录，按 `agent models` 返回的 isDefault 项填入本地 provider（不记录别名），保留模板模型，运行 `node dist/src/cli/main.js profiles STATE`：退出 0，`development=configured_match`、`review=configured_mismatch`。这是目录配置对照，不是推理实测。未填 provider 的模板则均为 MODEL_UNVERIFIED。

### 适配器传输替身试验 S（仅 simulated）

复验方式：在隔离临时目录准备 `owner.json`、一个单文件开发目录和同内容的独立 `reviewRoot`，用模板的项目别名和 `run_example`，目录 ID 改为 `repo-example::<各自路径>`，角色 provider 均为 `test`。不要在生产配置接入测试程序。试验在 Node 进程内直接构造 `new Orca(c)`，`c.orca` 只指向此次临时的可执行替身。**不创建、打开或复用正式状态库**。传输试验证明 argv 和严格解析，不证明真实审批授权。

- 替身处理 `--version` 返回 `1.4.316`，其他响应为 `{ok:true,result:...}`；拒绝非 `--environment local --json` 结尾、`--from` 或继承测试环境变量。status 提供 running/reachable、appVersion、capabilities=[]；worktree current/show 提供精确工作区；run-current 提供 `run.id`；installed 返回 dsh/omp；models 返回唯一 isDefault、listingNamesConfiguredModel=true 的测试二元组/斜杠 ID；task-list 返回 `{runId:'run_example',count:0,tasks:[]}`。
- 依次以 `developing`/`reviewing`、对应 profile、`revision(root)` 及 `spec:'test --example'` 调用 start。替身断言 `--spec-file -`、stdin 逐字一致、`--worktree` 区分开发和审查，然后返回 `{state:'ready',run:{id:'run_example'},dispatchId:'d1',taskId:'t1'}`（审查用 d2/t2）。分别以单次选项对应的 allow/deny 合成数据调用 answer，返回 approvalId 与 allowed 或 denied，断言仅四次触发 guard。此为测试直接调用，绝不能将它暴露为 MCP 的授权来源。
- 把 appVersion 改为 `1.1.1`、run 改为 null、或传 `known:['t1'],retry:{task:'t1',dispatch:'d1'}` 但 task-list 指向其他 dispatch，依次断言 UNSUPPORTED、requires_coordinator、OUT_OF_SCOPE，且未增加 guard 次数。试验结束删除临时目录。真实系统没有据此获得任何权限。
