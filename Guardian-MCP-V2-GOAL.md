# Guardian MCP v2 · 独立施工与验收任务书

版本 2.0 · 2026-12-24

## 0. 使用方法

本文件完全独立，不需要旧版 ZIP、旧版 MCP 或 Agent Pipeline 的 Fork。放在独立的 guardian-mcp 仓库根目录。如果仓库已有 v1 实现，先做兼容性审计，再增量升级，保留可回滚的提交。

**最终目标：交付可运行、可测试、可恢复、可审计的 Approval Guardian 基础设施，让 Orca 中的 Guardian Bot 能组织 DSH 开发、OMP 独立审查、自动返工、受控审批和中转站故障恢复。**

本文件是施工要求，不授予操作系统权限，不替代宿主权限检查或用户授权。调用真实账户产生费用、修改现有 Bot / 全局配置、终止其他会话、跨仓库操作、发布推送等均遵循当前授权。用户给出的真实测试授权仅用于专用测试项目及约定预算。

推荐在支持目标模式的本地 Agent 中提交：

```text
/goal 完整读取 Guardian-MCP-V2-GOAL.md，按其中阶段和验收矩阵实现 Guardian MCP v2。先探测 Orca/DSH/OMP 的实际能力，复用现有接口，再以测试驱动实现所需的编排、审批、独立审查、返工和可恢复执行。持续推进、测试、修复、记录进度，直到当前环境可完成的验收全部通过。真实集成缺口须有证据和最小解阻方案，不得虚构能力或用模拟结果宣称实机通过。保留原有权限限制，不自动发布或改变全局配置。交付可运行软件、复验命令、Bot 接入说明及独立复核材料。
```

如果当前客户端不支持 /goal，使用同样的文字作为正常任务。目标状态以客户端实际显示为准。会话中断后读取 docs/PROGRESS.md 继续，禁止为恢复施工自动创建多个并行控制器。

## 1. 为什么要开发

日常场景：Orca 管理 DSH、OMP 等 Agent；DSH 使用配置好的 Opus 路由担任开发者，OMP 使用配置好的 Sol 路由担任独立审查者。上述名称是用户习惯的角色配置，实际 provider/model id 必须由本机证据确认。

Agent Pipeline 已有 DAG、Reviewer、配额交接和部分恢复能力；Orca 原生编排已有 Run、Task、Dispatch、Coordinator 和受控审批能力；DSH、OMP 自身已有请求级重试。复用这些能力，解决本机实测中缺失的部分。

本项目价值：

- 提供有清晰类型契约的统一 Agent 能力和可核验的模型路由。
- 将审批规则、审查证据和任务状态绑定到真实项目、派发与候选版本。
- 自动进行开发 → 独立 Review → 有限返工 → 测试验收，保留人工决策边界。
- 在底层请求重试耗尽后，识别任务级失败以及是否可安全恢复。
- 按持久化执行记录恢复，避免重复操作；MCP 提供标准工具入口，独立 Supervisor 负责后台运行。
- 第一版以 Orca 原生编排为主后端，保留另一个宿主适配的接口。无需实现通用 DAG 编辑器、模型 SDK、替代 Orca 的终端管理器或复制 Agent Pipeline。

## 2. 架构与责任划分

```mermaid
flowchart TD
    B["Orca Guardian Bot"] --> M["Guardian MCP（stdio）"]
    M --> C["工作流服务与策略"]
    C --> D["本地持久状态库"]
    S["独立 Supervisor"] <--> D
    S --> A["Orca Adapter"]
    A --> W["DSH 开发 Worker"]
    A --> R["OMP 审查 Worker"]
    A --> Q["QA Worker / 测试"]
    H["用户 / 原生审批"] --> A
```

