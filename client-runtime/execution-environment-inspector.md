# Execution Environment Metadata Inspector

`createExecutionEnvironmentInspector({rootDir,environment=process.env,run?})`
exposes `inspect({pythonExecutable})`, `discover({pythonExecutable?})` and
`detectDevice()`. The optional process port is `run(executable,args,options)`.
Processes use execFile without a shell, a five-second timeout and 128 KiB output
limit. The only commands are the fixed isolated CPU script and the fixed
NVIDIA metadata query.

Inspect reads sys.executable, Python version, PyTorch distribution metadata and
literal assignments in torch/version.py via AST. It uses top-level find_spec
and distribution/file metadata for triton and triton-windows, and finds CC/gcc/cc
with shutil.which. It imports neither framework, executes no compiler and
allocates no GPU memory.

The same fixed script reads installed distribution versions for torch, flash-attn,
flashinfer-python, liger-kernel, nvidia-cutlass, nvidia-cutlass-dsl, torch-npu and
triton-ascend using `importlib.metadata.version` only. It does not import their
modules or inspect dotted module specs. Missing packages have null versions;
legacy injected metadata without this field returns the same null inventory.

Its result is `{pythonExecutable,pythonVersion,torch:{installed,version,cudaVersion,
cudaBuild},triton:{installed,version,findSpec,requiredFiles},compiler:{available,path},
packages:{[distributionName]:version|null},metadataOnly:true,error}`.
Package versions are selection inventory, not proof of a callable API, supported
semantics, native module loading or usable GPU. Errors use fixed code/message fields; raw process
messages, stderr and environment never enter the DTO.

DetectDevice runs only
`nvidia-smi --query-gpu=name,driver_version --format=csv,noheader`; Windows uses
the System32 executable. It returns
`{available,devices:[{name,driverVersion}],reason,metadataOnly:true}`.
Missing drivers/devices, timeout and malformed output return an unavailable
result with a fixed reason. This NVML metadata read launches no Torch/Triton
workload and performs no allocation, compilation, correctness or qualification.
The child environment allowlist is PATH, SystemRoot, WINDIR, ProgramFiles,
TEMP, TMP and CC. ProgramFiles is retained for NVML; credentials are excluded.

Discovery canonicalizes the optional current selection first, then explicit
Python/VIRTUAL_ENV/CONDA_PREFIX locations, the root and at most three ancestor
.gpu-venv/.venv/venv layouts, and fixed Python names in at most 64 PATH entries.
At most 160 candidate paths are considered, with no recursive directory scan or
Python execution. Existing regular targets are deduplicated and returned as
`[{label,pythonExecutable}]`. Calling discover() without an argument preserves
the existing path-only discovery behavior. The application service caps explicit
backend metadata inspection at eight unique candidates.

All availability is configuration metadata. It grants no CUDA device admission,
Triton load/compilation proof, benchmark verdict or publication authority.
