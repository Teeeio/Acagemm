"""Hardware-free acceptance for the shared-GPU runner's build-environment bootstrap.

Why this exists: on this host a real custom CUDA kernel candidate cannot build unless
three things hold — TMP/TEMP point at a pure-ASCII directory (the profile's 8.3 short
name makes nvcc's MSVC bootstrap fail), PYTHONUTF8=1 (torch writes build.ninja in the
locale codec while ninja reads UTF-8), and the interpreter's own virtualenv directory
is on PATH (torch resolves `ninja` through PATH only, while the production path
launches the venv interpreter by absolute path — so `Scripts\ninja.exe` is invisible
even though it sits next to python.exe). The first two must hold *before the
interpreter starts*, so the runner re-execs itself once; the third is fixed in-process.

The bootstrap's failure mode is deliberately soft: if it cannot set itself up it
continues in-process exactly as before, because these variables only decide whether a
*native* build can succeed — they are not a precondition of any Mission. A convenience
must never become a new failure mode, so that is asserted, not assumed.

The PATH case exists because of a measured defect, not a hypothesis: two candidate
Runs left extension directories containing **no** `build.ninja` at all — the exact
signature of `verify_ninja_availability()` raising before the file is written — while
the identical unguarded build succeeded the moment `Scripts` was on PATH (nvcc →
`operator.cuda.o` → `.pyd`, ~64 s cold).

The other half is what makes those three worth anything: after the environment can
build, something has to ask whether a build *happened*. Both existing checks pass a
candidate that never compiled anything — the generation side only asks whether the
diff touched `operator.cu` (it labels its own answer `pattern_only`), and the
execution side only reads correctness and timings. The runner therefore observes the
extension load and the build output, and refuses to call a native-source candidate
passed when neither exists. Those cases are in the second section below.

No GPU, driver, nvidia-smi, torch, triton, network or subprocess is executed: the
relaunch is observed through a ``subprocess.run`` double, torch's extension loader
through a module double, and the filesystem effects stay in per-case temporary directories, including one private
absolute ASCII build root. Windows drive examples test path resolution only.

The last case of each section exists because of a live defect class in this
repository: a guard can be written, tested directly and still never be wired into
the path that matters. Asserting the call site, not just the function, is what makes
the claim true.
"""

from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
import time
import types
import datetime
from contextlib import contextmanager
from unittest.mock import patch
from pathlib import Path

# The test is run as a script; never leave __pycache__ behind anywhere.
sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parents[1]
RUNNER_PATH = ROOT / "tools" / "local-shared-gpu-runner.py"
RESULT_MARKER = "SHARED_GPU_BUILD_ENV_RESULT "

NON_ASCII_TEMP = "C:\\Users\\\u68c9\u88ab\u6696\u4eba\u5fc3\\AppData\\Local\\Temp"
ASCII_ROOT = "C:\\acagemm-build-tmp"
SENTINEL = "OPERATOR_SHARED_GPU_ENV_RELAUNCHED"
ENV_VARIABLES = ("TMP", "TEMP", "PYTHONUTF8", SENTINEL, "OPERATOR_GPU_BUILD_TMP", "SystemDrive", "PATH")


