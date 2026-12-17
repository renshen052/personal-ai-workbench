---
name: personal-desk
description: 记随手笔记、普通待办、方法和判断，切换项目或查个人空间时使用。
---

# 个人工作台

先看本次对话要查、要记还是要执行。命令在仓库根目录执行，以下省略 node scripts/desk.mjs。用参数数组传正文，长正文用 --file 读取已授权的本机文件，避免把用户输入当 shell 命令。

- 日常输入用 add note 保留原话。其他轻量类别有 day、project、review。无需清空收件箱。外部用 --by 外部，AI 整理用 --by AI，来源未知就标未知。--scope 用于分组，不能隔离权限。可能重试时为一次请求固定 --key。
- 普通待办只记一句。明确要跨会话跟踪的交给 manage-actions。
- 真正复用时才提炼方法 method、AI 实践 ai、元认知 mind、判断 decision。传 --source 原始编号及依据、--when 适用场合，正文写例外。重要事实 fact、正式材料 output 再传 --evidence。AI 稿待核。本人明确确认的内容另存本人记录并带 --current。
- 改口时先 impact 旧编号，再搜其他说法。只有同类、同范围的长期替代才新增 --replaces 旧编号 --current。一时例外只记当次。保留原记录。回读 show 新编号，核对 find --current 和 find --history。
- 查找交给 recall-personal-context。职业、工程任务走 manage-personal-projects。手工编辑后 home 刷新首页，不在首页写正文。个人空间默认私有。用户明确指定同步目标时再查 docs/接入与维护.md。
