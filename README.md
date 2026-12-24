# Guardian MCP v2

单机、单个受信项目、每个专用 Run 一个状态目录。MCP stdio 负责查询与登记意图，前台 Supervisor 独立消费。**默认只读，不是已经打通的无人值守 Orca Bot。** 当前验证范围见 [测试报告](docs/TEST-REPORT.md)，宿主限制见 [能力普查](docs/CAPABILITIES.md)。

## 运行环境

已验证平台：macOS darwin arm64。Windows 未实测（A13 BLOCKED）。

| 组件 | 版本 | 说明 |
|---|---|---|
| Node.js | **24.24.0** | 见 `.node-version`；测试使用内置 `node:sqlite`，不需要外部数据库 |
| npm | **11.19.0** | 本机回归时实测的版本；不同 Node 24 补丁版可能附带不同 npm，只需满足安装 optional dependencies 即可 |
| Orca CLI | **1.4.316** | `orca --version` 核实；`local-live` 验证需要安装 |
| DSH | **0.3.0-rc.1** | `dsh --version`；ACP stdio 适配层，真实派发的解阻前提之一 |
| OMP | **18.13.1** | `omp --version`；本机 Orca `agent models` 目录默认项为 claude-opus-5-5（非目标 Sol），真实 Review 链路待解阻；OMP 18.13.1 自身的默认模型目录可能不同 |
| SQLite | **3.54.1** | Node 内建，无需单独安装 |

其他版本未经测试。Node 26.x 预装于本机但项目锁定 24；通过版本管理器（fnm/nvm/volta）切换后再安装依赖。

## 本地安装与回归

需要 Node **24.24.0 LTS**（`.node-version`）、npm、Git。选择该版本后在仓库根运行，macOS 终端与 Windows PowerShell 均可逐行执行：

```text
node -v
npm ci --ignore-scripts --no-audit --no-fund
npm run check
node dist/tests/candidate.js
```

`check` 顺序执行类型检查、Biome lint、编译及 Node 测试。使用 node:sqlite，不用外部数据库；Biome 使用 npm 按 OS/CPU 安装的预编译包，勿省略 optional dependencies。不要从不可信项目执行安装、使用其 node 或加载其配置。macOS arm64 已执行；Windows 未实测。`.runtime` 仅为本机临时 Node，不属于交付依赖。

安装 Orca CLI 后可再做**无付费派发**的本机验证。传入选定版本 CLI 的绝对路径；`agent models` 可能打开宿主临时发现会话。脚本使用临时受控配置、默认 `dispatch:false`，只读 Orca，启动/关闭自己的 MCP 和 Supervisor，删除本次临时数据。

```sh
npm run local-live -- "$(command -v orca)"
```

Windows 使用 `npm run local-live -- 'C:\Tools\Orca\orca.exe'`（替换为实际路径，不能传 .cmd）。

## 专用配置

不要在开发候选或审查仓库内存放所有者目录。仅支持同一受控本机、同一个本地文件系统上的单份状态库；不用共享盘、克隆状态或多个实例各自指向不同数据副本。不要用本仓库做业务 Worker 的目标。

1. 所有者在测试账户创建受控绝对目录 `STATE`（POSIX 0700），创建 `evidence` 子目录（0700），复制 [owner.json](examples/owner.json) 到 `STATE/owner.json`（0600）。Windows 使用本地 NTFS 目录，所有者为本人，仅本人、SYSTEM、Administrators 可访问，继承也必须满足。配置中使用真实规范路径；Windows JSON 反斜线双写，平台 `win32`。
2. `root` 指向单独测试仓库，`orca` 指向项目外受信 CLI。用 `orca worktree current --environment local --json` 精确核对 `hostId/projectId/repoId/id/path`；`workspace_id` 是整个 `repoId::path`。仅指向本工作流独占、由所有者合法创建并绑定的空 Run；`orca orchestration run-current --environment local --full --json` 为空不能派发。不要复用其他协调者的 Run。可使用模板假 ID 和 `dispatch:false` 验证纯本地登记；不得据此声称有原生 Run。
3. `project_ref`、`allowed_plan_id` 为本地固定别名。`profiles` 的 `account` 是非敏感别名，`provider` 可选，真实派发需填写与目录一致的 provider 和 model，不能存密钥。用 `profiles` 查看匹配结论；不会替你改默认模型。若配置 OMP 独立 worktree，设置 `reviewRoot` 为同 repo 已注册的独立规范路径，必须与冻结候选内容一致并由宿主提供权限隔离。`checks` 和预算在首次打开数据库时锁定。
4. 默认 `writes:false` 只列 7 个读工具；仅在访问受限的**专用**实例且首次建库前可设置 `writes:true, dispatch:false`，列出全部 11 个，Supervisor 只作本地登记，等待 `requires_coordinator`。不要把写实例暴露给通用 Bot/Worker。`dispatch:true` 独立控制原生操作，当前缺少实际模型和会话证明、结构化审批和回执关联，**不要在正式项目开启**。原生权限不由本配置授予。