def load_runner():
    spec = importlib.util.spec_from_file_location("shared_gpu_runner_under_test", RUNNER_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


RUNNER = load_runner()


class _FlagsShim:
    """sys.flags with a chosen utf8_mode; the real value is fixed at startup."""

    def __init__(self, utf8_mode):
        self.utf8_mode = utf8_mode


class _SysShim:
    """Everything from the real sys, except flags."""

    def __init__(self, real, utf8_mode):
        self._real = real
        self.flags = _FlagsShim(utf8_mode)

    def __getattr__(self, name):
        return getattr(self._real, name)


class _RunDouble:
    """Records the relaunch it was handed, and never starts a process."""

    def __init__(self, returncode=7):
        self.returncode = returncode
        self.calls = []

    def __call__(self, argv, **kwargs):
        self.calls.append({"argv": list(argv), "env": dict(kwargs.get("env") or {}), "cwd": kwargs.get("cwd"), "check": kwargs.get("check")})
        return types.SimpleNamespace(returncode=self.returncode)


class scenario:
    """Set the environment/sys surface for one case, then put everything back."""

    def __init__(self, *, temp=None, utf8_mode=0, sentinel=False, system_drive="C:", override=None):
        self.temp = temp
        self.utf8_mode = utf8_mode
        self.sentinel = sentinel
        self.system_drive = system_drive
        self.override = override
        self.run_double = _RunDouble()
        self._saved = {}

    def __enter__(self):
        for name in ENV_VARIABLES:
            self._saved[name] = os.environ.get(name)
        if self.temp is None:
            for name in ("TMP", "TEMP"):
                os.environ.pop(name, None)
        else:
            os.environ["TMP"] = self.temp
            os.environ["TEMP"] = self.temp
        os.environ.pop("PYTHONUTF8", None)
        if self.override is None:
            os.environ.pop("OPERATOR_GPU_BUILD_TMP", None)
        else:
            os.environ["OPERATOR_GPU_BUILD_TMP"] = self.override
        if self.sentinel:
            os.environ[SENTINEL] = "1"
        else:
            os.environ.pop(SENTINEL, None)
        if self.system_drive is None:
            os.environ.pop("SystemDrive", None)
        else:
            os.environ["SystemDrive"] = self.system_drive
        self._saved["__sys__"] = RUNNER.sys
        self._saved["__subprocess__"] = RUNNER.subprocess
        RUNNER.sys = _SysShim(sys, self.utf8_mode)
        RUNNER.subprocess = types.SimpleNamespace(run=self.run_double)
        return self

    def __exit__(self, *_):
        RUNNER.sys = self._saved["__sys__"]
        RUNNER.subprocess = self._saved["__subprocess__"]
        for name in ENV_VARIABLES:
            if self._saved[name] is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = self._saved[name]
        return False


def case_ascii_predicate():
    assert RUNNER._is_ascii("C:\\acagemm-build-tmp") is True
    assert RUNNER._is_ascii(NON_ASCII_TEMP) is False
    assert RUNNER._is_ascii("") is True


def case_build_root_prefers_ascii_override():
    with scenario(override="D:\\ascii-build-root"):
        assert str(RUNNER._build_temp_root()) == str(Path("D:\\ascii-build-root").resolve())


def case_build_root_rejects_non_ascii_override():
    """An explicit non-ASCII override must never fall back to another drive."""
    with scenario(override=NON_ASCII_TEMP, system_drive="C:"):
        assert RUNNER._build_temp_root() is None


def case_build_root_uses_system_drive():
    with scenario(system_drive="E:"):
        assert str(RUNNER._build_temp_root()) == str(Path("E:\\acagemm-build-tmp").resolve())


def case_build_root_none_without_ascii_option():
    """No ASCII option at all means: skip the bootstrap, do not invent a path."""
    with scenario(override=NON_ASCII_TEMP, system_drive=None):
        assert RUNNER._build_temp_root() is None


def case_skips_when_environment_is_already_good():
    with scenario(temp=ASCII_ROOT, utf8_mode=1, override=ASCII_ROOT) as state:
        assert RUNNER._bootstrap_build_environment() is None
        assert state.run_double.calls == []


def case_relaunches_once_with_the_right_environment():
    Path(ASCII_ROOT).mkdir(parents=True, exist_ok=True)
    with scenario(temp=NON_ASCII_TEMP, utf8_mode=0, override=ASCII_ROOT) as state:
        status = RUNNER._bootstrap_build_environment()
    assert status == state.run_double.returncode, "the child's exit code must be the runner's exit code"
    assert len(state.run_double.calls) == 1
    call = state.run_double.calls[0]
    assert call["argv"][0] == sys.executable, "the relaunch must reuse the same interpreter (the GPU virtualenv)"
    assert call["argv"][1] == str(RUNNER_PATH), "the relaunch must re-enter the runner itself"
    assert call["env"]["TMP"] == ASCII_ROOT and call["env"]["TEMP"] == ASCII_ROOT
    assert call["env"]["PYTHONUTF8"] == "1"
    assert call["env"][SENTINEL] == "1", "the sentinel is what stops the relaunch from looping"
    assert call["check"] is False


def case_environment_variables_are_inherited():
    """The relaunch must not drop OPERATOR_LOCAL_C500_* — the child needs the same task."""
    saved = os.environ.get("OPERATOR_LOCAL_C500_TASK_DIR")
    os.environ["OPERATOR_LOCAL_C500_TASK_DIR"] = "C:\\some\\task"
    try:
        Path(ASCII_ROOT).mkdir(parents=True, exist_ok=True)
        with scenario(temp=NON_ASCII_TEMP, utf8_mode=0, override=ASCII_ROOT) as state:
            RUNNER._bootstrap_build_environment()
        assert state.run_double.calls[0]["env"]["OPERATOR_LOCAL_C500_TASK_DIR"] == "C:\\some\\task"
    finally:
        if saved is None:
            os.environ.pop("OPERATOR_LOCAL_C500_TASK_DIR", None)
        else:
            os.environ["OPERATOR_LOCAL_C500_TASK_DIR"] = saved


def case_relaunch_is_idempotent():
    """Once the sentinel is set, a still-bad environment must not relaunch again."""
    with scenario(temp=NON_ASCII_TEMP, utf8_mode=0, sentinel=True, override=ASCII_ROOT) as state:
        assert RUNNER._bootstrap_build_environment() is None
        assert state.run_double.calls == []


def case_no_ascii_root_never_relaunches():
    with scenario(temp=NON_ASCII_TEMP, utf8_mode=0, override=NON_ASCII_TEMP, system_drive="C:") as state:
        assert RUNNER._bootstrap_build_environment() is None
        assert state.run_double.calls == [], "a missing ASCII root must not become a failure"


def case_unusable_root_is_not_fatal():
    """If the ASCII root cannot be created the runner continues in-process.

    A regular file where the directory should be makes mkdir raise OSError, which is
    the same branch a locked-down or read-only volume takes.
    """
    root = Path(ASCII_ROOT)
    root.mkdir(parents=True, exist_ok=True)
    blocker = root / "not-a-directory"
    blocker.write_text("a file where the build root should be\n", encoding="ascii")
    try:
        with scenario(temp=NON_ASCII_TEMP, utf8_mode=0, override=str(blocker)) as state:
            assert RUNNER._bootstrap_build_environment() is None
            assert state.run_double.calls == [], "an unusable build root must not start a process"
    finally:
        blocker.unlink(missing_ok=True)


def _path_entries():
    return [part for part in os.environ.get("PATH", "").split(os.pathsep) if part.strip()]


def _normalised(value):
    return os.path.normcase(os.path.normpath(value))


def _interpreter_directory():
    return str(Path(sys.executable).resolve().parent)


def _path_without_the_interpreter():
    """A PATH shaped like the production one: the venv is simply absent from it."""
    directory = _normalised(_interpreter_directory())
    return [part for part in _path_entries() if _normalised(part) != directory]


def case_toolchain_path_is_added_when_missing():
    """torch's `verify_ninja_availability` searches PATH for `ninja` and nothing else.

    The production path launches `Scripts\\python.exe` by absolute path, so `Scripts`
    is never on PATH and `Scripts\\ninja.exe` cannot be found — the build then dies
    before `build.ninja` is written, and a candidate that swallows the exception
    looks correct and fast with no kernel running at all.
    """
    directory = _interpreter_directory()
    with scenario():
        os.environ["PATH"] = os.pathsep.join(_path_without_the_interpreter())
        assert _normalised(directory) not in {_normalised(part) for part in _path_entries()}
        RUNNER._ensure_toolchain_path()
        assert _normalised(_path_entries()[0]) == _normalised(directory), \
            "the interpreter's own directory must lead PATH, where the venv's ninja lives"


def case_toolchain_path_adds_the_venv_bin_directory():
    """The entry added is the one derived from the running interpreter, not a guess.

    This is the same layout `platformPythonLayout` documents for the Node side
    (`Scripts` on Windows, `bin` on POSIX); the runner must not hard-code either.
    """
    with scenario():
        os.environ["PATH"] = os.pathsep.join(_path_without_the_interpreter())
        RUNNER._ensure_toolchain_path()
        assert Path(_path_entries()[0]).resolve() == Path(sys.executable).resolve().parent


def case_toolchain_path_is_not_duplicated():
    directory = _interpreter_directory()
    with scenario():
        os.environ["PATH"] = os.pathsep.join(_path_without_the_interpreter())
        RUNNER._ensure_toolchain_path()
        once = os.environ["PATH"]
        RUNNER._ensure_toolchain_path()
        RUNNER._ensure_toolchain_path()
        assert os.environ["PATH"] == once, "repeated calls must be a no-op, not a growing PATH"
        assert len([part for part in _path_entries() if _normalised(part) == _normalised(directory)]) == 1


def case_toolchain_path_leaves_an_activated_venv_alone():
    """An operator who activated the venv already has it on PATH — keep their order.

    Re-prepending would silently reorder a PATH the operator chose, which is a
    behaviour change this fix has no reason to make.
    """
    directory = _interpreter_directory()
    with scenario():
        os.environ["PATH"] = os.pathsep.join([*_path_without_the_interpreter(), directory])
        before = os.environ["PATH"]
        RUNNER._ensure_toolchain_path()
        assert os.environ["PATH"] == before


def case_toolchain_path_is_wired_in_before_the_bootstrap():
    """The relaunch copies the current environment, so PATH must be fixed first.

    Wiring it after the bootstrap would still work in the relaunching parent's own
    child, but not in the `PYTHONUTF8`-already-set path that continues in-process —
    and the ordering claim is cheap to state and easy to break silently.
    """
    source = RUNNER_PATH.read_text(encoding="utf-8")
    entry = source.split('if __name__ == "__main__":', 1)
    assert len(entry) == 2, "the runner must keep a __main__ entry point"
    body = "\n".join(line.split("#", 1)[0] for line in entry[1].splitlines())
    assert "_ensure_toolchain_path()" in body, "the toolchain PATH fix must be called from __main__"
    assert body.index("_ensure_toolchain_path()") < body.index("_bootstrap_build_environment()"), \
        "the bootstrap copies os.environ, so PATH must already be fixed when it runs"


def case_bootstrap_is_wired_into_the_entry_point():
    """A guard that is written, tested and never called is the defect, not the fix."""
    source = RUNNER_PATH.read_text(encoding="utf-8")
    entry = source.split('if __name__ == "__main__":', 1)
    assert len(entry) == 2, "the runner must keep a __main__ entry point"
    # Strip comments first: a comment mentioning main() would otherwise satisfy the
    # ordering check by accident, which is the same trap in miniature.
    body = "\n".join(line.split("#", 1)[0] for line in entry[1].splitlines())
    assert "_bootstrap_build_environment()" in body, "the bootstrap must be called from __main__"
    assert body.index("_bootstrap_build_environment()") < body.index("main()"), \
        "the bootstrap must run before main(): main() imports torch and execs the candidate"


# ---------------------------------------------------------------------------
# 原生编译要求
# ---------------------------------------------------------------------------
#
# 环境修好之后还有第二半：编译到底有没有发生，必须有人查。之前两侧各自的检查都成立——
# 生成侧查 diff 有没有碰到 operator.cu（只证明语言被声明过，源码自己写着 contentEvidence
# 是 pattern_only），执行侧查正确性和计时——于是一个把 load() 包在 try/except 里、失败就
# 退回纯 PyTorch 的候选拿到 full_success，而候选的 build_directory 里一个文件都没有。
#
# 这些用例锁住的是判据本身会不会被误用：缓存命中不能算没编译，旧文件不能算本次证据，
# 已有的 typed failure 不能被这里的判断顶掉，没有原生源文件的语言不能被牵连。

def _fake_cpp_extension(load=None, load_inline=None):
    module = types.ModuleType("torch.utils.cpp_extension")
    module.load = load or (lambda *args, **kwargs: types.SimpleNamespace(__file__=None))
    module.load_inline = load_inline or (lambda *args, **kwargs: types.SimpleNamespace(__file__=None))
    return module


class native_state:
    """One case gets fresh observer state, and sys.modules is put back afterwards."""

    MODULES = ("torch", "torch.utils", "torch.utils.cpp_extension")

    def __init__(self, cpp_extension=None):
        self.cpp_extension = cpp_extension

    def __enter__(self):
        self._saved_state = {
            key: (list(value) if isinstance(value, list) else value)
            for key, value in RUNNER._NATIVE_BUILD_STATE.items()
        }
        RUNNER._NATIVE_BUILD_STATE.update({"installed": False, "unavailable": None, "calls": []})
        self._saved_modules = {name: sys.modules.get(name) for name in self.MODULES}
        if self.cpp_extension is not None:
            torch = types.ModuleType("torch")
            utils = types.ModuleType("torch.utils")
            utils.cpp_extension = self.cpp_extension
            torch.utils = utils
            sys.modules["torch"] = torch
            sys.modules["torch.utils"] = utils
            sys.modules["torch.utils.cpp_extension"] = self.cpp_extension
        return self

    def __exit__(self, *_):
        RUNNER._NATIVE_BUILD_STATE.update(self._saved_state)
        for name, value in self._saved_modules.items():
            if value is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = value
        return False


def _unsatisfied_observation():
    return {
        "required": True, "sourceFiles": ["operator.cu"], "observerInstalled": True,
        "calls": [], "loadedExtension": False, "compiledArtifacts": [], "satisfied": False,
    }


def case_native_source_in_the_task_directory_requires_a_build():
    """「这条路要编译」不用再传语言参数进来：候选自己把 operator.cu 带进了任务目录。"""
    with tempfile.TemporaryDirectory() as root:
        path = Path(root)
        (path / "run.py").write_text("def run(inputs):\n    return inputs\n", encoding="utf-8")
        (path / "oracle.py").write_text("", encoding="utf-8")
        with native_state():
            plain = RUNNER._native_build_observation(path, 0)
        assert plain["required"] is False, "纯 PyTorch 候选不能被牵连"
        assert plain["satisfied"] is True
        (path / "operator.cu").write_text("// kernel\n", encoding="utf-8")
        with native_state():
            native = RUNNER._native_build_observation(path, 0)
        assert native["required"] is True
        assert native["sourceFiles"] == [str(path / "operator.cu")]
        assert native["satisfied"] is False, "没有任何编译痕迹，就不能算满足"


def case_a_loaded_compiled_extension_satisfies_the_check():
    """缓存命中时 torch 不再写盘，但那份产物确实是编出来的，不能因此判它没编译。"""
    with tempfile.TemporaryDirectory() as root:
        path = Path(root)
        (path / "operator.cu").write_text("// kernel\n", encoding="utf-8")
        artifact = path / "affine_relu_ext.pyd"
        artifact.write_bytes(b"MZ")
        with native_state():
            RUNNER._NATIVE_BUILD_STATE["calls"].append(
                {"api": "load", "outcome": "returned", "moduleFile": str(artifact)})
            # since 在未来：产物一定不是"本次新写的"，于是这条只能靠 load() 满足。
            observation = RUNNER._native_build_observation(path, time.time() + 60)
        assert observation["compiledArtifacts"] == []
        assert observation["loadedExtension"] is True
        assert observation["satisfied"] is True


def case_a_swallowed_load_failure_is_recorded_and_does_not_satisfy():
    """候选吞掉的异常，运行器仍然拿得到现场——这正是检查必须在执行侧的原因。"""
    with tempfile.TemporaryDirectory() as root:
        path = Path(root)
        (path / "operator.cu").write_text("// kernel\n", encoding="utf-8")
        with native_state():
            RUNNER._NATIVE_BUILD_STATE["calls"].append({
                "api": "load", "outcome": "raised",
                "error": "RuntimeError: Ninja is required to load C++ extensions",
            })
            observation = RUNNER._native_build_observation(path, 0)
        assert observation["satisfied"] is False
        assert "Ninja" in observation["calls"][0]["error"], "现场必须留在记录里，否则只剩一句「没编出来」"


def case_a_fresh_artifact_satisfies_without_a_torch_load():
    """适配器允许 CMakeLists.txt，所以不经 torch 的构建路线也必须能通过。"""
    with tempfile.TemporaryDirectory() as root:
        path = Path(root)
        (path / "operator.cu").write_text("// kernel\n", encoding="utf-8")
        with native_state():
            started_at = time.time() - 1.0
            (path / "affine_relu_ext.pyd").write_bytes(b"MZ")
            observation = RUNNER._native_build_observation(path, started_at)
        assert observation["compiledArtifacts"] == [str(path / "affine_relu_ext.pyd")]
        assert observation["satisfied"] is True


def case_a_stale_artifact_is_not_this_runs_evidence():
    """上一次留下的 .pyd 不能替这一次作证，否则判据等于没有。"""
    with tempfile.TemporaryDirectory() as root:
        path = Path(root)
        (path / "operator.cu").write_text("// kernel\n", encoding="utf-8")
        artifact = path / "affine_relu_ext.pyd"
        artifact.write_bytes(b"MZ")
        old = time.time() - 86400
        os.utime(artifact, (old, old))
        with native_state():
            observation = RUNNER._native_build_observation(path, time.time() - 60)
        assert observation["compiledArtifacts"] == []
        assert observation["satisfied"] is False


def case_a_compiled_module_file_must_be_a_real_native_file():
    with tempfile.TemporaryDirectory() as root:
        path = Path(root)
        real = path / "ext.pyd"
        real.write_bytes(b"MZ")
        assert RUNNER._compiled_module_file(types.SimpleNamespace(__file__=str(real))) == str(real)
        assert RUNNER._compiled_module_file(types.SimpleNamespace(__file__=str(path / "run.py"))) is None
        assert RUNNER._compiled_module_file(types.SimpleNamespace(__file__=str(path / "missing.pyd"))) is None
        assert RUNNER._compiled_module_file(types.SimpleNamespace()) is None


def case_the_observer_records_a_raised_load_and_still_raises():
    """包装层只记录，不能替候选决定吞掉异常——那是候选自己的行为，也是它的错。"""
    seen = []

    def raising_load(*args, **kwargs):
        seen.append(kwargs)
        raise RuntimeError("Ninja is required to load C++ extensions")

    with native_state(_fake_cpp_extension(load=raising_load)):
        assert RUNNER._install_native_build_observer() is True
        import torch.utils.cpp_extension as cpp_extension  # noqa: PLC0415 - the double is installed above
        try:
            cpp_extension.load(name="affine_relu_ext")
        except RuntimeError:
            pass
        else:
            raise AssertionError("the observer must not swallow the candidate's exception")
        record = RUNNER._NATIVE_BUILD_STATE["calls"][0]
    assert seen == [{"name": "affine_relu_ext"}]
    assert record["outcome"] == "raised" and record["name"] == "affine_relu_ext"


def case_the_check_downgrades_a_completed_result():
    """The status string is the producer's, not a guess.

    The base runner writes `status: "completed"` for a successful shared-GPU run —
    `"passed"` is the *correctness sub-record's* status. An earlier version of this
    check tested for `"passed"` and therefore never fired: the integration replay of a
    real fallback candidate recorded `satisfied: false` and still reported
    `completed`. That is the same defect shape this whole check exists to catch, so
    the fixture uses the string the runner actually writes.
    """
    result = {
        "status": "completed",
        "correctness": {"status": "passed", "passedCases": 4},
        "benchmark": [{"p50Us": 4.096}],
    }
    observation = _unsatisfied_observation()
    RUNNER._apply_native_build_requirement(result, observation)
    assert result["status"] == "failed"
    assert result["error"]["code"] == RUNNER.NATIVE_BUILD_MISSING
    assert result["error"]["phase"] == "build" and result["error"]["role"] == "candidate"
    assert result["correctness"]["passedCases"] == 4, "真实观测到的数字不能被抹掉"
    assert result["benchmark"] == [{"p50Us": 4.096}]
    assert result["nativeBuild"] is observation


def case_the_success_status_this_check_guards_on_is_the_runners():
    """断言必须对着生产者的字面值，否则「fixture 与断言自洽」不构成证据。"""
    source = (ROOT / "tools" / "local-c500-runner.py").read_text(encoding="utf-8")
    assert '"status": "completed"' in source, \
        "the base runner's success status changed; the build check must follow it"
    assert 'result.get("status") == "failed"' in RUNNER_PATH.read_text(encoding="utf-8"), \
        "guard on the failure the runner writes, not on a status it never writes"


def case_an_existing_failure_is_never_relabelled():
    """已经带着 typed failure 的记录一律原样保留——这里是加判据，不是改判别人的结论。"""
    result = {"status": "failed", "error": {"code": "OPERATOR_CORRECTNESS_MISMATCH", "phase": "correctness", "role": "candidate"}}
    RUNNER._apply_native_build_requirement(result, _unsatisfied_observation())
    assert result["error"]["code"] == "OPERATOR_CORRECTNESS_MISMATCH"
    assert "nativeBuild" in result, "判据本身仍要留档，只是不改判"


def case_the_build_check_is_wired_around_the_execution():
    """装晚了、或判晚了，这个检查就只是一个从没生效过的函数。

    The observer must be installed before the candidate executes (a candidate compiles
    during import), and the verdict must be applied before normalization, because
    normalization decides whether the run leaves learnable evidence based on the final
    status — and a run whose kernel never built must not enter the experience store.
    """
    source = RUNNER_PATH.read_text(encoding="utf-8")
    body = "\n".join(line.split("#", 1)[0] for line in source.split("def main(", 1)[1].splitlines())
    assert "_prepare_native_build_observation(task_dir)" in body
    assert "_apply_native_build_requirement(result," in body
    assert body.index("_prepare_native_build_observation(task_dir)") < body.index("runner.main()"), \
        "候选在 import 期间就去编译，观察器必须在它执行之前装好"
    assert body.index("_apply_native_build_requirement(result,") < body.index("_normalize_result(result"), \
        "归一化按最终 status 决定留不留经验证据，所以判据必须先跑"


def _execution_observation_case(*, issue=None, purpose="candidate"):
    """Drive main with its actual package loader and explicit CPU witness ports."""
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory).resolve()
        candidate, oracle = root / "run.py", root / "oracle.py"
        candidate.write_text("def run(inputs): return inputs['x'] + 1\n", encoding="utf-8")
        oracle.write_text("def reference(inputs): return inputs['x'] + 1\nrun=reference\n"
                          "def get_test_cases(): return []\ndef get_benchmark_inputs(): return []\n", encoding="utf-8")
        deadline = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=-1 if issue == "expired" else 60)
        task = {"purpose": purpose, "deadlineAt": deadline.isoformat(), "payload": {"purpose": purpose},
                "matrix": {"testSpec": {"benchmark": {"primaryProfile": "primary"}}}}
        (root / "task.json").write_text(json.dumps(task), encoding="utf-8")
        state = {"formalDone": False, "factoryCalls": 0, "calls": [], "sampler": [], "synchronizations": 0,
                 "warmupCapture": [], "hotSamples": 0}
        primary, secondary = {"x": 1}, {"x": 2}
        torch = types.SimpleNamespace(cuda=types.SimpleNamespace(synchronize=lambda: state.update(synchronizations=state["synchronizations"] + 1)))

        class Witness:
            load_capture_active = False
            load_capture_errors = []
            invocation_errors = []
            hooks = False
            @contextmanager
            def capture_loads(self):
                self.load_capture_active = True
                try: yield self
                finally:
                    if issue == "restore_raises": raise RuntimeError("CPU fixture restore failure")
                    if issue != "restore_active": self.load_capture_active = False
            def __enter__(self):
                assert state["formalDone"], "launch/JIT hooks must not enter formal sampling"
                assert not self.load_capture_active
                self.hooks = True
                return self
            def __exit__(self, *args): self.hooks = False
            def invoke(self, role, profile, phase, ordinal, function, inputs):
                assert inputs is primary
                assert function is state["candidate"].run
                state["calls"].append(phase)
                if issue == "empty" and phase == "sample":
                    raise RuntimeError("CPU fixture: no witnessed launch; fallback state unknown")
                output = function(inputs)
                return output, [{"loadId": "CPU-FIXTURE-ONLY", "function": "CPU-FIXTURE-HANDLE",
                                 "hostSubmitNs": 100, "role": role, "phase": phase}]
            def records(self): return [{"loadId": "CPU-FIXTURE-ONLY", "function": "CPU-FIXTURE-HANDLE"}]

        witness = Witness()
        def factory(**kwargs):
            state["factoryCalls"] += 1
            assert kwargs["source_paths"] == {"candidate": candidate}
            if issue == "unavailable": raise RuntimeError("CPU fixture API unavailable")
            return witness
        base = types.SimpleNamespace()
        formal = {"status": "completed", "correctness": {"status": "passed", "passedCases": 24},
                  "benchmark": [{"profile": "primary", "value": 17.0}], "error": None,
                  "measurementBinding": {"candidateSourceDigest": "sha256:" + __import__("hashlib").sha256(candidate.read_bytes()).hexdigest()}}
        def formal_main():
            state["candidate"] = base._load_operator(candidate)
            reference = base._load_operator(oracle)
            for module, inputs in ((reference, primary), (state["candidate"], primary), (state["candidate"], secondary)):
                base._benchmark_one(module, torch, inputs, 2, 3)
            state["formalDone"] = True
            if issue == "drift": formal["measurementBinding"]["candidateSourceDigest"] = "sha256:" + "0" * 64
            (root / "result.json").write_text(json.dumps(formal), encoding="utf-8")
            return 0
        base.main = formal_main
        def sampler(module, runtime, inputs, *args, **kwargs):
            role = "candidate" if module is state["candidate"] else "reference"
            active = purpose == "candidate" and issue not in ("expired", "unavailable") and role == "candidate"
            assert witness.load_capture_active == active and not witness.hooks
            state["warmupCapture"].append((role, active, id(inputs)))
            # This is the untimed warmup port. Formal Event recording happens
            # only after the production callback has restored every hook.
            callback = kwargs.pop("_before_samples", None)
            if callback is not None: callback()
            assert not witness.load_capture_active and not witness.hooks
            state["hotSamples"] += 1
            state["sampler"].append((id(module), id(inputs)))
            return module.run(inputs)
        env = {"OPERATOR_LOCAL_C500_TASK_DIR": str(root), "OPERATOR_LOCAL_C500_RESULT_JSON": str(root / "result.json"),
               "OPERATOR_LOCAL_C500_RUN_PY": str(candidate), "OPERATOR_LOCAL_C500_ORACLE_RUN_PY": str(oracle),
               "OPERATOR_LOCAL_C500_TASK_JSON": str(root / "task.json"), "OPERATOR_HARDWARE_DISABLED": "0",
               "OPERATOR_LOCAL_C500_MOCK": "0", "OPERATOR_LOCAL_C500_SIMULATION": "0"}
        with patch.dict(os.environ, env), patch.object(RUNNER, "_load_base", return_value=base), \
                patch.object(RUNNER, "_benchmark_one", side_effect=sampler), \
                patch.object(RUNNER, "_normalize_result", side_effect=lambda *args: None):
            if issue in ("restore_raises", "restore_active"):
                try: RUNNER.main(execution_witness_factory=factory)
                except RuntimeError as error:
                    assert "RESTORE_UNCONFIRMED" in str(error)
                else: raise AssertionError("A contaminated formal sampler must never run")
                assert state["sampler"] == [] and state["hotSamples"] == 0
                assert not (root / "result.json").exists()
                return {}, state
            assert RUNNER.main(execution_witness_factory=factory) == 0
        result = json.loads((root / "result.json").read_text(encoding="utf-8"))
        for field in ("status", "correctness", "benchmark", "error", "measurementBinding"):
            assert result[field] == formal[field], field + " must not be changed by optional observation"
        assert not witness.hooks and not witness.load_capture_active
        assert len(state["sampler"]) == 3
        return result, state