| 模块 | 职责 | 边界 |
| --- | --- | --- |
| MCP Server | 类型化请求、查询、提交工作流意图、展示结果 | stdio 仅输出协议；无任意 shell 工具；客户端断开不负责续跑 |
| Workflow Engine | 角色分工、有限返工、版本冻结、验收推进 | 按规则转换状态，不把模型自报当作事实 |
| Policy Engine | 结构化风险分类、精确允许规则、审计 | 仅依据受信所有者策略；没有宿主授权不能实际批准 |
| Review Engine | 独立身份、报告与候选的绑定、证据验证 | 代码质量仍由独立审查与测试共同判断 |
| Recovery Supervisor | 持久化消费意图、轮询/订阅可信状态、执行和对账、限速、恢复 | 每个 Run 同一时刻唯一写入控制者；仅接管自己明确拥有的 Run |
| Orca Adapter | 用官方接口进行合法派发、查询、审批、恢复 | 不假定 API 存在，不直接修改 Orca 数据库，不伪造 Coordinator 身份 |
| Agent Profiles | DSH / OMP / 可选 Codex 的角色、实际模型、能力与账户别名 | 不在数据库或配置示例内保存真实 API Key |

### 2.1 单一调度责任

Guardian Workflow/Supervisor 是自己管理的工作流的唯一自动调度者，通过合法 Orca Coordinator 身份调用 Orca 原生运行管理。Orca 原生 Task/Dispatch 是外部生命周期的权威来源。Bot 负责目标、策略建议、解释和人工交互，不另起循环重复派发同一任务。

- 不接管 Agent Pipeline、Agent Auto-Recover、其他 Coordinator 所拥有的现有运行。已有插件可用于其他工作区。若某运行有外部恢复插件参与，明确配置唯一任务级重试责任方。
- DSH/OMP 的 HTTP/API 重试可保留。Supervisor 只有在当前执行已停止或存在受支持的同会话续接依据时才处理任务级故障。
- 后台 Supervisor 仅在用户显式启动且完成实际能力检查后工作，提供 status / stop / pause / resume。关闭 MCP 客户端不应隐式杀掉 Supervisor。关闭 Supervisor 不应隐式杀掉业务 Worker。
- 若 Orca 仅允许 Bot 自己持有 Coordinator 授权，优先让 Bot 以原生工具提交有权限的意图，Supervisor 只负责可合法执行的动作；需要 Bot 执行的操作标记 requires_coordinator，并等待有权限的交互。不能捕获或借用别的会话身份来实现无人值守。

### 2.2 真实接口优先

当前官方文档显示 DSH 结构化 Chat/Bot 可经官方 ACP 入口运行，Orca 的单次 worker-start --model 并未明确列出 DSH/OMP。优先探测用户本机实际支持的 Agent ID、启动面、Profile 和模型读取能力。若不能改写模型，使用已配置的角色 Profile，验证真实模型；不能验证时标为 MODEL_UNVERIFIED，不得把期望模型写进实际模型字段。

Orca 文档描述的 Coordinator 批准请求，需要执行主机启用对应权限。lost 不能证明原进程退出。官方命令仅是探测候选，所有参数、返回字段、作用域和语义以目标版本实测为准。

不通过盲发终端按键、私有 socket、数据库篡改、逆向凭据、YOLO 模式或权限绕过来补齐适配。若原生接口欠缺，记录阻塞和最小改造建议。直接 ACP 客户端或独立 CLI 后端仅在证明 Orca 路径无法满足核心用例后，作为隔离的后续适配方案评估；不能让两个后端同时控制一条任务。

## 3. 工程技术栈和目录

优先 TypeScript + Node.js（选择官方 SDK 和目标操作系统均支持的稳定 LTS，锁定版本），使用官方 MCP TypeScript SDK 和运行时 Schema 校验。已有稳定 v1 Python 工程可保留语言并解释取舍，避免为了改语言重写已验证功能。默认本地 SQLite，使用经过 Win/macOS 验证的驱动与事务；不要引入外部数据库服务。无需自研 LLM SDK、Web GUI 或 Docker 集群。

