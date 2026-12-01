# 稳定宿主与恢复检查

先在用户自己的普通 PowerShell 运行唯一的 CPU-only 入口：

```powershell
& 'F:\Node\node.exe' 'F:\设计\快速项目\acagemm原型\scripts\local-nvidia-harness\preflight-supervisor.mjs'
```

输出必须实际包含 `ready:true`；原工具宿主的失败不是可忽略告警。
此命令只创建短生命周期 CPU 检查进程和自己的预检证据，不启动 Runtime、
模型或 GPU，不创建 AppContainer、不改 ACL。已有终端不在 Job 中只是候选，
不能代替成功预检。不要通过计划任务、WMI、输入注入或修改 Job 限制绕过失败。

随后可随时执行只读状态检查，命令不依赖当前终端的模型权限：

```powershell
$repo = 'F:\设计\快速项目\acagemm原型'
& 'F:\Node\node.exe' "$repo\scripts\local-nvidia-harness\inspect-recovery.mjs" "$repo\docs\development\evidence\acagemm-assessment-20261009\job-loss-retirement-dry-run.json"
```

检查会显示最近 30 个预检记录的时间、调用 PID、严格预检标记，核对原 run 和
lease 的完整摘要/身份，并显示原始时钟是否过期。输出中 `executionAllowed:false`
始终表示这是诊断，不是启动许可。历史成功预检也不授权另一个调用宿主。
若已知道原 Runtime 端口，可追加 `--api-url http://127.0.0.1:端口`；只 GET health，
核对 Runtime contract、data/runtime 目录，不自动启动、复用、替换或终止服务。

旧运行 `MIS_MV0V5CDN / claude_MV0V5FWW_05D8D190` 的 Job/PID 消失但缺少终态
回执，原始截止时间为 `2026-10-09T11:34:28.749Z`。不得手工删除 lease、延长旧时钟、
使用 `--recover` 启动旧实验或启动旧 Runtime 来“修复”状态；普通启动器会开启
auto tick，不能把它作为只读恢复入口。用户已于 `2026-10-09T13:32:52Z` 明确批准
这一个 Mission/run/session 的精确永久封存；只有安全接口通过当次可信检查才可执行。
物理释放、远端请求结果与费用仍未知。

队列检查以冻结实验的独立 runtime 为准：显式 data/runtime 关闭旧迁移，当前队列
中的任何外部 Mission 或未知释放任务都仍阻断。其他目录的历史队列单独审计；
没有实际后端/物理资源绑定，不能仅因同仓库或旧字段缺失而并入当前容量门禁。
这不会释放、删除或改写旧任务，也不会继承其测试证据。

后续执行顺序：取得普通宿主正向 CPU 预检；解决精确封存决定并安装完整身份
隔离/迟到结果审计；使用新 Mission、Workspace、session 和新的有界时钟，走
现有 TUI → Production API → Client Runtime。启动前仍重新执行严格预检并核对
队列/资源，不把旧预检文件当成未来许可。已授权的必要正常重试不需要再次申请额度。
本流程当前交付的是可运行的预检和只读恢复入口，永久封存及新模型执行尚未发生。