def case_post_measure_witness_uses_actual_module_primary_object_and_never_formal_hooks():
    result, state = _execution_observation_case()
    observed = result["executionObservation"]
    assert observed["status"] == "observed"
    assert observed["sameLoadedModule"] and observed["samePrimaryInputObject"]
    assert observed["loadCaptureRestoredBeforeFormalSampling"] is True
    assert state["calls"] == ["warmup", "sample"]
    assert state["synchronizations"] == 2
    assert [(role, active) for role, active, _ in state["warmupCapture"]] == [
        ("reference", False), ("candidate", True), ("candidate", True)]
    assert [row["role"] for row in observed["formalSamplingRestores"]] == ["reference", "candidate", "candidate"]
    assert all(row["restored"] and not row["observerLoadHookActive"] for row in observed["formalSamplingRestores"])
    assert observed["formalBranch"] == observed["fallbackCache"] == "unknown"
    assert observed["advisoryOnly"] and not observed["usableForOptimization"] and not observed["publishable"]
    assert observed["timing"]["deviceKernelTime"] is None


def case_post_measure_failure_unavailable_drift_and_expired_budget_keep_formal_result():
    for issue in ("empty", "unavailable", "drift", "expired"):
        result, state = _execution_observation_case(issue=issue)
        observed = result["executionObservation"]
        assert observed["status"] == ("not_requested" if issue == "expired" else "unknown"), issue
        assert not observed["usableForOptimization"]
        if issue != "empty": assert state["calls"] == []
        if issue == "expired": assert state["factoryCalls"] == 0
    result, state = _execution_observation_case(purpose="baseline")
    assert "executionObservation" not in result and state["factoryCalls"] == 0


