"""CPU source/contract tests; no namespace, privilege, mount or NPU execution."""
import ast
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

FILE = Path(__file__).resolve().parents[2] / "client-runtime/ascend910b-remote/attempt-cpu-probe.py"
spec = importlib.util.spec_from_file_location("cpu_probe", FILE)
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)
ROOT = probe.PROBE_ROOT

class ProbeContractTest(unittest.TestCase):
    def test_plan_is_dry_and_does_not_claim_candidate_admission(self):
        with patch.object(probe.subprocess, "run", side_effect=AssertionError("no command")), \
             patch.object(probe.os, "mkdir", side_effect=AssertionError("no mkdir")):
            result = probe.plan(ROOT)
        self.assertEqual(result["persistentWrites"], [ROOT])
        self.assertEqual(result["deviceMounts"], [])
        for key in ("nativeExecuted", "ready", "publishable", "hardwareProbed", "candidateExecutionAllowed"):
            self.assertIs(result[key], False)

    def test_path_refuses_parent_existing_arbitrary_tree_and_traversal_shapes(self):
        self.assertEqual(probe.validate_root(ROOT), ROOT)
        for value in (None, "", "/public-flash/wzp", "/public-flash/wzp/attempt-cpu-probe-a",
                      "/public-flash/wzp/p/../attempt-cpu-probe-a",
                      "/public-flash/wzp/p/attempt-cpu-probe-a/", "/tmp/a",
                      ROOT + "/child", ROOT + ";echo", ROOT + "\n",
                      ROOT.replace("run-01", "run-02"), probe.DEPLOYMENT_ROOT,
                      ROOT.replace("tilelang-replica-20261011-0713", "another-project")):
            with self.subTest(value=value), self.assertRaises(ValueError):
                probe.validate_root(value)

    def test_fixed_namespace_and_drop_argv_no_shell_or_candidate(self):
        argv = probe.unshare_argv(ROOT)
        for flag in ("--mount", "--pid", "--fork", "--kill-child=KILL", "--ipc", "--net", "--uts"):
            self.assertIn(flag, argv)
        self.assertEqual(argv[argv.index("--propagation") + 1], "private")
        self.assertEqual(argv[-3:], [ROOT + "/setup.py", "--_stage", ROOT])
        drop = probe.setpriv_argv()
        for flag in ("--reuid=65534", "--regid=65534", "--clear-groups", "--inh-caps=-all",
                     "--ambient-caps=-all", "--bounding-set=-all", "--no-new-privs"):
            self.assertIn(flag, drop)
        self.assertEqual(drop[drop.index("--pdeathsig") + 1], "KILL")
        self.assertEqual(drop[-1], "/probe/check.py")
        self.assertNotIn("--user", argv)  # Does not remap container root.
        self.assertFalse({"LD_PRELOAD", "PYTHONPATH", "SSH_AUTH_SOCK"} & probe.ENV.keys())

    def test_same_namespace_refuses_before_any_mount_or_directory_write(self):
        ns = {k: "fixture:[10]" for k in probe.KINDS}
        before = {"namespaces": ns}
        with patch.object(probe.Path, "read_text", return_value=json.dumps(before)), \
             patch.object(probe, "require_trusted_directory_chain", return_value=[]), \
             patch.object(probe, "snapshot", return_value=before), \
             patch.object(probe.os, "geteuid", return_value=0, create=True), \
             patch.object(probe, "fixed_mount", side_effect=AssertionError("mount forbidden")), \
             patch.object(probe.Path, "mkdir", side_effect=AssertionError("mkdir forbidden")):
            with self.assertRaisesRegex(ValueError, "private namespace"):
                probe.stage(ROOT)

    def test_shared_mount_propagation_refuses_before_effect(self):
        before = {"namespaces": {k: "fixture:[10]" for k in probe.KINDS}}
        after = {"namespaces": {k: "fixture:[20]" for k in probe.KINDS}}
        for marker in ("shared:12", "master:12"):
            with self.subTest(marker=marker), \
                 patch.object(probe.Path, "read_text", side_effect=[json.dumps(before), "1 0 0:1 / / rw " + marker + " - tmpfs tmpfs rw"]), \
                 patch.object(probe, "require_trusted_directory_chain", return_value=[]), \
                 patch.object(probe, "snapshot", return_value=after), \
                 patch.object(probe.os, "geteuid", return_value=0, create=True), \
                 patch.object(probe, "fixed_mount", side_effect=AssertionError("mount forbidden")):
                with self.assertRaisesRegex(ValueError, "propagation"):
                    probe.stage(ROOT)

    def test_non_linux_execution_refuses_before_writes(self):
        with patch.object(probe.sys, "platform", "win32"), \
             patch.object(probe.os, "mkdir", side_effect=AssertionError("mkdir forbidden")):
            with self.assertRaisesRegex(ValueError, "Linux root"):
                probe.execute(ROOT)

    def test_mount_never_uses_helpers_mtab_or_inherited_environment(self):
        with patch.object(probe.subprocess, "run") as run:
            probe.fixed_mount("--bind", "/usr", ROOT + "/rootfs/usr")
        args, kwargs = run.call_args
        self.assertEqual(args[0][:4], ["/usr/bin/mount", "-i", "-n", "-c"])
        self.assertTrue(kwargs["check"])
        self.assertTrue(kwargs["close_fds"])
        self.assertEqual(kwargs["timeout"], 5)
        self.assertNotIn("shell", kwargs)
        self.assertEqual(kwargs["env"], {"PATH": "/usr/bin:/bin", "LANG": "C"})

    def test_mount_failure_does_not_silently_continue(self):
        with patch.object(probe.subprocess, "run", side_effect=subprocess.CalledProcessError(32, ["mount"])):
            with self.assertRaises(subprocess.CalledProcessError):
                probe.fixed_mount("--bind", "/usr", ROOT + "/rootfs/usr")

    def test_probe_is_fixed_stdlib_with_no_device_or_candidate_executor(self):
        for source in (FILE.read_text(encoding="utf-8"), probe.CHECKER):
            tree = ast.parse(source)
            imports = set()
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    imports.update(x.name.split(".")[0] for x in node.names)
                if isinstance(node, ast.ImportFrom):
                    imports.add(node.module.split(".")[0])
            self.assertFalse(imports & {"torch", "torch_npu", "ctypes", "socket", "requests"})
        checker = ast.parse(probe.CHECKER)
        checker_imports = {x.names[0].name for x in ast.walk(checker) if isinstance(x, ast.Import)}
        self.assertNotIn("subprocess", checker_imports)
        self.assertNotIn("--rbind", "\n".join(str(x.value) for x in ast.walk(ast.parse(FILE.read_text(encoding="utf-8"))) if isinstance(x, ast.Constant) and isinstance(x.value, str)))

    def test_actual_local_cli_only_prints_plan(self):
        result = subprocess.run([sys.executable, "-I", "-S", "-B", str(FILE),
                                 "--probe-root", ROOT], capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        value = json.loads(result.stdout)
        self.assertFalse(value["nativeExecuted"])
        self.assertFalse(value["candidateExecutionAllowed"])


    def run_checker_fixture(self, *, extra_cap=False, extra_mount=False, leak=False):
        import types
        import errno
        before = {"namespaces": {k: "old:[1]" for k in probe.KINDS}}
        text = "\n".join(["Uid: 65534 65534 65534 65534", "Gid: 65534 65534 65534 65534",
                           "Groups:", "NoNewPrivs: 1", "Seccomp: 0"] +
                          [k + ": " + ("1" if extra_cap and k == "CapBnd" else "00000000") for k in probe.CAPS])
        mounts = ["1 0 0:1 / / ro - tmpfs tmpfs ro",
                  "2 1 0:2 / /work rw - ext4 ext4 rw",
                  "3 1 0:3 / /proc ro - proc proc ro"]
        if extra_mount:
            mounts.append("4 1 0:4 / /outside rw - ext4 ext4 rw")
        files = {"/probe/before.json": json.dumps(before), "/proc/self/status": text,
                 "/proc/self/mountinfo": "\n".join(mounts)}
        class FixturePath:
            def __init__(self, value): self.value = value
            def read_text(self): return files[self.value]
            def write_text(self, value): files[self.value] = value
            def exists(self): return leak and self.value == "/run"
            def is_dir(self): return self.value == "/dev"
            def iterdir(self): return []
        def no_write(path, flags, mode):
            raise OSError(errno.EROFS, "fixture readonly")
        fake_os = types.SimpleNamespace(
            O_WRONLY=1, O_CREAT=2, O_EXCL=4, O_APPEND=8, open=no_write,
            close=lambda fd: None, getpid=lambda: 1, getcwd=lambda: "/work",
            readlink=lambda p: "new:[2]")
        with patch.dict(sys.modules, {"os": fake_os, "pathlib": types.SimpleNamespace(Path=FixturePath)}), \
             patch("builtins.print") as output:
            with self.assertRaises(SystemExit) as finish:
                exec(compile(probe.CHECKER, "<fixed CPU checker fixture>", "exec"), {})
        return finish.exception.code, json.loads(output.call_args.args[0])

    def test_actual_checker_with_explicit_cpu_metadata_fixture(self):
        code, receipt = self.run_checker_fixture()
        self.assertEqual(code, 0)
        self.assertTrue(receipt["passed"])

    def test_checker_rejects_capability_and_extra_writable_mount(self):
        for changes in ({"extra_cap": True}, {"extra_mount": True}):
            with self.subTest(changes=changes):
                code, receipt = self.run_checker_fixture(**changes)
                self.assertEqual(code, 1)
                self.assertFalse(receipt["passed"])

    def test_checker_rejects_exposed_host_control_tree(self):
        code, receipt = self.run_checker_fixture(leak=True)
        self.assertEqual(code, 1)
        self.assertFalse(receipt["checks"]["hostControlHidden"])


    def ancestor_fixture(self, overrides=None):
        import stat
        from pathlib import PurePosixPath
        from types import SimpleNamespace
        parent = PurePosixPath(probe.DEPLOYMENT_ROOT)
        paths = [str(p) for p in (*reversed(parent.parents), parent)]
        overrides = overrides or {}
        def read(path):
            values = dict(st_mode=stat.S_IFDIR | 0o755, st_uid=0, st_gid=0,
                          st_dev=1, st_ino=100 + paths.index(str(path)))
            values.update(overrides.get(str(path), {}))
            return SimpleNamespace(**values)
        return paths, read

    def test_full_chain_is_checked_root_first_and_recorded(self):
        paths, read = self.ancestor_fixture()
        with patch.object(probe.os, "lstat", side_effect=read) as lookup:
            result = probe.require_trusted_directory_chain(probe.DEPLOYMENT_ROOT)
        self.assertEqual([call.args[0] for call in lookup.call_args_list], paths)
        self.assertEqual(paths[0], "/")
        self.assertEqual(paths[-1], probe.DEPLOYMENT_ROOT)
        self.assertEqual([item["path"] for item in result], paths)
        self.assertTrue(all(item["uid"] == 0 and item["mode"] == "0o755" for item in result))
        self.assertTrue(all(item["device"] == 1 and item["inode"] >= 100 for item in result))

    def test_review_counterexample_high_nonsticky_0777_refused(self):
        import stat
        paths, _ = self.ancestor_fixture()
        for bad in paths[:-1]:  # Direct parent stays root-owned 0755 in every case.
            with self.subTest(ancestor=bad):
                _, read = self.ancestor_fixture({bad: {"st_mode": stat.S_IFDIR | 0o777}})
                with patch.object(probe.os, "lstat", side_effect=read) as lookup:
                    with self.assertRaisesRegex(ValueError, "untrusted ancestor"):
                        probe.require_trusted_directory_chain(probe.DEPLOYMENT_ROOT)
                visited = [call.args[0] for call in lookup.call_args_list]
                self.assertEqual(visited, paths[:paths.index(bad) + 1])

    def test_sticky_and_group_writable_ancestors_also_refused(self):
        import stat
        for mode in (0o1777, 0o775, 0o757):
            with self.subTest(mode=oct(mode)):
                _, read = self.ancestor_fixture({"/public-flash/wzp": {"st_mode": stat.S_IFDIR | mode}})
                with patch.object(probe.os, "lstat", side_effect=read):
                    with self.assertRaisesRegex(ValueError, "untrusted ancestor"):
                        probe.require_trusted_directory_chain(probe.DEPLOYMENT_ROOT)

    def test_nonroot_owner_cannot_be_trusted_even_when_readonly(self):
        import stat
        _, read = self.ancestor_fixture({"/public-flash": {"st_uid": 1001, "st_mode": stat.S_IFDIR | 0o555}})
        with patch.object(probe.os, "lstat", side_effect=read):
            with self.assertRaisesRegex(ValueError, "untrusted ancestor"):
                probe.require_trusted_directory_chain(probe.DEPLOYMENT_ROOT)

    def test_symlink_or_regular_file_ancestor_not_followed(self):
        import stat
        for mode in (stat.S_IFLNK | 0o777, stat.S_IFREG | 0o755):
            with self.subTest(mode=mode):
                _, read = self.ancestor_fixture({"/public-flash/wzp": {"st_mode": mode}})
                with patch.object(probe.os, "lstat", side_effect=read), \
                     patch.object(probe.os, "stat", side_effect=AssertionError("must not follow")):
                    with self.assertRaisesRegex(ValueError, "symlink/non-directory"):
                        probe.require_trusted_directory_chain(probe.DEPLOYMENT_ROOT)

    def test_untrusted_chain_blocks_execute_before_file_or_process_effect(self):
        import stat
        _, read = self.ancestor_fixture({"/public-flash": {"st_mode": stat.S_IFDIR | 0o777}})
        with patch.object(probe.sys, "platform", "linux"), \
             patch.object(probe.sys, "executable", probe.PYTHON), \
             patch.object(probe.sys, "version_info", (3, 11, 15)), \
             patch.object(probe.os, "geteuid", return_value=0, create=True), \
             patch.object(probe.os, "lstat", side_effect=read), \
             patch.object(probe.Path, "read_bytes", side_effect=AssertionError("no source read")), \
             patch.object(probe.os, "mkdir", side_effect=AssertionError("no writes")), \
             patch.object(probe.subprocess, "Popen", side_effect=AssertionError("no child")):
            with self.assertRaisesRegex(ValueError, "untrusted ancestor"):
                probe.execute(ROOT)

    def test_native_precheck_returns_complete_trusted_chain(self):
        import stat
        from types import SimpleNamespace
        paths, read = self.ancestor_fixture()
        tool = SimpleNamespace(st_mode=stat.S_IFREG | 0o755, st_uid=0)
        with patch.object(probe.sys, "platform", "linux"), \
             patch.object(probe.sys, "executable", probe.PYTHON), \
             patch.object(probe.sys, "version_info", (3, 11, 15)), \
             patch.object(probe.os, "geteuid", return_value=0, create=True), \
             patch.object(probe.os, "lstat", side_effect=read), \
             patch.object(probe.os, "stat", return_value=tool), \
             patch.object(probe.os.path, "lexists", return_value=False):
            result = probe.check_native_inputs(ROOT)
        self.assertEqual([item["path"] for item in result], paths)

    def test_private_stage_rechecks_chain_before_setup_read_or_mount(self):
        import stat
        _, read = self.ancestor_fixture({"/public-flash": {"st_mode": stat.S_IFDIR | 0o777}})
        with patch.object(probe.os, "lstat", side_effect=read), \
             patch.object(probe.Path, "read_text", side_effect=AssertionError("no setup read")), \
             patch.object(probe, "fixed_mount", side_effect=AssertionError("no mount")):
            with self.assertRaisesRegex(ValueError, "untrusted ancestor"):
                probe.stage(ROOT)

    def test_unreadable_ancestor_is_not_skipped(self):
        _, read = self.ancestor_fixture()
        def denied(path):
            if path == "/public-flash":
                raise PermissionError("CPU fixture: unreadable ancestor")
            return read(path)
        with patch.object(probe.os, "lstat", side_effect=denied):
            with self.assertRaises(PermissionError):
                probe.require_trusted_directory_chain(probe.DEPLOYMENT_ROOT)

if __name__ == "__main__":
    unittest.main()