`checks[].command` 是所有者要求核对的完整参数数组，不是 MCP 可调用的任意命令。示例仅对应 `math.cjs` 加法样例。测试替身用固定 Node 子进程实际执行，生产适配不从工作区文件、模型自报或 MCP 参数生成可信报告。

```text
node dist/src/cli/main.js config validate STATE
node dist/src/cli/main.js doctor STATE
node dist/src/cli/main.js profiles STATE
node dist/src/cli/main.js serve STATE
```

`STATE` 替换为绝对路径并按 shell 引号规则传入一个参数。`serve` 是客户端启动的 stdio 进程，不接受交互终端文本。另开受控本地终端运行监督服务（前台，不自行安装服务），从第三个终端查询或控制：

```text
node dist/src/cli/main.js supervisor start STATE
node dist/src/cli/main.js supervisor status STATE
node dist/src/cli/main.js supervisor pause STATE
node dist/src/cli/main.js supervisor resume STATE
node dist/src/cli/main.js run status STATE
node dist/src/cli/main.js audit export STATE
node dist/src/cli/main.js supervisor stop STATE
node dist/src/cli/main.js reconcile STATE
```

stop 是协作请求，先等前台退出再 reconcile；不杀 Worker。`supervisor pause` 暂停整个消费循环，与 `control_workflow` 的工作流暂停不同。

## 注册与最小请求

手动替换 [macOS](examples/macos.mcp.json) 或 [Windows](examples/windows.mcp.json) 模板中的 Node、脚本、状态绝对路径。在测试环境 Orca Settings → MCP servers → Custom server 粘贴 `mcpServers`。默认可能共享给其他 Agent，先使用只读配置，确认 Agents / Workspaces、未来工作区、进程共享范围。Bot 的 Tools → Your MCP servers 默认关闭；无法保证受众时不要注册写实例。仅将 [SOUL](examples/bot/SOUL.md) 和 [Skill](examples/bot/guardian/SKILL.md) 导入隔离测试 Bot，不覆盖正式 Bot。参考 [Orca MCP](https://orca.dev/docs/agents/mcp-servers)。

在授权客户端调用 `get_capabilities`：`{"host_id":"local"}`。写实例调用 `create_workflow`：

```json
{"project_ref":"demo","allowed_plan_id":"review-qa","objective":"修正隔离样例的加法并复测","request_id":"demo-001"}
```

返回 `data.intent_id`；`get_operation` 用配置里完整 `scope` 对象和这个 `intent_id`，`get_run_snapshot` 用同一 `scope`。同请求同参数返回同 ID；变参冲突。`REGISTERED` 仅说明本地登记。任务、审批和恢复契约以 `tools/list` 为准；示例见 `tests/contract/mcp.test.ts` 和 `tests/integration/recovery.test.ts`。

审批或恢复写预检若确认当前派发已遭安全拒绝或认证等终态故障，MCP 返回 `isError:true`，`error` 为 `POLICY_BLOCKED` 或 `BLOCKED`，同时保留 `data.intent_id`、`data.status="rejected"` 和分类回执。用原 ID 查询或原请求重放，不要改 ID 重试。该回执不是原生审批答复。`resume` 不解除终态阻塞。

## 更新、回退、卸载

先暂停并对账，停止服务和客户端，保留完整受控状态目录、旧源码和锁文件。新目录按上面命令安装、验收，再切换客户端脚本路径；不支持的 schema 拒绝启动。不要用旧快照覆盖已出现外部动作的状态。卸载仅移除本人测试注册及前台进程，核实无待对账项后按留存策略归档数据，删除专用安装目录。不改全局 npm、正式 Bot、其他 Run 或远端。

[架构](docs/ARCHITECTURE.md) · [安全](docs/SECURITY.md) · [恢复手册](docs/RECOVERY-RUNBOOK.md) · [进展](docs/PROGRESS.md) · [复核](docs/INDEPENDENT-REVIEW.md)