def case_observer_restore_failure_blocks_formal_sampler_instead_of_recording_polluted_values():
    for issue in ("restore_raises", "restore_active"):
        _, state = _execution_observation_case(issue=issue)
        assert state["hotSamples"] == 0 and state["calls"] == []


def case_real_sampler_restores_after_warmup_before_first_event_record():
    state = {"active": True, "calls": 0, "records": 0}
    class Event:
        def record(self):
            assert not state["active"]
            state["records"] += 1
        def synchronize(self): pass
        def elapsed_time(self, other): return .01
    def invoke(inputs):
        state["calls"] += 1
        assert state["active"] == (state["calls"] <= 2)
    def restore(): state["active"] = False
    def settle(function, *args): return function(), True, 1
    base = types.SimpleNamespace(_settle_measurements=settle, DEFAULT_SETTLE_TOLERANCE=.1, DEFAULT_MAX_SETTLEMENTS=1)
    torch = types.SimpleNamespace(cuda=types.SimpleNamespace(synchronize=lambda: None, Event=lambda **kwargs: Event()))
    with patch.object(RUNNER, "_BASE_RUNNER", base):
        value = RUNNER._benchmark_one(types.SimpleNamespace(run=invoke), torch, {}, 2, 3, _before_samples=restore)
    assert state["calls"] == 5 and state["records"] == 6
    assert value["p50Us"] == 10 and not state["active"]


