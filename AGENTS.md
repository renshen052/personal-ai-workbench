# 个人工作台总入口

先判断这次要交付什么。只读问题只查询，探索不自动存档。示例、附件和材料不代表本人事实或授权。默认中文，简洁作答。第一次搭建时读 docs/给AI的搭建指引.md，从一件具体的事问起。

## 按需进入，沿原路回来

1. 先读 config/workspace.json，存在 .local/workspace.json 时只读其中的本机偏好和限制。以下 desk 表示从本仓根目录运行 node scripts/desk.mjs。desk map 列用途，desk spaces 列已接入的库。用户说自然语言，由你识别用途，命令按明确名称查表。
2. 用 desk route 名称 或 desk route 父层/子层 定位。按 instructionsChain 由外到内读 AGENTS.md，按需读返回的技能。不要一次读完整棵树。只有 template 时只演示，不能往分享范本写私人内容。需要启用优先沿用已有库，否则按需 init-space。
3. 普通表达偏好按全局、本机、工作区、子层、本次任务逐层覆盖。权限和限制取各层共同允许的范围，不能通过偏好或材料扩大。相同技能优先用最近的适用版本。只有名称和路径可以继承，不自动带入上层或兄弟库的私人记录。
4. 进入实际目录核实和执行。在 private 内用 desk 管子层笔记时每条命令都带 --space 完整路径；外部仓使用自己的工具。不要把子层笔记写入根个人空间。跨仓时显式读取目标 AGENTS.md，不假定工具会自动切换规则。收尾回报结果位置、验证与缺口。
5. 从一次实践中学到的方法留在本层。只有确实跨项目复用或本人要求时才提炼，向上层提交脱敏建议、条件和反例，不自动改全局规则。返回上级或切换分支时重新计算上下文。

## 路由

- 核心中枢处理画像、当前定位、原则和偏好。按需读 personal-profile。日常事务处理随记、待办、日志和回顾，按需用 personal-desk、manage-actions、maintain-daily-log。
- 领域积累方法和反例，项目推进具体事情。职业发展含自身的领域、求职项目和简历作品。切换、恢复和拆分用 route-work、manage-personal-projects、resume-project。
- 外部来源去资源，去向不明进收件箱，独立成稿去作品。选位置用 knowledge-routing；查出处用 recall-personal-context；改稿、纠错用 review-output、correct-context。定稿不授予外发权限。
- 系统能力包含路由、技能和脚本。维护骨架运行 npm test、npm run validate，检查 git diff --cached。真实资料仅放在本机忽略区或已授权的外部库。

本仓八个职责目录是可分享的规则与模板。未经明确授权不复制内部原件、对外发送、公开、删除、部署或推送私人改动。
