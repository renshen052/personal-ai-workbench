---
name: manage-actions
description: 使用者明确要求持续跟进、跨天等待、追踪阶段承诺或查询已登记的行动时使用。
---

# 行动账本

只用 node scripts/action-kernel.mjs，空参数查看帮助。view 看全貌，attention 看需要关注的事。不要直接改 SQLite。

- commitment 表示阶段成果，要有 title、done-when 和来源。action 是能做的下一步，可单独存在。需要等待时记录 waiting-for 和含时区的 follow-up-at。
- 每次写入生成唯一 operation-id。重试复用同一个 ID 和请求，先查当前对象。状态变化带上最新 revision 和 reason，有冲突先重新读取。
- action done 和 commitment fulfill 各自需要 evidence-ref，完成一个步骤不能替代业务验收。写后回读 list 或 view。日志和注意事项都不能直接改变状态。
- 今日焦点默认一主两辅。同一件事连续两天未完成，第三天先核实新证据。没有真实通知渠道时明确说明只在账本中记录，不承诺主动提醒。