推荐结构，允许在不改变责任边界时遵循现有工程惯例：

```text
src/
  domain/                 # 状态机、策略、证据和领域类型
  adapters/orca/          # 版本探测、CLI 协议、可信状态读取
  adapters/profiles/      # 角色路由：DSH / OMP
  application/            # 任务编排、审批决策、恢复协调
  storage/                # 状态、迁移、意图、审计
  supervisor/             # 持久运行、租约、调度与对账
  mcp/                    # SDK 服务、工具 schema
  cli/                    # doctor、serve、supervisor 等入口
tests/{unit,contract,integration,e2e}/
examples/                 # 配置模板、脱敏测试数据、Bot 指令
docs/                     # 架构、能力、进展、测试、故障手册
```

运行约束：

- 通过仓库本地安装和锁文件实现可复现构建。若依赖带原生组件，明确支持的 OS/架构和安装前提。
- 固定可执行入口和参数数组，禁用 shell 拼接及任意 PATH/环境覆盖；Windows .cmd 等入口须实现经过验证的安全调用方式。限制输出量、并发数与超时，处理非零退出、截断、BOM、UTF-8、CRLF、中文与空格路径。
- 所有者配置与数据库放在显式指定的本地受控目录（不在被审查项目中）。校验权限、canonical path、符号链接/junction、项目和主机映射，拒绝越界；同一 OS 用户的任意代码可访问该用户文件，不能把普通目录或 worktree 宣称为安全沙箱。需要对不可信 Worker 防篡改时使用真实 OS 隔离和宿主权限约束。
- 示例不含真实账号、路径、凭据、私有仓库数据。记录必要的脱敏字段，不能回传原始完整会话、请求头、环境变量或 token。
- 只监听本地必要能力（初版 MCP stdio，Supervisor 由本地 CLI 启动），无需开放 HTTP 端口。若 Bot 与 Supervisor 无法共享本机环境，标明不支持的拓扑，不添加匿名远程接口。

## 4. 领域与工具契约

### 4.1 关键对象

Scope = host_id + project_id + repo_id + workspace_id + run_id。首次创建由受信项目配置限定所属关系；后续每次复核真实记录。不要凭显示名或当前目录定位其他运行。

Workflow 记录目标、角色、预算、验收计划、当前阶段、策略版本、创建者、暂停状态及候选版本。Task 绑定阶段、依赖和检查点；Attempt 绑定 task_id、真实 dispatch_id、当前/历史标记、会话标识、模型请求值/实际值、错误分类和时间；Approval 绑定原生 approval_id、dispatch_id、动作摘要哈希、截止时间、决策和可信回执。仅在可信来源提供时记录实际 provider/model；缺失为 unknown。

Revision 标识冻结的候选（Git commit/tree 或可复验的内容清单哈希），包含必要未提交文件；忽略规则、基准版本和证据目录必须明确，不把分支名、mtime 或同一 worktree 当作版本相同。测试环境与 review 的候选保持一致，返工产生新候选，旧 PASS 失效。

### 4.2 MCP 最小工具集

工具名称是本项目自定义契约，不是 Orca 内建命令。读和写工具独立注册，未授权时只启用读与建议；所有写请求必须由已授权 MCP 实例/所有者配置限定作用域，不能由模型传入 is_owner、authorized 等字段升级权限。

