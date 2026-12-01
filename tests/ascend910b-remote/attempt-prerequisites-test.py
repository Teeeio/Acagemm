import ast
import importlib.util
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

FILE = Path(__file__).resolve().parents[2] / "client-runtime/ascend910b-remote/inspect-attempt-prerequisites.py"
spec = importlib.util.spec_from_file_location("inventory", FILE)
inventory = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inventory)


class InventoryTest(unittest.TestCase):
    def test_project_is_exact_child_not_parent_or_escape(self):
        self.assertEqual(inventory.checked_project("/public-flash/wzp/attempt"), "/public-flash/wzp/attempt")
        for value in ("/public-flash/wzp", "/tmp/x", "/public-flash/wzp/../other", "/public-flash/wzp/a/../b", "/public-flash/wzp/a/"):
            with self.assertRaises(ValueError):
                inventory.checked_project(value)

    def test_status_keeps_only_security_metadata(self):
        text = "Uid:\t0 0 0 0\nGid:\t1 1 1 1\nGroups:\t1 2\nCapEff:\tffffffff\nSecret:\tprivate\nNoNewPrivs:\t0\nSeccomp:\t2\n"
        result = inventory.parse_status(text)
        self.assertEqual(result["NoNewPrivs"], "0")
        self.assertNotIn("Secret", result)
        self.assertEqual(result["Groups"], "1 2")

    def test_non_linux_does_not_touch_files(self):
        with patch.object(inventory.sys, "platform", "win32"), patch.object(inventory, "bounded_read", side_effect=AssertionError("No native reads")):
            result = inventory.collect("/public-flash/wzp/attempt")
        self.assertFalse(result["ready"])
        self.assertFalse(result["hardwareProbed"])
        self.assertFalse(result["isolationProven"])

    def test_mount_report_preserves_rw_outside_project(self):
        mounts = "1 0 0:1 / / rw,relatime - overlay overlay rw\n2 1 0:2 / /ro ro - tmpfs tmpfs rw\n"
        self.assertEqual(inventory.writable_mounts(mounts), [{"path": "/", "root": "/", "device": "0:1", "flags": "rw,relatime", "fsType": "overlay"}])
        with self.assertRaises(ValueError):
            inventory.writable_mounts("bad row")

    def test_fake_linux_inventory_never_grants_execution_or_runs_tools(self):
        def read(name, limit=65536):
            if name == "/proc/self/status":
                return "Uid: 0 0 0 0\nGid: 0 0 0 0\nCapEff: ff\nNoNewPrivs: 0\nSeccomp: 0\n"
            if name == "/proc/self/mountinfo":
                return "1 0 0:1 / / rw - overlay overlay rw\n"
            if name == "/etc/passwd":
                return "root:x:0:0:root:/root:/bin/sh\nHwHiAiUser:x:1001:1001::/home/HwHiAiUser:/sbin/nologin\n"
            raise FileNotFoundError(name)
        with patch.object(inventory.sys, "platform", "linux"), patch.object(inventory, "bounded_read", read), \
             patch.object(inventory.os, "readlink", lambda p: "fixture:[123]"), \
             patch.object(inventory.os, "listdir", lambda p: ["davinci0", "davinci_manager", "devmm_svm", "hisi_hdc", "sda", "mem"]), \
             patch.object(inventory, "metadata", lambda p, **kw: {"path": p, "exists": True}):
            result = inventory.collect("/public-flash/wzp/attempt")
        self.assertEqual(len(result["devices"]), 4)
        self.assertEqual(result["localDriverUsers"][0]["uid"], 1001)
        self.assertEqual(result["commandsExecuted"], [])
        self.assertFalse(result["writesPerformed"])
        self.assertFalse(result["ready"])
        self.assertFalse(result["isolationProven"])
        self.assertTrue(all(value.get("unknown") for value in result["namespaceLimits"].values()))

    def test_no_executable_hardware_or_mutation_dependencies(self):
        tree = ast.parse(FILE.read_text(encoding="utf-8"))
        imports = {node.names[0].name.split(".")[0] for node in ast.walk(tree) if isinstance(node, ast.Import)}
        self.assertFalse(imports & {"subprocess", "ctypes", "torch", "torch_npu", "socket"})
        forbidden = {"system", "popen", "chmod", "chown", "setuid", "setgid", "unshare", "mount", "execve", "spawn"}
        calls = {node.func.attr for node in ast.walk(tree) if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)}
        self.assertFalse(calls & forbidden)


if __name__ == "__main__":
    unittest.main()
