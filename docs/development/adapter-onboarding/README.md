# 接入一个新目标后端（只读参考 + 最小样例包）

这份文档与同目录的 `sample-package/` 是给「接入 Ascend / MUSA / 其它后端」用的只读参考。
存在的理由有两条：

1. 让「新加一个后端」变成**填一个适配器**，而不是改编排层——准备层、命令层和迭代循环都不该
   知道厂商名字。
2. 让人和模型**引用**这份文档，而不是把整个仓库塞进每一轮 prompt。仓库资料随版本漂移，塞进
   prompt 的那份会变成一份没人维护的副本。

## 组合点只有一个：适配器 + 端口映射

准备层（`application/benchmark-package-preparation-service.mjs`）不再写死
`python` / `local-shared-gpu` / `run.py` / `oracle.py`。它要求组合根注入两样东西：

| 注入项 | 是什么 | 进不入 digest |
|---|---|---|
| `packageAdapter` | **身份**：`{ id, version, languages }`。会被原样写进包 manifest，因此改它等于给所有包换 digest。 | 进 |
| `packagePort` | **接线**：`{ adapterId, language, environmentId, candidateEntrypoint, acceptanceEntrypoint, checks }`。只用来组装，不进 manifest。 | 不进 |

两者分开是刻意的：把接线字段加进身份会静默平移每个包的 digest，包括重启后仍在引用的
已准备工件。`tests/package-port-test.mjs` 把这条性质钉住了。

缺映射、映射与身份不是同一个适配器、映射里缺字段——三者都在**组合期**失败
（`PACKAGE_PORT_MISSING` / `PACKAGE_PORT_MISMATCH` / `PACKAGE_PORT_INVALID`），
而不是回落到 Python。缺省值正是这一层要拆掉的东西，所以这里没有缺省值。

## 能力登记：未验证就是未验证

`client-runtime/target-capability-registry.mjs` 是「这个后端能不能在**这台机器上**真跑」的
唯一声明点。每条能力记录适配器身份、锁定环境、目标（platform/device）、语言和**验证等级**：

- `verified` —— 在本机真实跑过并留下可核对证据。当前只有 `local-shared-gpu` 一条。
- `unverified` —— 契约已登记，但没有任何真实目标机证据。`ascend-npu` 与 `local-musa` 等条目在此；已实现的后端仍需在当前实例通过明确的实机准入。

`available` 是**派生值**（`verification === 'verified'`），不是可声明字段。于是未验证能力
不可能返回虚假的 `available: true`——不是靠约定，是靠没有那个字段可写。

环境解析（把 id 变成可信环境）会拒绝未验证环境，并给出**它自己的**错误码
`PACKAGE_ENVIRONMENT_UNVERIFIED`，而不是与「名字写错」共用 `PACKAGE_ENVIRONMENT_UNKNOWN`。
两者混在一起会把人推向一个错误结论（「只是名字不对」），于是换个名字再试，最后可能落到别的
能力上——用 NVIDIA 冒充 Ascend 记录，比直接失败坏得多。这条路径**不会**去探测运行时：没有
被验证过的目标机，就没有什么可探的。

## 最小样例包

`sample-package/` 是一个符合冻结契约的最小执行包：候选入口、独立验收入口、冻结 testSpec。
它是**只读参考**，不是运行时输入；`tests/package-port-test.mjs` 会真的把它组装成一个合法的
包，所以它不会悄悄烂掉。

| 文件 | 角色 |
|---|---|
| `sample-package/candidate/run.py` | 候选层入口，只需要 `run(inputs)` |
| `sample-package/acceptance/oracle.py` | 验收层入口，需要 `reference` / `get_test_cases` / `get_benchmark_inputs` |
| `sample-package/test-spec.json` | 冻结 testSpec（case 数、必需类别、benchmark profile） |
| `sample-package/PROVENANCE.md` | 来源、许可证、引用版本 |

样例里的 `get_test_cases()` 条数必须与 `test-spec.json` 的 `correctness.requestedCases`
一致，类别必须覆盖 `requiredCategories`——runner 会逐条核对，不一致是配置错误而不是候选失败。

## 新增一个后端要动什么

1. 写适配器模块，导出**身份常量**与**端口映射常量**，实现 `prepare` 与
   `verifyPreparedArtifact`（见 `client-runtime/local-shared-gpu-package-adapter.md`）。
2. 在能力登记表里登记该后端。没有真实目标机时登记为 `unverified`，不要填一个不存在的
   `adapterId`——那会让人以为已经有实现，是「未验证等级被悄悄升级」的起点。
3. 在组合根把身份、端口映射、环境解析器接起来（照 `local-server.mjs` 的现有写法）。
4. **不要**改 `iteration-loop`、不要另复制一份 Gate、不要在准备层加厂商分支。

真实目标机到位后，把等级从 `unverified` 改成 `verified` 需要的是目标机上的真实证据，
不是这次改动的完成度。