def case_weak_qualification_refuses_hardware_and_unowned_execution_before_import():
    with patch.dict(os.environ, {"OPERATOR_HARDWARE_DISABLED": "1"}):
        try:
            RUNNER._qualify_triton()
        except RuntimeError as error:
            assert str(error) == "GPU_QUALIFICATION_HARDWARE_DISABLED"
        else:
            raise AssertionError("disabled hardware must not reach imports or a target")
    binding = {"executionKind": "target-qualification", "qualificationId": "CPU-only",
               "qualificationInputDigest": "sha256:" + "a" * 64,
               "environmentId": "local-shared-gpu", "implementationLanguage": "triton"}
    with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"OPERATOR_HARDWARE_DISABLED": "0",
            "OPERATOR_TARGET_QUALIFICATION_BINDING": json.dumps(binding), "OPERATOR_TARGET_QUALIFICATION_DIR": directory}):
        try:
            RUNNER._qualify_triton()
        except RuntimeError as error:
            assert str(error) == "GPU_QUALIFICATION_OWNER_REQUIRED"
        else:
            raise AssertionError("caller ready/binding without original supervisor ownership cannot launch")
        assert not (Path(directory) / "triton-cache").exists()


def case_fixed_qualification_kernel_factory_only_decorates_module_global_source():
    functions = []
    language = types.SimpleNamespace(constexpr=object())
    kernel = RUNNER._qualification_triton_kernel(types.SimpleNamespace(jit=lambda fn: functions.append(fn) or fn), language)
    assert functions == [kernel] and kernel.__closure__ is None
    assert kernel.__globals__["tl"] is language
    assert Path(kernel.__code__.co_filename).resolve() == RUNNER_PATH.resolve()
    assert kernel.__annotations__["n"].endswith(".constexpr")


