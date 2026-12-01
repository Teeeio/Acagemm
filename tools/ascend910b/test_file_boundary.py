"""CPU function checks only; no Linux policy, process spawn or device call."""
import importlib.util
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("boundary_support_test", HERE/"file_boundary_support.py")
support=importlib.util.module_from_spec(spec)
sys.modules[spec.name]=support
spec.loader.exec_module(support)

class ReleaseTests(unittest.TestCase):
    def test_unreaped_zombie_is_not_release(self):
        scan={"members":[{"pid":3424,"ppid":999,"state":"Z"}],"unknown":[]}
        with patch.object(support,"group_scan",return_value=scan), patch.object(support.os,"waitpid",side_effect=ChildProcessError), patch.object(support.os,"kill",create=True) as kill:
            result=support.reap_owned_group(4321,0)
        self.assertFalse(result["released"])
        kill.assert_not_called()
        self.assertEqual(result["groupScan"],scan)

    def test_adopted_zombie_must_be_waited_then_absent(self):
        item={"pid":4321,"ppid":os.getpid(),"state":"Z","startTicks":"10"}
        with patch.object(support,"own_children_after_group_cleanup",side_effect=[{"children":[item],"unknown":[]},{"children":[],"unknown":[]}]), patch.object(support,"same_process",return_value=True), patch.object(support,"process_identity",return_value=item), patch.object(support.os,"waitpid",create=True,return_value=(4321,0)) as wait, patch.object(support.os,"kill",create=True) as kill:
            result=support.reap_remaining_owned_children(0)
        self.assertTrue(result["released"])
        wait.assert_called_once_with(4321,os.WNOHANG)
        kill.assert_not_called()
        self.assertEqual(result["reaped"],[{"pid":4321,"waitStatus":0}])

    def test_reused_or_foreign_pid_is_not_signalled(self):
        item={"pid":4321,"ppid":os.getpid(),"state":"S","startTicks":"10"}
        scan={"children":[item],"unknown":[]}
        with patch.object(support,"own_children_after_group_cleanup",return_value=scan), patch.object(support,"same_process",return_value=False), patch.object(support.os,"kill",create=True) as kill:
            result=support.reap_remaining_owned_children(0)
        self.assertFalse(result["released"])
        kill.assert_not_called()

    def test_unknown_process_inventory_cannot_release(self):
        scan={"children":[],"unknown":[{"pid":4321,"detail":"unreadable"}]}
        with patch.object(support,"own_children_after_group_cleanup",return_value=scan):
            result=support.reap_remaining_owned_children(0)
        self.assertFalse(result["released"])

if __name__=="__main__":
    # Windows lacks POSIX wait constants; the injected function tests do not
    # call an OS wait. This numeric fixture is not native Linux evidence.
    with patch.object(os,"WNOHANG",getattr(os,"WNOHANG",1),create=True):
        unittest.main(verbosity=2)

