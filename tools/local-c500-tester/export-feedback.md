# 导出位置反馈

`operationExportLines(label, result)` 是只读展示函数。非“导出”操作返回 `null`；
导出回执使用 App 原有的 `{path: absolutePath}`，返回中文结果与完整绝对位置。
缺少绝对路径、失败或尚未完成的回执显示“未确认”，不以 generic completed 代替。
函数不访问磁盘，不修改原回执中的状态、Mission、runId 或其它字段。

`formatOperationResultMessage()` 复用上述行作为状态提示，并提示 H 查看完整路径。
App 复用已有只读 `OperationDetails` 显示并分页查看位置，Esc 返回导出前的页面。
长路径按原显示宽度换行，保留原字符；查看结果不重新导出、不启动任务。

`node tests/export-feedback-tui-test.mjs` 覆盖 Mission JSON 与最佳源码目录的
真实 Ink 按键、导出回执、长路径翻页及 H 重开，只使用 CPU DTO 端口。
