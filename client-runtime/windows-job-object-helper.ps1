<#
  Windows Job Object process helper for the local execution adapter.

  The helper intentionally has no Mission/workflow knowledge.  It starts one
  process suspended, puts it in a Job Object with KILL_ON_JOB_CLOSE, and only
  then resumes it.  If this helper is killed, closing its job handle tears down
  the complete process tree.  The JSON protocol is deliberately tiny so Node
  can invoke this script without installing a compiler or native package.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)] [ValidateSet('start', 'terminate', 'inspect', 'launch-supervisor')] [string] $Action,
  [string] $Config,
  [string] $JobName,
  [int] $ExpectedPid = 0,
  [string] $ExpectedCreatedAt
)

$ErrorActionPreference = 'Stop'

if (-not ('Acagemm.JobRunner' -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace Acagemm {
  public static class JobRunner {
    const uint CREATE_SUSPENDED = 0x00000004;
    const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    const uint CREATE_BREAKAWAY_FROM_JOB = 0x01000000;
    const uint DETACHED_PROCESS = 0x00000008;
    const uint STARTF_USESTDHANDLES = 0x00000100;
    const uint WAIT_OBJECT_0 = 0x00000000;
    const uint WAIT_TIMEOUT = 0x00000102;
    const uint INFINITE = 0xffffffff;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    const int JobObjectExtendedLimitInformation = 9;
    const uint GENERIC_WRITE = 0x40000000;
    const uint FILE_SHARE_READ = 1;
    const uint FILE_SHARE_WRITE = 2;
    const uint CREATE_ALWAYS = 2;
    const uint OPEN_EXISTING = 3;
    const uint FILE_ATTRIBUTE_NORMAL = 0x80;
    const uint HANDLE_FLAG_INHERIT = 1;
    const uint JOB_OBJECT_QUERY = 0x0004;
    const uint SYNCHRONIZE = 0x00100000;
    const int JobObjectBasicAccountingInformation = 1;
    const uint DUPLICATE_SAME_ACCESS = 2;

    [StructLayout(LayoutKind.Sequential)] struct SECURITY_ATTRIBUTES {
      public int nLength; public IntPtr lpSecurityDescriptor; public int bInheritHandle;
    }
    [StructLayout(LayoutKind.Sequential)] struct STARTUPINFO {
      public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
      public int dwX; public int dwY; public int dwXSize; public int dwYSize;
      public int dwXCountChars; public int dwYCountChars; public int dwFillAttribute;
      public int dwFlags; public short wShowWindow; public short cbReserved2;
      public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError;
    }
    [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION {
      public IntPtr hProcess; public IntPtr hThread; public int dwProcessId; public int dwThreadId;
    }
    [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
      public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags;
      public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize;
      public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS {
      public ulong ReadOperationCount; public ulong WriteOperationCount; public ulong OtherOperationCount;
      public ulong ReadTransferCount; public ulong WriteTransferCount; public ulong OtherTransferCount;
    }
    [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
      public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
      public IO_COUNTERS IoInfo; public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit;
      public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed;
    }
    [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_BASIC_ACCOUNTING_INFORMATION {
      public long TotalUserTime; public long TotalKernelTime; public long ThisPeriodTotalUserTime;
      public long ThisPeriodTotalKernelTime; public uint TotalPageFaultCount; public uint TotalProcesses;
      public uint ActiveProcesses; public uint TotalTerminatedProcesses;
    }

    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    static extern IntPtr CreateJobObjectW(IntPtr attrs, string name);
    [DllImport("kernel32.dll")]
    static extern uint GetLastError();
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    static extern IntPtr OpenJobObjectW(uint access, bool inherit, string name);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetInformationJobObject(IntPtr job, int infoType, IntPtr info, uint length);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool QueryInformationJobObject(IntPtr job, int infoType, IntPtr info, uint length, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern IntPtr GetStdHandle(int kind);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr procAttrs, IntPtr threadAttrs,
      bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr attrs, uint disposition,
      uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool DeleteFileW(string name);

    static void Fail(string operation) { throw new Win32Exception(Marshal.GetLastWin32Error(), operation + " failed"); }
    static IntPtr FileHandle(string path, bool input) {
      var h = CreateFileW(path, input ? 0x80000000u : GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
        IntPtr.Zero, input ? OPEN_EXISTING : CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, IntPtr.Zero);
      if (h == new IntPtr(-1)) Fail("CreateFile " + path);
      if (!SetHandleInformation(h, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)) { CloseHandle(h); Fail("SetHandleInformation"); }
      return h;
    }
    static string ProcessCreation(IntPtr process) {
      long creation, exit, kernel, user;
      if (!GetProcessTimes(process, out creation, out exit, out kernel, out user)) return null;
      return DateTime.FromFileTimeUtc(creation).ToString("o");
    }
    static uint ActiveProcessCount(IntPtr job) {
      var info = new JOBOBJECT_BASIC_ACCOUNTING_INFORMATION();
      var size = Marshal.SizeOf(info); var ptr = Marshal.AllocHGlobal(size);
      try {
        if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, ptr, (uint)size, IntPtr.Zero)) return UInt32.MaxValue;
        info = Marshal.PtrToStructure<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>(ptr);
        return info.ActiveProcesses;
      } finally { Marshal.FreeHGlobal(ptr); }
    }
    static void WriteSidecar(string path, string value) {
      if (String.IsNullOrWhiteSpace(path)) return;
      var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
      File.WriteAllText(temporary, value, Encoding.UTF8);
      if (File.Exists(path)) File.Delete(path);
      File.Move(temporary, path);
    }
    static string Quote(string s) { return "\"" + (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"") + "\""; }

    static DateTime? ParseExecutionDeadline(string value) {
      if (String.IsNullOrEmpty(value)) return null;
      DateTimeOffset parsed;
      if (!System.Text.RegularExpressions.Regex.IsMatch(value, @"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$") ||
          !DateTimeOffset.TryParse(value, System.Globalization.CultureInfo.InvariantCulture,
            System.Globalization.DateTimeStyles.None, out parsed))
        throw new InvalidOperationException("AGENT_EXECUTION_DEADLINE_INVALID: executionDeadlineAt must be an absolute ISO timestamp");
      return parsed.UtcDateTime;
    }
    static void RequireExecutionTime(DateTime? deadline) {
      if (deadline.HasValue && DateTime.UtcNow >= deadline.Value)
        throw new InvalidOperationException("AGENT_EXECUTION_DEADLINE_EXPIRED: execution deadline reached before process resume");
    }
    static uint DeadlineWait(DateTime? deadline, bool stopping) {
      if (!deadline.HasValue || stopping) return 250;
      return (uint)Math.Max(0, Math.Min(250, Math.Ceiling((deadline.Value - DateTime.UtcNow).TotalMilliseconds)));
    }
    static void StopAtDeadline(IntPtr job, DateTime? deadline, bool ownerLost, ref string triggeredAt) {
      if (!deadline.HasValue || ownerLost || triggeredAt != null || DateTime.UtcNow < deadline.Value || ActiveProcessCount(job) == 0) return;
      // Only our own successful termination establishes this cause. An already
      // exited target/empty Job never acquires a retrospective deadline cause.
      var actual = DateTime.UtcNow.ToString("o");
      if (!TerminateJobObject(job, 1)) Fail("Deadline TerminateJobObject");
      triggeredAt = actual;
    }
    static string DeadlineJson(string value) { return String.IsNullOrEmpty(value) ? "null" : "\"" + Escape(value) + "\""; }

    // Detachment changes console/process-group lifetime, not inherited Job
    // membership. Escape only where the enclosing Job already permits it;
    // verify the suspended supervisor is outside every Job before its code
    // can start a provider. Never change host limits or fall back to nesting.
    public static int LaunchSupervisor(string app, string args, string cwd, string jobName, string launchReadyPath, string executionDeadlineAt) {
      var deadline = ParseExecutionDeadline(executionDeadlineAt);
      RequireExecutionTime(deadline);
      var si = new STARTUPINFO(); si.cb = Marshal.SizeOf(si); si.dwFlags = (int)STARTF_USESTDHANDLES;
      si.hStdInput = GetStdHandle(-10); si.hStdOutput = GetStdHandle(-11); si.hStdError = GetStdHandle(-12);
      PROCESS_INFORMATION pi = new PROCESS_INFORMATION();
      try {
        var commandLine = new StringBuilder("\"" + app + "\" " + args);
        RequireExecutionTime(deadline);
        if (!CreateProcessW(app, commandLine, IntPtr.Zero, IntPtr.Zero, true,
          CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | DETACHED_PROCESS | CREATE_BREAKAWAY_FROM_JOB,
          IntPtr.Zero, cwd, ref si, out pi)) Fail("Supervisor breakaway CreateProcess");
        bool member;
        if (!IsProcessInJob(pi.hProcess, IntPtr.Zero, out member)) Fail("Supervisor IsProcessInJob");
        if (member) throw new InvalidOperationException("Supervisor remains in an inherited Job; refusing provider startup");
        var createdAt = ProcessCreation(pi.hProcess);
        if (createdAt == null) throw new InvalidOperationException("Supervisor creation identity unavailable");
        WriteSidecar(launchReadyPath, "{\"schemaVersion\":\"operator-studio.supervisor-lifetime/v1\",\"jobName\":\"" + Escape(jobName)
          + "\",\"pid\":" + pi.dwProcessId + ",\"processCreatedAt\":\"" + Escape(createdAt)
          + "\",\"outsideInheritedJobs\":true,\"checkedBeforeResume\":true,\"checkedAt\":\"" + DateTime.UtcNow.ToString("o") + "\"}");
        RequireExecutionTime(deadline);
        if (ResumeThread(pi.hThread) == UInt32.MaxValue) Fail("Supervisor ResumeThread");
        CloseHandle(pi.hThread); pi.hThread = IntPtr.Zero;
        if (WaitForSingleObject(pi.hProcess, INFINITE) != WAIT_OBJECT_0) Fail("Supervisor wait");
        uint code; if (!GetExitCodeProcess(pi.hProcess, out code)) Fail("Supervisor exit code");
        CloseHandle(pi.hProcess); pi.hProcess = IntPtr.Zero;
        return unchecked((int)code);
      } finally {
        // Any admission error still owns a suspended/failed supervisor. The
        // only termination here is this newly created exact process handle.
        if (pi.hProcess != IntPtr.Zero) { TerminateProcessSafe(pi.hProcess); WaitForSingleObject(pi.hProcess, 5000); CloseHandle(pi.hProcess); }
        if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
      }
    }

    public static string Start(string app, string args, string cwd, string jobName, string stdoutPath, string stderrPath,
      string stdinPath, string readyPath, string receiptPath, int ownerPid, string ownerRequestedAt, string executionDeadlineAt) {
      var deadline = ParseExecutionDeadline(executionDeadlineAt);
      RequireExecutionTime(deadline);
      var job = CreateJobObjectW(IntPtr.Zero, jobName);
      var createError = GetLastError();
      if (job == IntPtr.Zero) Fail("CreateJobObject");
      // CreateJobObjectW opens an existing named Job when the name collides
      // and reports ERROR_ALREADY_EXISTS. Never attach a new runner to an
      // existing Job: doing so would make cancellation of one task affect
      // another task that owns the same name.
      if (createError == 183) {
        CloseHandle(job);
        throw new Win32Exception(183, "CreateJobObject name already exists");
      }
      var limit = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
      limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
      var size = Marshal.SizeOf(limit); var ptr = Marshal.AllocHGlobal(size);
      try {
        Marshal.StructureToPtr(limit, ptr, false);
        if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ptr, (uint)size)) Fail("SetInformationJobObject");
      } finally { Marshal.FreeHGlobal(ptr); }
      IntPtr input = IntPtr.Zero, output = IntPtr.Zero, error = IntPtr.Zero, owner = IntPtr.Zero;
      PROCESS_INFORMATION pi = new PROCESS_INFORMATION();
      try {
        if (ownerPid > 0) {
          owner = OpenProcess(SYNCHRONIZE | 0x1000u, false, (uint)ownerPid);
          if (owner == IntPtr.Zero) Fail("OpenProcess owner");
          var ownerCreatedAt = ProcessCreation(owner);
          if (ownerCreatedAt == null || DateTime.Parse(ownerCreatedAt).ToUniversalTime() > DateTime.Parse(ownerRequestedAt).ToUniversalTime())
            throw new InvalidOperationException("Original execution owner identity is unavailable or reused.");
        }
        input = FileHandle(String.IsNullOrWhiteSpace(stdinPath) ? "NUL" : stdinPath, true);
        output = FileHandle(stdoutPath, false); error = FileHandle(stderrPath, false);
        var si = new STARTUPINFO(); si.cb = Marshal.SizeOf(typeof(STARTUPINFO)); si.dwFlags = (int)STARTF_USESTDHANDLES;
        si.hStdInput = input; si.hStdOutput = output; si.hStdError = error;
        var cmd = new StringBuilder(Quote(app) + (String.IsNullOrWhiteSpace(args) ? "" : " " + args));
        RequireExecutionTime(deadline);
        if (!CreateProcessW(app, cmd, IntPtr.Zero, IntPtr.Zero, true, CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT,
          IntPtr.Zero, cwd, ref si, out pi)) Fail("CreateProcess");
        if (!AssignProcessToJobObject(job, pi.hProcess)) { TerminateProcessSafe(pi.hProcess); Fail("AssignProcessToJobObject"); }
        RequireExecutionTime(deadline);
        if (ResumeThread(pi.hThread) == 0xffffffff) { TerminateProcessSafe(pi.hProcess); Fail("ResumeThread"); }
        CloseHandle(pi.hThread); pi.hThread = IntPtr.Zero;
        var processCreatedAt = ProcessCreation(pi.hProcess);
        if (processCreatedAt == null) Fail("GetProcessTimes");
        var ready = "{\"jobName\":\"" + Escape(jobName) + "\",\"pid\":" + pi.dwProcessId + ",\"processCreatedAt\":\"" + Escape(processCreatedAt) + "\",\"startedAt\":\"" + DateTime.UtcNow.ToString("o") + "\"}";
        ready = ready.Substring(0, ready.Length - 1) + ",\"executionDeadlineAt\":" + DeadlineJson(executionDeadlineAt) + "}";
        WriteSidecar(readyPath, ready);
        var ownerWatchdog = owner != IntPtr.Zero;
        var ownerLost = false;
        string deadlineTriggeredAt = null;
        uint wait = WAIT_TIMEOUT;
        while (wait == WAIT_TIMEOUT) {
          wait = WaitForSingleObject(pi.hProcess, DeadlineWait(deadline, ownerLost || deadlineTriggeredAt != null));
          if (wait != WAIT_TIMEOUT) break;
          if (deadlineTriggeredAt == null && ownerWatchdog && WaitForSingleObject(owner, 0) == WAIT_OBJECT_0) {
            // The Node owner disappeared. Close the Job through termination so
            // the target and all descendants cannot outlive the supervisor.
            if (!TerminateJobObject(job, 1)) Fail("Owner TerminateJobObject");
            ownerLost = true;
            ownerWatchdog = false;
          }
          if (WaitForSingleObject(pi.hProcess, 0) == WAIT_TIMEOUT)
            StopAtDeadline(job, deadline, ownerLost, ref deadlineTriggeredAt);
        }
        if (wait != WAIT_OBJECT_0) Fail("WaitForSingleObject");
        uint code; if (!GetExitCodeProcess(pi.hProcess, out code)) Fail("GetExitCodeProcess");
        // A target can exit while a descendant remains in the Job.  Query the
        // Job before closing its handle; if necessary terminate the remaining
        // members and boundedly re-query.  releaseProof is separate from the
        // target exit code so callers never mistake a closed stdout pipe for
        // complete process-tree release.
        uint active = UInt32.MaxValue;
        for (int i = 0; i < 50; i++) {
          active = ActiveProcessCount(job);
          if (active == 0) break;
          // A finished root can still own live descendants; the same absolute
          // deadline applies during this existing bounded drain.
          if (deadlineTriggeredAt == null && !ownerLost && ownerWatchdog && WaitForSingleObject(owner, 0) == WAIT_OBJECT_0) {
            if (!TerminateJobObject(job, 1)) Fail("Owner drain TerminateJobObject");
            ownerLost = true; ownerWatchdog = false;
          }
          StopAtDeadline(job, deadline, ownerLost, ref deadlineTriggeredAt);
          System.Threading.Thread.Sleep(100);
        }
        if (active != 0 && active != UInt32.MaxValue) {
          TerminateJobObject(job, 1);
          for (int i = 0; i < 50; i++) {
            active = ActiveProcessCount(job);
            if (active == 0) break;
            System.Threading.Thread.Sleep(100);
          }
        }
        var proof = active == 0 ? "true" : "false";
        var result = "{\"jobName\":\"" + Escape(jobName) + "\",\"pid\":" + pi.dwProcessId + ",\"processCreatedAt\":\"" + Escape(processCreatedAt) + "\",\"completedAt\":\"" + DateTime.UtcNow.ToString("o") + "\",\"exitCode\":" + code + ",\"release\":\"" + (active == 0 ? "confirmed" : "unconfirmed") + "\",\"releaseProof\":{\"activeProcessCount\":" + (active == UInt32.MaxValue ? "null" : active.ToString()) + ",\"confirmed\":" + proof + ",\"ownerWatchdog\":" + (ownerWatchdog ? "true" : "false") + ",\"ownerLost\":" + (ownerLost ? "true" : "false") + ",\"checkedAt\":\"" + DateTime.UtcNow.ToString("o") + "\"}}";
        var cancellation = deadlineTriggeredAt == null ? "null" : "{\"reason\":\"budget_exceeded\",\"deadlineAt\":" + DeadlineJson(executionDeadlineAt) + ",\"triggeredAt\":\"" + Escape(deadlineTriggeredAt) + "\"}";
        result = result.Substring(0, result.Length - 2) + ",\"deadlineExceeded\":" + (deadlineTriggeredAt == null ? "false" : "true")
          + "},\"executionDeadlineAt\":" + DeadlineJson(executionDeadlineAt) + ",\"deadlineCancellation\":" + cancellation + "}";
        WriteSidecar(receiptPath, result);
        CloseHandle(pi.hProcess); pi.hProcess = IntPtr.Zero; CloseHandle(job); job = IntPtr.Zero; return result;
      } finally {
        if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread); if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
        if (input != IntPtr.Zero) CloseHandle(input); if (output != IntPtr.Zero) CloseHandle(output); if (error != IntPtr.Zero) CloseHandle(error); if (owner != IntPtr.Zero) CloseHandle(owner);
        if (job != IntPtr.Zero) CloseHandle(job);
      }
    }
    static string Escape(string s) { return (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\""); }
    static void TerminateProcessSafe(IntPtr p) { if (p != IntPtr.Zero) TerminateProcess(p, 1); }
    public static string Inspect(string jobName, int expectedPid, string expectedCreatedAt) {
      var job = OpenJobObjectW(JOB_OBJECT_QUERY, false, jobName);
      var jobError = Marshal.GetLastWin32Error();
      var exists = job != IntPtr.Zero;
      uint active = UInt32.MaxValue;
      if (exists) { try { active = ActiveProcessCount(job); } finally { CloseHandle(job); } }
      var pidState = "unknown"; string observedCreatedAt = null;
      if (expectedPid > 0) {
        var process = OpenProcess(0x1000u, false, (uint)expectedPid);
        var processError = Marshal.GetLastWin32Error();
        if (process != IntPtr.Zero) {
          try { observedCreatedAt = ProcessCreation(process); }
          finally { CloseHandle(process); }
          if (observedCreatedAt != null) pidState = observedCreatedAt == expectedCreatedAt ? "matched" : "reused";
        } else if (processError == 87 || processError == 1168) pidState = "absent";
      }
      return "{\"jobName\":\"" + Escape(jobName) + "\",\"jobExists\":" + (exists ? "true" : jobError == 2 ? "false" : "null") + ",\"activeProcessCount\":" + (active == UInt32.MaxValue ? "null" : active.ToString()) + ",\"pidState\":\"" + pidState + "\",\"observedCreatedAt\":" + (observedCreatedAt == null ? "null" : "\"" + observedCreatedAt + "\"") + ",\"checkedAt\":\"" + DateTime.UtcNow.ToString("o") + "\"}";
    }
    public static void Terminate(string jobName, uint code) {
      // Request only query + terminate rights. Asking for ALL_ACCESS makes a
      // cross-process open fail under ordinary (non-admin) user tokens even
      // when the caller owns the Job.
      var job = OpenJobObjectW(0x0000000Cu, false, jobName); if (job == IntPtr.Zero) Fail("OpenJobObject");
      try { if (!TerminateJobObject(job, code)) Fail("TerminateJobObject"); } finally { CloseHandle(job); }
    }
  }
}
"@
}