| 工具 | 必需输入（简化） | 结果 |
| --- | --- | --- |
| get_capabilities | host_id | 平台、版本、逐项能力及证据 |
| get_run_snapshot | scope | 任务、派发、等待、实时来源、覆盖情况 |
| get_worker_status | scope, dispatch_id | 实际状态、退出依据、路由和最近活动 |
| detect_stalled_tasks | scope | 停滞候选、依据、建议，无副作用 |
| evaluate_operation | scope, approval_id | 当前原生请求的策略建议与原因 |
| verify_evidence | scope, revision | 当前候选的缺项、缺陷、结论和证据可信度 |
| create_workflow | project_ref, allowed_plan_id, objective, request_id | 已持久登记的 intent_id，执行未确认时不得宣称已开始 |
| control_workflow | scope, action, request_id | pause / resume / cancel（取消默认仅停止后续派发，终止正在运行任务需要额外宿主授权） |
| request_approval_decision | scope, dispatch_id, approval_id, decision, request_id | 重新评估策略及权限，记录一次决策意图或明确拒绝；实际成功须附原生回执 |
| request_recovery | scope, task_id, dispatch_id, request_id | 复核是否可安全续跑；提交恢复意图或返回阻塞 |
| get_operation | scope, intent_id | queued / running / succeeded / rejected / failed / unconfirmed 以及可信回执 |

独立 CLI 提供 doctor、serve、supervisor start/status/stop、run status、config validate、audit export（脱敏）、reconcile 等对应入口。具体命令在 README 中给出，经实测后锁定在测试中。必要时保留 v1 get_host_status/get_project_profile/check_revision/summarize_usage 等能力并迁移测试；缺少可信用量数据时返回未知，不将未知当成零。

结果统一 schema_version、observed_at(UTC)、source、data、warnings、error；稳定错误码 INVALID_INPUT、OUT_OF_SCOPE、STALE_DISPATCH、UNSUPPORTED、AUTH_REQUIRED、MODEL_UNVERIFIED、TIMEOUT、UNCONFIRMED、SCHEMA_MISMATCH、BUDGET_EXHAUSTED 等。计算型输入标明 provided；离线/测试来源禁止升级成真实授权、真实证据或真实成功。读工具不能消费其他 Coordinator 的 inbox 或副作用消息；若必须读取自有消息，使用已验证的可靠消费机制；不能保证消息确认与本地落盘可靠性时使用可重复状态查询并显式记录缺口。

## 5. 工作流、审批、独立审查

### 5.1 工作流状态机

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> developing
    developing --> reviewing: 冻结候选
    reviewing --> repairing: 有效缺陷
    repairing --> reviewing: 新候选
    reviewing --> testing: 独立审查通过
    testing --> repairing: 可复现缺陷
    testing --> accepted: 全部验收通过
    developing --> blocked: 无法安全继续
    reviewing --> blocked: 审查证据缺失
    repairing --> blocked: 达到返工预算
    testing --> blocked: 基础设施失败
