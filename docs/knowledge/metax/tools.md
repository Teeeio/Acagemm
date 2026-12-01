# 经验包检查与导入

从项目根目录运行。两个脚本无参数只显示帮助，不启动 Runtime、Mission、模型或 GPU。

```powershell
node docs/knowledge/metax/verify-pack.mjs --verify
node docs/knowledge/metax/import-pack.mjs --url http://127.0.0.1:4173 --project EXACT_PROJECT_ID --receipt docs/knowledge/metax/import-receipt.json
```

先把示例端口、项目 ID 和回执路径换成已确认的目标。回执必须是新文件，父目录须存在。
可加 `--pack FILE` 指定同结构经验包；本工具不接受或传递密钥。

检查器调用现有 Experience 领域契约，在内存中验证四条指导及 C500 GEMM 正例、
NVIDIA/C550/Softmax 负例。来源 URL 与哈希必须绑定到同一个 manifest 项。
只有 manifest 项声明 `localPath` 时才重新计算原文文件哈希；它不联网重抓官方文档。

导入器先 GET 确认项目，再按 `[MetaX:key] ` 标题前缀识别记录；内容相同不写入，
不同则携明确 `expectedVersion` PATCH，缺失则 POST。归档记录或重复 key 会停止。
逐项核验实际回执并最终 GET 回读，只保存真实 ID、版本与状态，不直接改经验库文件。
响应丢失或无法验真会记录 `write-outcome-unknown` 并停止，不自动重试。

最终选择检查是对 GET 返回内容运行既有只读选择器，不代表正在运行的 Mission 已接收。
已有相关经验可能占用本地四条配额，此时状态为 `completed-selection-limited`，
回执列出选中的本包与其他 ID；它不会删除或降权既有经验。

这些脚本只通过公开纯领域契约做离线检查，并通过生产 HTTP API 写入指导。
所有记录始终是 `human-guidance / unverified / publishable=false`，不是性能测试证据。