if ($Action -eq 'start' -or $Action -eq 'launch-supervisor') {
  if (-not $Config) { throw 'Config is required for start.' }
  $values = @{}
  foreach ($line in [IO.File]::ReadAllLines($Config, [Text.Encoding]::UTF8)) {
    $parts = $line.Split('=', 2)
    if ($parts.Length -eq 2) { $values[$parts[0]] = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[1])) }
  }
  $cfg = [pscustomobject]$values
  try {
  if ($Action -eq 'launch-supervisor') {
    $supervisorCode = [Acagemm.JobRunner]::LaunchSupervisor([string]$cfg.supervisorExecutable,
      [string]$cfg.supervisorArguments, [string]$cfg.cwd, [string]$cfg.jobName, [string]$cfg.supervisorReadyPath, [string]$cfg.executionDeadlineAt)
    exit $supervisorCode
  }
  $argText = [string]$cfg.arguments
  $result = [Acagemm.JobRunner]::Start([string]$cfg.filePath, $argText, [string]$cfg.cwd,
    [string]$cfg.jobName, [string]$cfg.stdoutPath, [string]$cfg.stderrPath,
    [string]$cfg.stdinPath, [string]$cfg.readyPath, [string]$cfg.receiptPath,
    [int]$cfg.ownerPid, [string]$cfg.ownerRequestedAt, [string]$cfg.executionDeadlineAt)
  [Console]::Out.WriteLine($result)
  exit 0
  } catch {
    # PowerShell formats exception messages to console width and can split a
    # protocol code. Emit the typed admission code without that presentation.
    $deadlineCode = [regex]::Match($_.Exception.ToString(), 'AGENT_EXECUTION_DEADLINE_(INVALID|EXPIRED)').Value
    if ($deadlineCode) { [Console]::Error.WriteLine($deadlineCode); exit 1 }
    throw
  }
}

if (-not $JobName) { throw 'JobName is required for terminate.' }
if ($Action -eq 'inspect') {
  [Console]::Out.WriteLine([Acagemm.JobRunner]::Inspect($JobName, $ExpectedPid, $ExpectedCreatedAt))
  exit 0
}
[Acagemm.JobRunner]::Terminate($JobName, 1)
$safeJobName = $JobName.Replace('\', '\\').Replace('"', '\"')
[Console]::Out.WriteLine('{"jobName":"' + $safeJobName + '","terminated":true}')
exit 0
