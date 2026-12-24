# 施工账本 · Guardian 2.0.0

恢复先读任务书、本文件、CAPABILITIES、TEST-REPORT（生成后），核实本机版本，按 README 回归；先查 supervisor status 和未确认意图，不自动另起控制器。

- M0 完成只读普查：Orca 1.4.316 / DSH 0.3.0-rc.1 / OMP 18.13.1。帮助、模型目录与工作区实测见 CAPABILITIES。父工作区不匹配、无自有 Run、未授权计费、OMP 默认非 Sol，真实派发/权限回执阻塞。下一步 M1：锁依赖、核心、SQLite、协议测试。
- M1：Node 24.24.0、SDK 1.32.3、SQLite schema 1。首次 typecheck 收窄失败、lint 两项失败已修；`npm run check` 退出 0，7/7（含 M2 初步契约），SDK 子进程可列 7/11 个工具，未授权写入拒绝。下一步实测 doctor 与 Profile 适配。
- M2：`npm run check` 8/8；只读 `doctor` 退出 0，workspace_match=false，installed=[dsh,omp]，真实 `run-current --full` 的 result.run=null；模板 `profiles` 未指定 provider，两角色 MODEL_UNVERIFIED。原生成功 JSON 仅按公开源码做严格子集校验，真实 A04–06 未通过。下一步 M3 隔离缺陷，M4 集成持久副作用和对账。
- M3：`npm run check` 9/9，临时 Git 仓库模拟 DSH/OMP，独立 Node 子进程发现 2+3=-1；返工后重新审查并执行 QA，exit 0，候选 e1745075…，旧证据/冲突/篡改均拒绝。非真实模型。下一步 M4 调度、租约、故障注入。
- M4：SQLite 独占锁 + 代际、意图 WAL 语义（非 SQLite WAL 模式）、失败对账、预算退避、独立前台服务。先复现锁文件 0644、时间边界漂移及首个 MCP 审批缺会话，分别改为独占 0600 创建、相对已持久时间断言、重新验证可信会话。`npm run check` 21/21，`local-live` 真实 Orca 只读探测及 MCP 断开后 Supervisor 消费、暂停/继续/停止通过，starts=0。下一步 M5：冻结源码和测试、独立复核、交付说明。
- M5 进行中：候选 `8bb5bafe…` 干净目录 `npm ci --ignore-scripts --no-audit --no-fund` 与 `npm run check` 退出 0，21/21。已送本地只读工程复核，不等同 A16。新增相互矛盾的 safety + waiting 反例先失败；拒绝优先并强化 liveness，需重跑最终候选。
- M5 复核：两份本地独立工程意见均发现实质问题。恢复反例批次最初 8 失败、修改后 16/16；证据反例 5 失败、修改后 E2E 6/6。已修复冻结错误重派、取消结算、二次校验、会话漂移、检查内容及执行快照绑定、QA 失败路径。继续锁定最终候选与复验。
- M5 候选 C `249735edd1de6e58b49edecfe18740f1570667213062e697abefad55b56a3018`：macOS arm64、Node 24.24.0、SQLite 3.54.1，干净与开发目录 `npm run check` 39/39，0 跳过，`local-live` 退出 0，MCP 注册模板 JSON、策略模板和本地文档链接已检查。适配层额外临时 CLI 替身试验通过，非原生写证据。独立复核对 C 分组复验中。
- C 补充实测：SDK 只读工具取回真实 Orca 版本与安装 ID，无权写入拒绝；`Orca.ready()` 工作区不一致拒绝；`profiles` 实测开发目录匹配、审查目录不匹配。无原生写操作。
- 第二轮 FinalRecovery：C 的 integration 24/24，通过之外的新反例失败。施工者复现：重派前二次 observe 抛 TIMEOUT，原逻辑永久 blocked。需保持被动对账、重新冻结并复验。
- 第二轮 FinalReview：C 的其余 15/15，新增 MCP 首次会话未持久化反例失败；施工者复现并修复。候选 D `c0188fdafc8930b5e88fff167ffdb15de023e04c7994b12a57457194d5b99794`：`npm run check` 工作目录与干净安装 43/43，0 跳过，`local-live` 退出 0，两个独立反例复验通过。
- D 的审批证据复核通过，恢复审查又发现二次观察返回安全拒绝/认证失败会丢失终态。修复前四个交叉场景均失败，统一观察后四个均通过。候选 E `2f6fbe0ab184cd39cf19fdb15b8e9fd46dc8b42f12977faa406ad223f804211a`，`npm run check` 45/45，干净安装、`local-live` 均退出 0；继续以 E 为唯一交付候选。
- E 最终复核：FinalReview 15/15，FinalRecovery 30/30，均核对同一候选；额外双连接 provider 漂移、查询超时与取消竞争等均通过。A16 本地独立工程审查通过。源码、文档、模板、测试见 README；源码 ZIP 位于 `dist/guardian-mcp-2.0.0-source.zip`。
- 恢复入口：先运行 README 安装、`npm run check` 和候选命令。真实 A04–07、A09 原生恢复、A13 仍缺专用注册项目、预算、合法 Coordinator、实际路由/会话/结构化授权及回执、Windows 环境。按 RECOVERY-RUNBOOK 先取脱敏自有样本，再补原生解析和实测。未启动计费 Worker，未注册正式 Bot，未更改全局或推送。
- A11 补充反馈：在 E 上用独立 SQLite 连接和模拟宿主复现。审批预检 safety 返回 AUTH_REQUIRED，恢复预检 auth 返回 UNCONFIRMED，均无拒绝记录；重启后 disconnect 会把 d1 重派成 d2。E 的 A11 结论失效，正在处理写预检事务和并发旧读。
- 候选 F `44296e9bba5b789a3f4c2809e23f83d242cabe7b64a80987e409e0ebc87c8afb`：新增六项回归，修复前五项失败，错派发/超时对照通过。初版写保护误阻止已取消运行的回执对账，拆分 cancelled 与 blocked 条件后 recovery 28/28。原始两条反例重启后均维持 blocked、1 次启动。开发与干净目录 `npm run check` 均 51/51，`local-live` 退出 0、starts=0，独立工程复核中。
- 候选 G `0436b97be6f2d9917ddc3fe8eb3a4ce428fb49ec4858fcf070d773f94132b752`：PreflightReview 识别两条 P2 缺口：同因阻塞旧读可把 retryAt 写回（Controller.block 未清除字段）；Supervisor 队列结算回执缺少 stage，重放不报错。修复后新增两条回归覆盖退避不变断言和阶段一致映射，`npm run check` 53/53，干净安装、`local-live` 均退出 0。FenceReview 36/36 通过，A16 待新一轮复核。
- 候选 H `4bfbf7f7bc0f90cb579ca4147c2a2568ae56e2873d05c401b0d4d1c2972846c8`：FinalReviewG 识别升级兼容问题：旧 E/F 时代 blocked 流含退避字段，G 的新保护在首次 tick controls()→save() 时抛 CONTROL_PENDING，导致 Supervisor 永久 passive retry。修复：在 tick() 读取 flow 后立即对 blocked/cancelled 状态删除退避字段，作为旧格式迁移；旧库冒烟验证通过，53/53，local-live 退出 0。A16 待 H 上新一轮独立复核。
- 候选 H 复核通过：FinalRecoveryH 独立核对 H 哈希一致，`dist/tests/candidate.js` 42 文件匹配；integration 38/38 退出 0；另用一次性脚本验证事务回滚边界（TEMP TRIGGER 强制 UPDATE meta 回滚期间 pause 保持 queued、旧退避字段保留；DROP 后 tick 规范化并结算 pause；第二连接恢复 retryAt 被 CONTROL_PENDING 拒绝；resume+90s 仍 blocked、starts=1、retries=0），退出 0。结论 correct，置信度 0.96。A16 升级为 PASS，INDEPENDENT_REVIEW_VERIFIED=VERIFIED_H。真实 A04/05/06/07/09/13 仍待原生环境。
