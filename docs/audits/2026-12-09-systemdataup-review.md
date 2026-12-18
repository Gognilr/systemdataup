# SystemDataUp 独立审计：先证明能恢复，再美化控制台

**审计日期：2026-12-09｜代码快照：[main@6c56c983](https://github.com/Gognilr/systemdataup/tree/6c56c983c260697523a42962cf0113ce0d34dfb9)｜审计分支：`work/systemdataup-audit`。** 本分支仅增加审计文档，不是修复版本、部署批准或生产安全证明。公开版不包含敏感下载入口、生产参数、凭据、攻击步骤；安全修复证据另交仓库所有者。

## 结论与边界

**保留 ASP.NET Core + PostgreSQL 的模块化单体、Windows Agent 和原生 ES Modules 控制台；不建议为了“像大厂”重写。当前不建议把本快照作为新的生产发布基线。** 最优先的理由不是页面外观，而是恢复失败后系统能否如实停在可处理的状态，以及值班员能否从界面区分“没有异常”和“我看不到数据”。本系统是集中采集既有备份、监控和交付的系统，不应把它本身描述为所有业务系统的备份引擎。

保留点：Core / Infrastructure / API / Shared 已分层；入库与校验已拆为独立工作队列；数据库迁移已编号至 V047；存在使用真实 PostgreSQL Testcontainers 的测试夹具；客户端、托盘与安装维护工具照顾隔离局域网。界面已有语义 token、深浅主题、键盘焦点样式、减少动效支持和可复用抽屉，并非一张需要推倒重来的管理模板。参阅 [文档索引](../README.md)、[项目结构（本次基线）](https://github.com/Gognilr/systemdataup/tree/6c56c983c260697523a42962cf0113ce0d34dfb9/src)、[前端设计原案](../UI-REDESIGN.md)。

**证据层级：** 阅读固定版本的关键链路和配置；复核同一代码快照在 GitHub 托管执行器上的结果；前端另做隔离合成场景检验。没有使用真实账号、备份、服务器或网络拓扑，没有对活动服务发起探测，没有做完整渗透、全量容量压测或实机恢复。下文 P1 指阻碍生产升级/可信结论，P2 指需排入最近迭代，P3 指维护改进，不指已发生安全事件。

## 1. 生产门禁与整改顺序

|优先级 / 编号|发现与影响|建议整改和通过标准|
|---|---|---|
|P1 · R1 服务端自恢复|控制面元数据库、运行密钥和角色凭据必须作为同一代恢复。停服、预备快照、数据库恢复、后续迁移是不同阶段；单个工具的事务不等于整个流程已经回滚。|优先采用临时库导入→迁移→凭据/业务探针→切换；空间不足时用显式阶段日志及已验证的补偿步骤。快照失败、数据库导入后迁移失败、重启时中断分别演练：只有旧或新一整代一致时才能启动服务；否则明确提示需人工处置，保全恢复材料。|
|P1 · R2 可取回 ≠ 可恢复|[恢复处理](https://github.com/Gognilr/systemdataup/blob/6c56c983c260697523a42962cf0113ce0d34dfb9/src/src/BackupMonitor.Infrastructure/Services/RestoreService.cs#L319-L356)的 Completed 对应服务端交付计量；[校验处理](https://github.com/Gognilr/systemdataup/blob/6c56c983c260697523a42962cf0113ce0d34dfb9/src/src/BackupMonitor.Infrastructure/Services/VerificationWorker.cs#L191-L231)验证存储文件的 SHA-256，不验证数据库能启动。下载过程中存储读取出错时，恢复者也需要能判定收到的是不是整包。|将“最近入库”“完整性通过”“服务端已发送”“终端已校验”“隔离恢复通过”分别显示时间与责任人。独立清单校验缺项、截断、错摘要均拒收；孤立测试机以虚构备份还原并做代表性业务读取，记录恢复点和实耗，测试不能从生产环境借数。|
|P1 · R5 回收站清理|还原、保留锁、自动与手动清理涉及数据库状态和磁盘两个系统。仅在物理操作之前读一次快照不足以保证刚确认还原的材料不会被继续清理；数据库后续写入失败也需要对账。这是静态风险，不是已发生数据丢失。|原子领取清理权，和还原/加锁共用状态门闩。先移入隔离区，状态和文件一致后再受控清空。合成并行操作、重启、存储/数据库短暂故障后，最多一个互斥操作成功，能找回确切状态。|
|P1 · S1 敏感导出|配置恢复材料与普通报告的保密级别不同。生命周期需要覆盖授权、存储、一次性领取、日志、到期回收；“有 ACL 或 HTTPS”并不代表所有阶段都满足要求。|把一次性领取和到期判定放到数据库原子条件；所有日志层统一脱敏；每份导出按唯一作业标识不可覆盖发布，后台作业与浏览器连接分开；合成标记不应出现在任一日志，不应产生两个有效领取，双作业及断线后应有独立、可查的成品/状态。密钥相关复核在私有材料进行。|
|P1 · Q1 CI 红灯|同一快照[原 main #30](https://github.com/Gognilr/systemdataup/actions/runs/39362417662)及[审计分支 #31](https://github.com/Gognilr/systemdataup/actions/runs/48238949139)均是 1 绿 2 红。后者 Linux API 编译通过，基础设施测试在运行测试前即因 Windows 专属项目触发 NETSDK1100；前端语法过、类名检查因 `picker-item-t` 未定义失败；Windows 四项编译过，不代表 Agent.Tests 或 UI 回归通过。|拆开跨平台测试项目和真实 Windows 集成测试，避免通过排除用例“刷绿”；Windows 加 Agent.Tests 与安装/维护烟测，Linux 跑 PostgreSQL 合成恢复并公布 tests/TRX；加固定 SDK 与浏览器交互测试，三通道都全绿再发布。[项目引用](https://github.com/Gognilr/systemdataup/blob/6c56c983c260697523a42962cf0113ce0d34dfb9/src/tests/BackupMonitor.Infrastructure.Tests/BackupMonitor.Infrastructure.Tests.csproj#L25-L30) · [CI 定义](https://github.com/Gognilr/systemdataup/blob/6c56c983c260697523a42962cf0113ce0d34dfb9/.github/workflows/ci.yml#L6-L63)|
|P1 · Q2 运行时停止支持|API/Agent 与 CI 面向 .NET 8；截至审计日其支持已于 **2026-11-10** 结束。这是维护风险，不是某个 CVE 或已受攻击的证明。|新服务端优先评估 .NET 10 LTS，建立当前包→新包→回退矩阵；自包含包必须由发布者重发运行时安全修补。针对项目提及的 Server 2012/2012 R2 单列兼容例外、隔离和退出日期，优先评估受支持采集机，不能把“能运行”标作“厂商支持”。[API](https://github.com/Gognilr/systemdataup/blob/6c56c983c260697523a42962cf0113ce0d34dfb9/src/src/BackupMonitor.Api/BackupMonitor.Api.csproj#L4-L19) · [部署前置条件](../../deploy/PREREQUISITES.md) · [微软生命周期](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core)|
|P1 · U1 值守假绿|[overview 聚合](https://github.com/Gognilr/systemdataup/blob/6c56c983c260697523a42962cf0113ce0d34dfb9/src/src/BackupMonitor.Api/wwwroot/js/views/dashboard.js#L249-L281)把四个附加来源失败转为空数组/null，但绿色总标题仅看待办数。“无待办”可以成立，“一切正常”过度承诺。|总览明确范围：显示“当前无已知待办 · 4 个来源未核实”，每个来源分清已知零值、无权限、未配置、暂时不可用与数据过旧；局部重试不覆盖最后成功时间。业务确无该能力的部署显示“不适用”，不误作故障。|

## 2. 架构与代码质量：哪里值得花工程时间

- **P2 · R3 交付记账的一致性。** 同一恢复请求由多个文件或 Range 续传组成；[结束处理](https://github.com/Gognilr/systemdataup/blob/6c56c983c260697523a42962cf0113ce0d34dfb9/src/src/BackupMonitor.Infrastructure/Services/RestoreService.cs#L319-L356)对累计字节、JSON 路径集合做读改写，[请求映射](https://github.com/Gognilr/systemdataup/blob/6c56c983c260697523a42962cf0113ce0d34dfb9/src/src/BackupMonitor.Infrastructure/Data/Configurations/OtherConfigurations.cs#L13-L36)没有相应并发令牌。使用唯一的（恢复单、文件）确认记录和原子终态转换，区分累计发送字节与唯一已校验文件；测试并行 A+B、重复 A、分段续传及交付/过期交错，任意顺序不应丢记录或复活终态。
- **P2 · R4 队列可靠性与可观测性。** [两条队列](https://github.com/Gognilr/systemdataup/blob/6c56c983c260697523a42962cf0113ce0d34dfb9/src/src/BackupMonitor.Infrastructure/DependencyInjection.cs#L97-L108)均为内存无界单读。恢复请求有数据库状态，但[启动扫描](https://github.com/Gognilr/systemdataup/blob/6c56c983c260697523a42962cf0113ce0d34dfb9/src/src/BackupMonitor.Infrastructure/Services/VerificationWorker.cs#L41-L93)失败只记日志，此处没有周期认领；不等于“所有作业没有持久化”。并且[恢复详情](https://github.com/Gognilr/systemdataup/blob/6c56c983c260697523a42962cf0113ce0d34dfb9/src/src/BackupMonitor.Infrastructure/Services/RestoreService.cs#L168-L175)直接取 Reader.Count，项目选择的 .NET 8 单读实现并未承诺支持 Count；不应让非关键数字使详情不可用。短期检查 CanCount、读不到就显示“排队中”；中期以数据库行作持久待办，分页认领、租约重试、退避，内存通道只唤醒。验收：启动时数据库晚就绪、工作者退出/重启、大量积压；无永久悬挂、队列内存受控、不重复交付，界面能区分等待、运行、失败。参考 [.NET ChannelReader 实现](https://github.com/dotnet/runtime/blob/v8.0.0/src/libraries/System.Threading.Channels/src/System/Threading/Channels/ChannelReader.cs)与[单读实现](https://github.com/dotnet/runtime/blob/v8.0.0/src/libraries/System.Threading.Channels/src/System/Threading/Channels/SingleConsumerUnboundedChannel.cs)。
- **P2 · A1 高耦合协调器。** [AgentWorker](https://github.com/Gognilr/systemdataup/blob/6c56c983c260697523a42962cf0113ce0d34dfb9/src/agent/BackupMonitor.Agent/AgentWorker.cs)约 2,950 行，包含注册/证书（1011–1189）、指令和预检（1259–1879）、上传（1965–2450）与升级暂存（2585 起）；安装端维护类也兼管备份、导入和服务生命周期。按状态独立提取身份/连接、发现/上报、上传和维护编排；先为输入输出契约建特征测试，再逐块移动。暂不引入微服务、消息中间件或更换数据库。本地文件与数据库无法天然共享事务，所有跨界操作明确预备、发布、补偿和人工接管状态。
- **P2 · A2 数据耐久不是产品截图。** 明确区分在线工作副本、异机/不可变副本和离线恢复材料；定期记录最近可恢复点、恢复实耗和最近一次业务抽样。只靠同主机仓库、在线校验、重复导出的文件数都不能证明可承受同机故障或恶意加密。这里是部署验收要求，不声称真实现场没有异地副本。[CISA 备份与恢复建议](https://www.cisa.gov/sites/default/files/2023-06/stopransomware_guide_508c.pdf#page=5)
- **P3 · Q3 知识入口。** 现有设计索引和历史审查值得保留。建议根 README 简述支持矩阵、当前发布/兼容版本、角色与信任边界、测试命令、恢复责任人角色、修复记录；历史清单和当前验收门禁分开。不要把真实账号、地址或业务备份放入共享样例。

## 3. 界面独立检查：把控制台做成值班工具，而非展示大屏

**观感判断：** 现有页面有专业底子：中性背景、克制的强调色、待办优先、备份时序矩阵和相对统一的抽屉，适合内网长期值守。它距离成熟企业产品的差距，是数据缺失时会说错话、小屏内容被遮挡、确认框和刷新打断键盘操作，不是缺渐变、毛玻璃或更多图表。建议选择“紧凑、安静、可追溯”的方向，而不是模仿任何厂商品牌。

以下是**Chromium 158.0.8127.0 实际渲染 + 虚构 API 响应（DPR 1，简体中文，减少动效；1440×900、390×844；下表为浅色实测）**的前端检查；能验证现有视图逻辑、布局和键盘表现，不能验证生产数据、权限、真实系统负载和触屏设备。源文件均位于 `src/src/BackupMonitor.Api/wwwroot/`。

|优先级|合成场景与实际观察|修改 / 验收|
|---|---|---|
|P1 · U1 状态可信度|0 台、0 任务、无入库，或四个附加源同时不可读，页顶依旧为“✓ 一切正常 · 刚刚”；核心请求失败则已有保留快照的逻辑。见 `js/views/dashboard.js:54–62,249–294`。|首次使用显示“尚无监控对象”，局部失联显示“部分数据未更新”；总状态不能把“刷新过浏览器”当作“所有来源都新鲜”。见上节门禁。|
|P1 · U2 磁盘快满被弱化|1000 GiB 卷仅余 10 GiB，备份库占 50 GiB。页面主条是“库占卷 5%”，而卷实际占用 99%；5% 算法本身没错，主图的视觉含义容易使值班人误看安全。见 `js/views/dashboard.js:122–135`。|主条显示“卷已用 990/1000 GiB（99%）”，旁注明剩余 10 GiB；备份库占 50 GiB 作为独立值。容量临界时强调剩余空间和建议动作。缺容量上报时不算 0%。|
|P2 · U3 窄屏|390 CSS px 下侧栏 224 px、正文仅退让 56 px，约 168 px 叠盖；标题所在点被侧栏截住。见 `js/app.js:72–74`、`css/base.css:98–105`。|宽屏固定导航；窄屏默认隐藏，显式菜单开启临时覆盖层，关闭后交还焦点；390px 与 1024px、100%/200% 缩放，正文标题和主要动作不遮挡，允许数据表单独横向滚动。|
|P2 · U4 确认框与焦点|通用确认框打开时焦点仍在背景主题按钮，Tab 继续在背景，dialog 无可访问名称；抽屉已实现焦点处理，可以复用。见 `js/ui.js:710–756,858–893`。|统一 Dialog/Drawer 基础控件：有名称、背景不可操作、Tab 限域、Esc 按语义取消、关闭回到触发源。不可逆动作首焦点放安全选项、说清对象和数量。|
|P2 · U5 刷新和表单|同一轮询路径触发后重建概览 DOM，聚焦“查看全部”的用户被送回 BODY；登录表单两控件无关联标签，通用表单/提示也缺少可靠的标签和状态播报。见 `js/views/dashboard.js:12,270–285`、`js/views/auth.js:52–53,89–91`、`js/ui.js:493–500,779–801`。|只更新变化的数据单元，保留焦点、选择、滚动；输入有持久关联标签，错误可定位，关键结果可被读屏听见且不重复抢焦。不因本轮失败就把旧数据改成零。|

**三块可落地的产品设计：**

1. **概览首屏 = 下一步工作。** 顶部只放风险摘要与证据时间，例如“2 个任务超过窗口；1 个来源待核实”。下方按影响与时限列最重要三项：对象、错过哪个恢复点、最近可信时间、推荐操作。点开一项直达已筛选客户端/备份集并保留返回位置。容量条与传输仅在临界/需要处理时夺取主视觉。
2. **恢复详情 = 证据时间线。** 按发现 → 入库 → 最近校验 → 已交付 → 异机演练分格；每格显示时间、来源与状态。真正未做的演练显示“尚未验证”，可关联演练记录，不用绿勾占位。抽屉用于只读核对，复杂修复留在独立详情；破坏性操作放在明确的二级入口。
3. **组件协议 > 组件数量。** 在已有 ES 模块上建薄层：`StatusSummary/Freshness`（状态、范围、时间、证据）、`DataTable`（排序、空、错误、受限、过期、轮询不失焦）、`Dialog/Drawer`（键盘及操作反馈）、`Field/Alert`（人可读的错误和可访问名称）。沿用现有颜色 token，红/黄/中性加文字和图形双编码。只在出现复杂协作和可度量维护负担时再试点框架，不在事故控制台推行“大翻新”。

**验收界面专业度，而不是给审美打虚分：** 让未参与开发的值班员看虚构故障，建议目标为 20 秒内辨认“最急对象、证据是否完整、下一步”，不得把“备份库很小”当成盘空间充裕。覆盖断网、空实例、权限不足、部分失败、98%/99% 磁盘、长名称、键盘、窄屏、双主题和 200% 缩放。自动化检查语义，再做真人键盘/读屏与实机验收；不能用高分截图代替。[W3C WCAG 2.2](https://www.w3.org/TR/WCAG22/) · [WAI-ARIA 模态对话框模式](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) · [IBM Carbon 数据表指南](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/guidelines)。

## 4. 建议交付路线

|顺序|负责人角色 / 第一份交付物|退出标准|
|---|---|---|
|现在：修证据链|发布负责人修复 CI 分轨；后端/安装负责人处理 R1、R2、R5、S1；前端修 U1/U2；信息中心指定恢复负责人。|同一候选提交各通道全绿，合成故障测试证明无误报成功；不能用一次成功演练代替故障路径。未过门禁时保持原版本、不要仅凭 Windows 编译或红灯截图发布。|
|随后：提高可信度|后端加入 R3/R4 的幂等与积压治理；前端确立组件协议并修 U3–U5；发布负责人做受支持运行时及老主机迁移矩阵。|部分采集故障、数据晚到和多文件并行可解释，可仅用键盘完成值守任务；支持矩阵列出测试系统、签核及遗留例外。|
|最后：空白机演练及运维交接|备份管理员在隔离新机恢复配置与仓库本体；业务负责人抽样核验能否使用；补上恢复点、用时、演练日期、复测周期。|有版本化的非敏感验收证据、异机/离线保管责任与回退方案；真实现场签核单列，不替现场作已通过声明。|

**代码审核者提示词：** “在 `work/systemdataup-audit` 上相对 `6c56c983` 进行只读核对；先确认仅新增审计文档。按 R1/R2/R5/S1/Q1/Q2/U1/U2 逐项区分静态判断、CI 事实、合成浏览器结果、待现场证实项；指出误判并排最小修复批次。不要改代码、合并、接入生产或输出任何凭据。”