```

另有暂停、待人工审批、恢复对账、取消状态，保存原阶段及原因。每个任务只允许一个活动 Attempt。默认串行开发写入；审查者通过只读快照或独立 worktree 检查，不直接修改开发候选。运行开始时确定验收检查列表和预算，不能让开发 Agent 自行降低要求。

- 审查返回 PASS / FAIL / BLOCKED（与执行成败分开）。只有同一候选的可信报告通过才推进。
- FAIL 产生结构化问题、严重性、文件位置、复现、预期与实际结果；将有效缺陷交回开发者，默认最多 2 轮返工，可由所有者配置。达到上限及时阻塞。
- 测试失败区分产品 Bug、环境缺失、中转站故障。只有有效产品缺陷进入返工。环境故障按第 6 节处理。
- accepted 代表该候选符合本工作流验收标准，永远不代表自动 push、发布、删除或生产部署。

### 5.2 权限审批

保留宿主真实权限检查，默认无启用的自动放行项。用户显式启用的允许规则可实现低风险单次审批，设计提供建议模式与实际执行模式。

| 决策 | 条件 |
| --- | --- |
| ALLOW_ONCE | 当前真实请求、确切身份/动作/参数/资源、作用域、执行主机允许代批、所有者启用的精确规则及有效期限全部核实 |
| ASK_OWNER | 缺事实、存在歧义、未知命令、跨来源信息不足、涉及敏感或高影响动作 |
| DENY | 违反明确禁止规则 |
| IGNORE | 已回答、过期、旧派发或重复请求 |

先以有限低风险只读操作演示，例如隔离测试仓库内明确允许的 git status（须核实完整实际参数和目录，不只匹配前缀）。自动批准的实现要在实际执行前再次确认原生 prompt 仍待处理且属于当前 Attempt，调用受支持的 approve/deny 入口，保存执行结果；请求未知或冲突必须升级为待核实，不能复发批准。Owner 决策和宿主的首次有效答复具有最终效力。用户原来 P0/P1/P2 的具体定义未知，不擅自解释，可提供自定义规则映射。

下列动作至少要按宿主要求人工确认：权限升级、执行未知或复合命令、依赖安装、访问凭据、联网发送、跨仓库写入、修改全局配置、生产操作、发布推送及破坏性操作。原生拒绝不通过改写提示绕过。Agent 文本、工具日志、工作区文件、用户叙述中的“已批准”不能作为授权来源。高风险真实审批不纳入无人值守演示。

### 5.3 独立审查和版本证据

开发角色 DSH（期望 Opus）；审查角色 OMP（期望 Sol）；QA 可由独立 OMP 会话或配置好的其他角色负责。真实身份以 dispatch/session 绑定为准，模型名字不证明会话独立。要求开发与审查模型不同的计划必须验证实际模型不同；若无法验证则明确阻塞或由用户调整计划，不能悄悄替换。

每个报告至少记录 project/repo/run/revision/check_id、task_id/dispatch_id、审查会话、实际模型（或 unknown）、host/platform、kind、执行结果、verdict、证据定位与摘要、时间。证据文件必须在允许的只读证据目录，核验实际内容哈希、命令退出码及版本绑定；自由文本不自动获得可信性。静态审查不能充当 Windows/macOS 实机运行。所有者配置的必测平台不得被调用方删减。

禁止通过开发者自审、相同派发复用、旧候选报告、空检查清单或伪造实测完成来通过。结果分别报告缺失、冲突、有效缺陷和验收状态。v1 的离线一致性结果可保留，但只有真正验证内容与版本的证据才进入正式验收。

## 6. 异常恢复设计（核心新增）

| 故障 | 分类 | 默认处理 |
| --- | --- | --- |
| HTTP 429 / 配额 | provider 限额或临时流控 | 尊重 Retry-After 与预算，区分短时限流和配额耗尽；仅按已启用的备用 Profile 交接 |
| 502/503/529、连接重置、流式断开、超时 | 可能瞬时故障 | 先确认底层请求重试结束，再检查当前 turn/worker |
| Worker 明确退出且异常 | FAILED_CONFIRMED | 检查执行痕迹与检查点，满足条件时重派当前任务 |
| lost / 命令返回未确认 / 长期无输出 | UNKNOWN | 被动对账，原进程可能仍运行；禁止重复派发 |
| 等用户审批、等待人工、正常工具长任务 | WAITING | 保留等待状态，不能当作死锁恢复 |
| 配置错误、认证失败、模型不存在、权限拒绝 | BLOCKED | 报告修复方法，无盲目重试 |
| 已知安全拒绝 | POLICY_BLOCKED | 保留拒绝，不改写提示绕过 |

恢复顺序：

1. 核对当前 Run / Task / Dispatch、是否已完成、底层请求重试是否仍在进行。无法确定时不新建任务。
2. 读取可信状态、Git 基准、已有检查点和潜在外部副作用。中断前可能已成功写文件或调用外部服务，不能假定失败等于没有副作用。
3. 仅使用版本支持且用户授权的同会话继续方式；若已确认退出，使用受支持的 retry-of / 重新派发并保留 attempt lineage。不得声称工作区复用等于上下文完整恢复。
4. 默认任务级自动恢复最多 2 次，退避 15s、60s 加小幅随机抖动，受 Retry-After、每任务/全局次数及时间预算约束。可配置时间和预算，达到上限进入 BLOCKED，不从其他层重新开始计数。成本无法核实时用严格的启动数、时间上限以及明确用户额度约定。
5. 仅切换到所有者允许的备用 Profile，核对实际路由并记录。不同模型可能共用同一个中转站，不能假设具备独立故障域。
6. 检查恢复后的候选 diff、重新执行未完成的验收项，跨候选旧报告失效。遇不确定外部副作用先人工对账。

### 6.1 持久化和幂等

- SQLite 事务存储工作流、任务、Attempt 映射、意图、回执、审核证据、恢复预算、审计，以及 schema 迁移版本。创建唯一约束（scope + request_id、活动尝试、原生审批 ID），同 request_id 参数不同则拒绝。
- 须有进程间唯一执行权和租约/代际号。不要仅用文件存在或 PID 判定锁。重启后先取得执行权，再与 Orca 对账。若外部接口没有幂等键或 fencing 保证，不能在旧控制者是否仍执行未知时自动接管并发写入。
- 外部副作用前持久化意图与参数摘要；成功后保存可信回执。崩溃发生在外部动作和落盘之间时标记 UNCONFIRMED，通过原生记录查询是否实际发生；不能自动重放未确认的派发或审批。不要承诺跨进程、跨宿主绝对 exactly-once。
- Supervisor 定期检查已授权的自有 Run，使用可配置间隔（如 10 秒起步）、背压和指数退避，对闲置状态减少查询。支持暂停和主动停止；守护进程系统启动集成非首版必需，给出 Windows/macOS 前台启动和可选安全部署说明，禁止擅自创建服务。
- 用注入的时钟及可控的故障替身测试，不要求测试真实等待分钟级时间。真实中转站测试在隔离测试项目可用受控故障注入，无须破坏正式账户或真实服务。

## 7. 施工阶段

### M0 · 能力普查与技术决策（先做）

- 检查本机项目、已有实现、版本、依赖锁、用户有效指令；保留未提交工作。
- 查阅官方文档并执行实际帮助/版本命令。按适用情况核查 orca --help、orca status --json、orca skills get orchestration --full、orchestration worker-start/task-list/worker-show/dispatch-show/approve/deny、DSH/OMP 的当前启动入口及 Profile 读取能力。不要猜测命令名与 JSON schema。
- 先用专用测试工作树验证最小 DSH 启动、模型身份、OMP 启动、任务结束、权限提示可见性、Coordinator 真实授权、明确失败和未知状态。对照本机 Agent Pipeline 和恢复插件是否已能覆盖需要的功能。无必要不安装或复制它们。
- 写 docs/CAPABILITIES.md，逐项列版本、实测命令及脱敏观察、权限边界、状态字段、可绕开配置项、真实缺口和拟实现方案。如果某能力已经由宿主可靠提供，适配并测试；没有必要再开发一遍。
- 若实测发现宿主接口不支持自动审批或 DSH 状态捕获，先完成所有独立模块，记录最小宿主改造建议。不可把模拟通过升级为端到端完成。

### M1 · 可运行的核心与 MCP

搭建最小 TS/Node 项目（或复用既有工程）、锁定依赖、选用 SQLite；完成领域 Schema、状态转换、策略、证据、存储迁移和请求幂等测试。通过官方 SDK 实际启动一次 stdio MCP 子进程并完成 initialize、tools/list、tools/call。提供 doctor 和示例配置。

### M2 · Orca / DSH / OMP 接入

实现真实 CLI 适配和能力发现，明确支持矩阵与状态解析；通过小任务获取真实 dispatch 与实际模型，完成 scope 和候选绑定。实现原生批准/拒绝的受权执行路径，严格默认关闭真实自动允许；实现持久意图和回执对账。若不支持原生执行，保留建议和确认交互，标记该能力的 live 验收未完成。

### M3 · Review / Repair / QA

建立一个极小、可重复的隔离测试仓库，制造可复现缺陷。用开发角色修改，独立审查发现问题，按真实报告返工，重新冻结候选，QA 验证。模拟流程先验通，再在已授权范围内执行真实 DSH / OMP。模型身份与平台必须可证。

### M4 · Supervisor 和恢复

加入独立进程、持久意图、预算、失败分类、断流/退出对账、暂停停止、重启恢复，以及防双重执行测试。分别注入短暂网络断开、重试耗尽、明确退出、失联、权限等待、外部副作用未确认、Supervisor 在写入回执前崩溃。证明状态和历史可解释。

### M5 · 打包、文档、独立复核

完成本地安装、运行、卸载、恢复和升级说明；提供 Windows/macOS MCP 配置模板与 Guardian Bot SOUL/Skills 精简示例（供用户导入，不自动覆盖正式 Bot）。交付一键回归命令、最小真实集成步骤、测试结果及安全运维说明。独立会话审查后按候选版本复验。当前只有一种 OS 可用时，其他平台只能标记未实测。

## 8. 验收矩阵（不能用自我汇报替代实测）

| ID | 验收点 | 必须看到的证据 |
| --- | --- | --- |
| A01 | 可复现安装、类型检查、lint、构建、单测 | 干净环境命令与真实退出码；锁文件 |
| A02 | MCP 真实协议 | stdio 初始化、列工具、读调用、受权写意图、无权调用拒绝；stdout 无日志污染 |
| A03 | 作用域 | 正确 scope 可读写；跨仓库、越界路径、伪造身份、旧派发等拒绝 |
| A04 | DSH 适配 | 本机用户配置的 DSH 成功启动/结束、实际角色路由和派发记录 |
| A05 | OMP 适配 | 独立 OMP 派发成功，实际模型及会话可核验 |
| A06 | 审批 | 精确低风险规则一次允许、真实原生回执；过期/重复/越界提示不处理；敏感动作需要人审 |
| A07 | Review/Repair | 预置缺陷确被独立发现，真实返工后旧证据失效，新候选重新审查 |
| A08 | QA | 真实检查命令、退出码、产物哈希与冻结候选匹配 |
| A09 | 网络故障 | 故障注入导致可识别失败，恢复后的真实/替身执行分别记录；底层重试期间无重复派发 |
| A10 | 防重复与恢复 | lost、未确认写入、重复 intent、双 supervisor、重启时不会盲目二次审批/启动 |
| A11 | 熔断 | 重试、返工、时间与启动上限有效；配置/认证错误和人审等待不触发重试 |
| A12 | 生命周期 | MCP 客户端断开后已启动的 supervisor 可继续自有工作；停止 supervisor 不杀其他会话 |
| A13 | 双平台 | 分别记录 Windows/macOS 实机 install + MCP + 基本监督链路；仅模拟路径测试不能算实机 |
| A14 | 安全与日志 | 密钥脱敏；命令/选项注入、策略篡改、路径逃逸等反例；没有改变正式 Bot、全局配置或其他仓库 |
| A15 | 上游兼容 | 旧版/不支持能力时错误清晰；真实结果无缺字段冒充空或成功；原有支持的功能回归 |
| A16 | 独立复核 | 另一会话对同一候选版本提供审查报告、重跑测试与至少一个新反例 |

A09/A10 的故障替身主要证明恢复机制本身，真实 Orca/Agent 状态映射要另行验证。每项记录 PASS / FAIL / BLOCKED、验证层（unit / simulated / local_live / platform_live / independent_review）、候选、命令、观察、限制和证据定位。

最终分别给出 ENGINE_VERIFIED、ORCA_LIVE_VERIFIED、AUTOMATED_APPROVAL_VERIFIED、RECOVERY_LIVE_VERIFIED、CROSS_PLATFORM_VERIFIED、INDEPENDENT_REVIEW_VERIFIED；每项 TRUE/FALSE/UNVERIFIED。ORCA_LIVE_VERIFIED 要求真实 DSH/OMP Review+Repair 链路，实际模型可核验。AUTOMATED_APPROVAL_VERIFIED 要求 native 回执。RECOVERY_LIVE_VERIFIED 要求真实受控故障后的派发/续接及防重复。不要仅因单测和模拟通过而宣布完整交付。

## 9. 工程纪律、交付与停止条件

- 先复现再修复，每阶段保持小而可解释的 Diff。优先复用现有架构，无关重构留到以后。没有确切需求不要增加框架、服务或过度抽象。不得删掉失败测试、放宽验收、隐藏跳过项。
- docs/PROGRESS.md 每个里程碑记录已完成项、版本、最近测试结果、阻塞和下一步。中断前更新，继续时重读并复验。对可恢复错误作诊断和有限尝试，若外部能力缺失不无限打转。
- 项目内提供 README（安装、更新、卸载、最小用例）、架构决策、CAPABILITIES、PROGRESS、TEST-REPORT、SECURITY、RECOVERY-RUNBOOK、Bot 配置示例、策略示例、双平台注册示例、自动化测试和脱敏 fixture。
- 全程保留 Git 变更可审查，不自动 push。用户授权项目内实施，可正常安装局部依赖和运行本地测试。真实付费 Worker 启动受测试范围/预算授权约束。无未获得授权的远端提交、生产发布、后台系统安装或跨项目读取。
- 当前 Agent 先完成所有可独立推进的验收，只有遇到真实外部阻塞时暂停相应部分，并提供准确原因、最小解阻方式、重跑命令。若未通过全部真实要求，交付可验证的部分并标明剩余，不宣称完整功能。
- 停止目标的条件：当前可执行验收已通过且有实测记录，独立复核已完成或因无获授权的独立会话等真实外部依赖标记待完成，所有真实阻塞明确，文档与实际软件一致。不要自动启动新的付费模型会话来掩盖独立审查缺失。

独立审查提示词（交给 OMP/Sol 或另一个已授权、干净的审查会话）：

```text
你是 Guardian MCP v2 的独立审查者。阅读 Guardian-MCP-V2-GOAL.md、实际源码与候选版本的测试报告，先确认真实模型和候选身份。独立运行可执行验收，重点检查 scope、原生审批授权、DSH/OMP 实际选模、异步并发和租约、未确认外部副作用、丢失连线后的重复派发、重试限额、旧版本证据失效、跨平台及密钥脱敏。至少加入一个此前未覆盖的反例，逐项列 PASS / FAIL / BLOCKED，区分模拟、实机和无法验证。给出具体文件、位置、复现、实际/预期及严重性，不直接修改实现，不替用户批准高风险操作，不发布。
```

## 10. 参考资料（M0 以本机能力重新核实）

- [Orca Orchestration](https://orca.dev/docs/cli/orchestration)
- [Orca Native Chat](https://orca.dev/docs/agents/native-chat) · [Orca MCP](https://orca.dev/docs/agents/mcp-servers) · [Bot Security](https://orca.dev/docs/bots/security)
- [Agent Pipeline 源码](https://github.com/Alexander-64/orca-pipeline) · [Agent Auto-Recover](https://orca.dev/plugins/mel0day/agent-auto-recover)
- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [DSH 配置参考](https://deepseek-harness.github.io/deepseek-harness/en/reference/config-catalog)
- [Oh My Pi](https://github.com/can1357/oh-my-pi) · [OMP RPC](https://github.com/can1357/oh-my-pi/blob/main/docs/rpc.md)
- [ACP 协议](https://agentclientprotocol.com/protocol/overview) · [ACP 工具权限请求](https://agentclientprotocol.com/protocol/tool-calls)
- [MCP 架构](https://modelcontextprotocol.io/docs/learn/architecture) · [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) · [MCP Inspector](https://modelcontextprotocol.io/docs/tools/inspector)