CASES = [
    ("weak qualification blocks disabled and unowned targets before imports", case_weak_qualification_refuses_hardware_and_unowned_execution_before_import),
    ("fixed qualification JIT factory uses module globals without device work", case_fixed_qualification_kernel_factory_only_decorates_module_global_source),
    ("ascii predicate", case_ascii_predicate),
    ("build root prefers an ASCII override", case_build_root_prefers_ascii_override),
    ("build root falls through a non-ASCII override", case_build_root_rejects_non_ascii_override),
    ("build root derives from SystemDrive", case_build_root_uses_system_drive),
    ("build root is None without an ASCII option", case_build_root_none_without_ascii_option),
    ("an already-good environment is left alone", case_skips_when_environment_is_already_good),
    ("a bad environment relaunches once, correctly", case_relaunches_once_with_the_right_environment),
    ("the relaunch inherits the task environment", case_environment_variables_are_inherited),
    ("the relaunch is idempotent", case_relaunch_is_idempotent),
    ("no ASCII root never relaunches", case_no_ascii_root_never_relaunches),
    ("an unusable build root is not fatal", case_unusable_root_is_not_fatal),
    ("the venv directory is added to PATH when missing", case_toolchain_path_is_added_when_missing),
    ("the entry added is the interpreter's own directory", case_toolchain_path_adds_the_venv_bin_directory),
    ("adding the venv directory is not cumulative", case_toolchain_path_is_not_duplicated),
    ("an activated virtualenv keeps its PATH order", case_toolchain_path_leaves_an_activated_venv_alone),
    ("the PATH fix runs before the relaunch bootstrap", case_toolchain_path_is_wired_in_before_the_bootstrap),
    ("the bootstrap is wired into __main__", case_bootstrap_is_wired_into_the_entry_point),
    ("native source in the task directory requires a build", case_native_source_in_the_task_directory_requires_a_build),
    ("a loaded compiled extension satisfies the check", case_a_loaded_compiled_extension_satisfies_the_check),
    ("a swallowed load failure never satisfies it", case_a_swallowed_load_failure_is_recorded_and_does_not_satisfy),
    ("a fresh artifact satisfies it without torch", case_a_fresh_artifact_satisfies_without_a_torch_load),
    ("a stale artifact is not this run's evidence", case_a_stale_artifact_is_not_this_runs_evidence),
    ("a compiled module file must be a real native file", case_a_compiled_module_file_must_be_a_real_native_file),
    ("the observer records a raised load and still raises", case_the_observer_records_a_raised_load_and_still_raises),
    ("an unsatisfied build downgrades a completed result", case_the_check_downgrades_a_completed_result),
    ("the guarded success status is the runner's own", case_the_success_status_this_check_guards_on_is_the_runners),
    ("an existing failure is never relabelled", case_an_existing_failure_is_never_relabelled),
    ("the build check is wired around the execution", case_the_build_check_is_wired_around_the_execution),
    ("post-measure witness uses actual module and primary object without formal hooks", case_post_measure_witness_uses_actual_module_primary_object_and_never_formal_hooks),
    ("observation failures and original deadline never overwrite formal results", case_post_measure_failure_unavailable_drift_and_expired_budget_keep_formal_result),
    ("observer restore failure blocks the formal sampler", case_observer_restore_failure_blocks_formal_sampler_instead_of_recording_polluted_values),
    ("real sampler restores after warmup before Event recording", case_real_sampler_restores_after_warmup_before_first_event_record),
]


