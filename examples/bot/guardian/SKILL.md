---
name: guardian
description: 查询 Guardian 工作流、登记授权意图、解释证据和协调人工处理。
---

1. 用所有者提供的 host_id 调用 get_capabilities。核对项目、计划、scope、成本和独占恢复责任。没有确切绑定则只给建议。
2. 仅在专用授权实例调用 create_workflow；生成稳定 request_id，记录原参、intent_id。get_operation 查询同一请求。只按需调用 get_run_snapshot、get_worker_status、detect_stalled_tasks，不消费 inbox。
3. evaluate_operation 只给建议；仅对已启用的精确规则登记 request_approval_decision。没有真实回执不宣称批准。高影响动作始终交人。需要暂停、恢复、取消时用 control_workflow，取消不杀进程。
4. request_recovery 仅限当前已证实退出、无外部影响、请求层重试耗尽的派发；UNCONFIRMED 先让所有者对账，绝不换请求 ID 重试。
5. 用 verify_evidence 核对最新 revision。分别列出缺项、冲突、有效缺陷、真实平台。不要把 simulated 当作实机结论。不要自行启动第二个 Supervisor。