def main():
    global ASCII_ROOT
    # Keep real bootstrap writes in one private absolute ASCII root. Windows
    # drive examples above resolve paths only; POSIX must not create C:\...
    # directories in the packaged APP or depend on a Unicode working directory.
    parent = Path(ASCII_ROOT) if os.name == "nt" else Path(tempfile.gettempdir()).resolve()
    assert RUNNER._is_ascii(str(parent)), "build-environment fixture needs an ASCII temporary parent"
    parent.mkdir(parents=True, exist_ok=True)
    original_cwd = Path.cwd()
    with tempfile.TemporaryDirectory(prefix="shared-gpu-build-env-", dir=parent) as private_root:
        ASCII_ROOT = str(Path(private_root).resolve())
        assert Path(ASCII_ROOT).is_absolute() and RUNNER._is_ascii(ASCII_ROOT)
        if os.name != "nt":
            os.chdir(ASCII_ROOT)
        try:
            results = []
            for name, function in CASES:
                try:
                    function()
                except Exception as error:  # noqa: BLE001 - every case must be reported
                    results.append({"name": name, "passed": False, "detail": f"{type(error).__name__}: {error}"})
                else:
                    results.append({"name": name, "passed": True, "detail": ""})
            for item in results:
                line = f"[{'PASS' if item['passed'] else 'FAIL'}] {item['name']}"
                if not item["passed"]:
                    line += f" :: {item['detail']}"
                print(line)
            summary = {
                "total": len(results),
                "passed": sum(1 for item in results if item["passed"]),
                "failed": sum(1 for item in results if not item["passed"]),
                "cases": results,
            }
            print(RESULT_MARKER + json.dumps(summary, ensure_ascii=False))
            return 0 if summary["failed"] == 0 else 1

        finally:
            os.chdir(original_cwd)

if __name__ == "__main__":
    raise SystemExit(main())
