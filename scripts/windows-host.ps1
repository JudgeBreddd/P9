param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('Job', 'Daemon', 'Console', 'Launch', 'Hidden', 'PipeAcl', 'PipeLock', 'Acl', 'Compile')]
  [string]$Mode,
  [string]$Payload,
  [string]$Pipe,
  [string]$Log,
  [string]$Out
)

$ErrorActionPreference = 'Stop'

# Acl (the daemon, before it writes anything, B8): each folder in the payload (base64, one per line) may be owned by and
# grant access to only this user, SYSTEM and Administrators. Prints each folder that fails and exits 1. Needs no C#
# and no module: .NET calls and Where-Object only.
if ($Mode -eq 'Acl') {
  $trusted = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544')
  $folders = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload)).Split("`n")
  $bad = @($folders | Where-Object {
    $security = [IO.Directory]::GetAccessControl($_, [Security.AccessControl.AccessControlSections]'Access, Owner')
    $grants = @($security.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object AccessControlType -eq 'Allow')
    ($trusted -notcontains $security.GetOwner([Security.Principal.SecurityIdentifier]).Value) -or
      @($grants | Where-Object { $trusted -notcontains $_.IdentityReference.Value }).Count -gt 0
  })
  $bad
  exit ([int]($bad.Count -gt 0))
}

# Every mode below uses cmdlets from these two modules (Add-Type, ConvertFrom-Json, Test-Path). Imported by path they
# load at once; left to auto-load, a PowerShell whose LOCALAPPDATA has no module analysis cache scans every module on
# the machine first. The daemon test's host (a fresh LOCALAPPDATA) spun 17-20 s of CPU there on the GitHub runners and
# never started node, with or without chunk 3 (run 39738625479).
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1",
  "$PSHOME\Modules\Microsoft.PowerShell.Management\Microsoft.PowerShell.Management.psd1"

$source = @'
using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;

public static class P9WindowsHost {
    const uint CREATE_SUSPENDED = 0x00000004;
    const uint DETACHED_PROCESS = 0x00000008;
    const uint CREATE_NEW_CONSOLE = 0x00000010;
    const uint CREATE_NEW_PROCESS_GROUP = 0x00000200;
    const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    const uint CREATE_BREAKAWAY_FROM_JOB = 0x01000000;
    const uint CREATE_NO_WINDOW = 0x08000000;
    const uint STARTF_USESTDHANDLES = 0x00000100;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    const uint JOB_OBJECT_LIMIT_BREAKAWAY_OK = 0x00000800;
    const uint JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK = 0x00001000;
    const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    const uint TOKEN_QUERY = 0x0008;
    const uint TOKEN_ADJUST_DEFAULT = 0x0080;
    const uint JOB_OBJECT_LIMIT_JOB_MEMORY = 0x00000200;
    const int JobObjectBasicAccountingInformation = 1;
    const int JobObjectExtendedLimitInformation = 9;
    const uint WAIT_TIMEOUT = 0x00000102;
    const int JobObjectAssociateCompletionPortInformation = 7;
    const int JobObjectMemoryUsageInformation = 28;
    const uint JOB_OBJECT_MSG_JOB_MEMORY_LIMIT = 10;
    const int TokenDefaultDacl = 6;
    const uint INFINITE = 0xffffffff;
    const uint READ_CONTROL = 0x00020000;
    const uint WRITE_DAC = 0x00040000;
    const uint PROTECTED_DACL_SECURITY_INFORMATION = 0x80000000;
    const uint OPEN_EXISTING = 3;
    const uint OPEN_ALWAYS = 4;
    const uint FILE_APPEND_DATA = 0x0004;
    const uint FILE_READ_ATTRIBUTES = 0x0080;
    const uint SYNCHRONIZE = 0x00100000;
    const uint HANDLE_FLAG_INHERIT = 1;
    const uint DACL_SECURITY_INFORMATION = 0x00000004;
    const int SE_KERNEL_OBJECT = 6;  // SE_FILE_OBJECT (1) returns ERROR_INVALID_PARAMETER for a pipe handle (Windows desktop, 2026-10-17)
    static readonly IntPtr PROC_THREAD_ATTRIBUTE_JOB_LIST = new IntPtr(0x0002000D);

    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFO {
        public uint cb; public string lpReserved; public string lpDesktop; public string lpTitle;
        public uint dwX; public uint dwY; public uint dwXSize; public uint dwYSize; public uint dwXCountChars;
        public uint dwYCountChars; public uint dwFillAttribute; public uint dwFlags; public ushort wShowWindow;
        public ushort cbReserved2; public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }
    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION { public IntPtr hProcess; public IntPtr hThread; public uint dwProcessId; public uint dwThreadId; }
    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_BASIC_INFORMATION { public IntPtr ExitStatus, PebBaseAddress, AffinityMask, BasePriority, UniqueProcessId, InheritedFromUniqueProcessId; }
    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit;
        public UIntPtr Affinity; public uint PriorityClass, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation; public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_ACCOUNTING_INFORMATION {
        public long TotalUserTime, TotalKernelTime, ThisPeriodTotalUserTime, ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_ASSOCIATE_COMPLETION_PORT { public IntPtr CompletionKey, CompletionPort; }
    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_MEMORY_USAGE_INFORMATION { public ulong JobMemory, PeakJobMemoryUsed; }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessW(string application, StringBuilder commandLine, IntPtr processAttributes,
        IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string currentDirectory,
        ref STARTUPINFOEX startup, out PROCESS_INFORMATION information);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateIoCompletionPort(IntPtr file, IntPtr existing, UIntPtr key, uint threads);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetQueuedCompletionStatus(IntPtr port, out uint bytes, out UIntPtr key, out IntPtr overlapped, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value,
        IntPtr size, IntPtr previous, IntPtr returnedSize);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool all, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint id);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit, out long kernel, out long user);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int infoClass, ref PROCESS_BASIC_INFORMATION info, int length, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetTokenInformation(IntPtr token, int infoClass, IntPtr info, uint length);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern uint GetSecurityInfo(IntPtr handle, int objectType, uint info, out IntPtr owner, out IntPtr group,
        out IntPtr dacl, out IntPtr sacl, out IntPtr descriptor);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern uint SetSecurityInfo(IntPtr handle, int objectType, uint info, IntPtr owner, IntPtr group, byte[] dacl, IntPtr sacl);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool ConvertSecurityDescriptorToStringSecurityDescriptor(IntPtr descriptor, uint revision, uint info,
        out IntPtr text, out uint length);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);

    static void Check(bool ok, string operation) {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error(), operation);
    }
    static string Quote(string value) {
        if (value.Length > 0 && value.IndexOfAny(new [] { ' ', '\t', '\n', '\v', '"' }) < 0) return value;
        var output = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in value) {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') { output.Append('\\', slashes * 2 + 1).Append(c); slashes = 0; continue; }
            output.Append('\\', slashes).Append(c); slashes = 0;
        }
        return output.Append('\\', slashes * 2).Append('"').ToString();
    }
    // breakaway: BREAKAWAY_OK on the daemon's job lets a process created with CREATE_BREAKAWAY_FROM_JOB (an app, a page, a
    // terminal, a detach script; W1, W2) leave it; nothing else does. SILENT_BREAKAWAY_OK on a detach script's job: every
    // process the script starts leaves it. cap: the whole job's committed memory cap in bytes (0 none); past it an
    // allocation in the job fails.
    static IntPtr CreateKillJob(uint breakaway, ulong cap) {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateJobObject");
        var limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | breakaway | (cap > 0 ? JOB_OBJECT_LIMIT_JOB_MEMORY : 0);
        limits.JobMemoryLimit = new UIntPtr(cap);
        int size = Marshal.SizeOf(limits); IntPtr memory = Marshal.AllocHGlobal(size);
        try { Marshal.StructureToPtr(limits, memory, false); Check(SetInformationJobObject(job, JobObjectExtendedLimitInformation, memory, (uint)size), "SetInformationJobObject"); }
        catch { CloseHandle(job); throw; }
        finally { Marshal.FreeHGlobal(memory); }
        return job;
    }
    static IntPtr EnvironmentBlock(IDictionary environment) {
        var entries = new List<string>();
        foreach (DictionaryEntry item in environment) entries.Add((string)item.Key + "=" + (string)item.Value);
        entries.Sort(StringComparer.OrdinalIgnoreCase);
        return Marshal.StringToHGlobalUni(String.Join("\0", entries.ToArray()) + "\0\0");
    }
    // What others may open of the objects a process makes: only this user, or with system Windows' own services too.
    static void SetDefaultDacl(IntPtr process, bool system) {
        IntPtr token; Check(OpenProcessToken(process, TOKEN_QUERY | TOKEN_ADJUST_DEFAULT, out token), "OpenProcessToken");
        IntPtr aclMemory = IntPtr.Zero, infoMemory = IntPtr.Zero;
        try {
            string sid = WindowsIdentity.GetCurrent().User.Value;
            var descriptor = new RawSecurityDescriptor("D:P(A;;GA;;;" + sid + ")" + (system ? "(A;;GA;;;SY)" : ""));
            byte[] acl = new byte[descriptor.DiscretionaryAcl.BinaryLength];
            descriptor.DiscretionaryAcl.GetBinaryForm(acl, 0);
            aclMemory = Marshal.AllocHGlobal(acl.Length); Marshal.Copy(acl, 0, aclMemory, acl.Length);
            infoMemory = Marshal.AllocHGlobal(IntPtr.Size); Marshal.WriteIntPtr(infoMemory, aclMemory);
            Check(SetTokenInformation(token, TokenDefaultDacl, infoMemory, (uint)IntPtr.Size), "SetTokenInformation");
        } finally {
            if (infoMemory != IntPtr.Zero) Marshal.FreeHGlobal(infoMemory);
            if (aclMemory != IntPtr.Zero) Marshal.FreeHGlobal(aclMemory);
            CloseHandle(token);
        }
    }
    // A pipe created with no security attributes (always, from Node/libuv) gets the fixed named-pipe default, which
    // grants Everyone and Anonymous read; the token's default DACL does not apply. The owner replaces it after listen.
    // FA, not GA: generic bits in a stored ACE are not mapped at access-check time.
    public static void LockPipe(string name) {
        IntPtr handle = CreateFileW(name, READ_CONTROL | WRITE_DAC, 0, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
        if (handle == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateFile(pipe)");
        try {
            string sid = WindowsIdentity.GetCurrent().User.Value;
            var acl = new RawSecurityDescriptor("D:P(A;;FA;;;" + sid + ")").DiscretionaryAcl;
            byte[] bytes = new byte[acl.BinaryLength]; acl.GetBinaryForm(bytes, 0);
            uint result = SetSecurityInfo(handle, SE_KERNEL_OBJECT, DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                IntPtr.Zero, IntPtr.Zero, bytes, IntPtr.Zero);
            if (result != 0) throw new Win32Exception((int)result, "SetSecurityInfo(pipe)");
        } finally { CloseHandle(handle); }
    }
    public static string PipeAcl(string name) {
        IntPtr handle = CreateFileW(name, READ_CONTROL, 0, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
        if (handle == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateFile(pipe)");
        IntPtr owner, group, dacl, sacl, descriptor, text = IntPtr.Zero;
        try {
            uint result = GetSecurityInfo(handle, SE_KERNEL_OBJECT, DACL_SECURITY_INFORMATION, out owner, out group, out dacl, out sacl, out descriptor);
            if (result != 0) throw new Win32Exception((int)result, "GetSecurityInfo(pipe)");
            try {
                Check(ConvertSecurityDescriptorToStringSecurityDescriptor(descriptor, 1, DACL_SECURITY_INFORMATION, out text, out result), "ConvertSecurityDescriptor");
                return Marshal.PtrToStringUni(text);
            } finally { if (text != IntPtr.Zero) LocalFree(text); LocalFree(descriptor); }
        } finally { CloseHandle(handle); }
    }
    // log: the child's stdout and stderr go to this file, appended (the scheduled task's daemon.log, issue #6 B4).
    // verbatim: the rest of the line is cmd.exe's own /c line (process-tree.mjs windowsArgv), which C quoting would break.
    static string Line(string[] command, bool verbatim) {
        if (command == null || command.Length < 1) throw new ArgumentException("command-required");
        return verbatim ? Quote(command[0]) + " " + String.Join(" ", command, 1, command.Length - 1) : String.Join(" ", Array.ConvertAll(command, Quote));
    }
    // Outside every job that allows it first (W1, W2). A job that does not (a source run under another tool's job) fails
    // CreateProcess with access denied; the child then starts inside, as before.
    static bool CreateOutside(string application, string line, bool inherit, uint flags, IntPtr environment, ref STARTUPINFOEX startup, out PROCESS_INFORMATION process) {
        return CreateProcessW(application, new StringBuilder(line), IntPtr.Zero, IntPtr.Zero, inherit, flags | CREATE_BREAKAWAY_FROM_JOB,
            environment, Environment.CurrentDirectory, ref startup, out process)
            || CreateProcessW(application, new StringBuilder(line), IntPtr.Zero, IntPtr.Zero, inherit, flags,
            environment, Environment.CurrentDirectory, ref startup, out process);
    }
    // A terminal button (Console, D1) gets a new console window; an app or a page (Launch) none, like Node's detached spawn.
    // Hidden is for a console program nobody sees: a console with no window. PowerShell started by Launch has no console and
    // exits without running its script. It gets Windows' usual default DACL back, not the daemon's: WMI and the Task
    // Scheduler answer a process that SYSTEM may not open with access denied, and the installer needs both.
    // Each outlives this host and, outside the daemon's job, a daemon restart (W2). No job of its own, no wait.
    public static int Start(string[] command, IDictionary environment, bool verbatim, string mode) {
        string line = Line(command, verbatim);
        uint window = mode == "Console" ? CREATE_NEW_CONSOLE : mode == "Hidden" ? CREATE_NO_WINDOW : DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP;
        IntPtr environmentBlock = EnvironmentBlock(environment);
        try {
            var startup = new STARTUPINFOEX(); startup.StartupInfo.cb = (uint)Marshal.SizeOf(typeof(STARTUPINFO));
            PROCESS_INFORMATION process;
            Check(CreateOutside(command[0], line, false, window | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED,
                environmentBlock, ref startup, out process), "CreateProcess");
            try {
                if (mode == "Hidden") SetDefaultDacl(process.hProcess, true);
                if (ResumeThread(process.hThread) == 0xffffffff) throw new Win32Exception(Marshal.GetLastWin32Error(), "ResumeThread");
                return 0;
            } catch { TerminateProcess(process.hProcess, 1); throw; }
            finally { CloseHandle(process.hThread); CloseHandle(process.hProcess); }
        } finally { Marshal.FreeHGlobal(environmentBlock); }
    }
    // W3: the task runs conhost, which runs this host. Stopping the task (schtasks /end, Stop-ScheduledTask) ends conhost
    // only, so the Daemon host waits on its parent too; once that is gone it returns and closing the job ends node and its
    // tree. A parent already gone, or a PID reused since (created after this process), is not watched.
    static IntPtr Parent() {
        var information = new PROCESS_BASIC_INFORMATION();
        IntPtr self = GetCurrentProcess();
        if (NtQueryInformationProcess(self, 0, ref information, Marshal.SizeOf(information), IntPtr.Zero) != 0) return IntPtr.Zero;
        IntPtr parent = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, false, (uint)information.InheritedFromUniqueProcessId.ToInt64());
        if (parent == IntPtr.Zero) return IntPtr.Zero;
        long parentStart, selfStart, exit, kernel, user;
        if (GetProcessTimes(parent, out parentStart, out exit, out kernel, out user) && GetProcessTimes(self, out selfStart, out exit, out kernel, out user)
            && parentStart <= selfStart) return parent;
        CloseHandle(parent);
        return IntPtr.Zero;
    }
    static bool Query<T>(IntPtr job, int infoClass, out T value) where T : struct {
        int size = Marshal.SizeOf(typeof(T)); IntPtr memory = Marshal.AllocHGlobal(size);
        value = default(T);
        try {
            if (!QueryInformationJobObject(job, infoClass, memory, (uint)size, IntPtr.Zero)) return false;
            value = (T)Marshal.PtrToStructure(memory, typeof(T)); return true;
        } finally { Marshal.FreeHGlobal(memory); }
    }
    // The job tells this port when a process in it fails to allocate past the cap. Zero when it cannot: no hit times then.
    static IntPtr WatchJob(IntPtr job) {
        IntPtr port = CreateIoCompletionPort(new IntPtr(-1), IntPtr.Zero, UIntPtr.Zero, 1);
        if (port == IntPtr.Zero) return port;
        var link = new JOBOBJECT_ASSOCIATE_COMPLETION_PORT { CompletionKey = job, CompletionPort = port };
        int size = Marshal.SizeOf(link); IntPtr memory = Marshal.AllocHGlobal(size);
        try {
            Marshal.StructureToPtr(link, memory, false);
            if (SetInformationJobObject(job, JobObjectAssociateCompletionPortInformation, memory, (uint)size)) return port;
        } finally { Marshal.FreeHGlobal(memory); }
        CloseHandle(port);
        return IntPtr.Zero;
    }
    static readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
    static long hitAt = -1;
    // The job's committed memory now and at its peak, its cap, how many ms ago a process in it last failed to allocate past
    // the cap (null: never), and its CPU time so far (100 ns units), as JSON the daemon reads. Written to a copy that then
    // replaces the file, so a reader never sees half of one. A query or write that fails leaves the last copy.
    static void WriteStatus(IntPtr job, IntPtr port, string status) {
        uint message; UIntPtr key; IntPtr overlapped;
        while (port != IntPtr.Zero && GetQueuedCompletionStatus(port, out message, out key, out overlapped, 0))
            if (message == JOB_OBJECT_MSG_JOB_MEMORY_LIMIT) hitAt = clock.ElapsedMilliseconds;
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits; JOBOBJECT_BASIC_ACCOUNTING_INFORMATION times; JOBOBJECT_MEMORY_USAGE_INFORMATION usage;
        if (!Query(job, JobObjectExtendedLimitInformation, out limits) || !Query(job, JobObjectBasicAccountingInformation, out times)) return;
        string now = Query(job, JobObjectMemoryUsageInformation, out usage) ? usage.JobMemory.ToString() : "null";
        string hit = hitAt < 0 ? "null" : (clock.ElapsedMilliseconds - hitAt).ToString();
        try {
            string copy = status + ".tmp";
            System.IO.File.WriteAllText(copy, "{\"mem\":" + now + ",\"peak\":" + limits.PeakJobMemoryUsed.ToUInt64() + ",\"limit\":" + limits.JobMemoryLimit.ToUInt64()
                + ",\"hit\":" + hit + ",\"cpu100ns\":" + (times.TotalUserTime + times.TotalKernelTime) + "}");
            if (System.IO.File.Exists(status)) System.IO.File.Replace(copy, status, null); else System.IO.File.Move(copy, status);
        } catch (Exception) { }
    }
    // detach (a script record's "detach": true, W1): the script leaves the daemon's job into its own, and whatever it starts
    // leaves that one too, so Stop ends the script process and nothing it started. memory: the job's cap (CreateKillJob).
    // status: a file rewritten every statusMs while the child runs, and once when it exits (WriteStatus).
    public static int Run(string mode, string[] command, IDictionary environment, string log, bool verbatim, bool detach, ulong memory, string status, uint statusMs) {
        string line = Line(command, verbatim);
        IntPtr job = CreateKillJob(mode == "Daemon" ? JOB_OBJECT_LIMIT_BREAKAWAY_OK : detach ? JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK : 0, mode == "Daemon" ? 0 : memory),
            port = String.IsNullOrEmpty(status) ? IntPtr.Zero : WatchJob(job), parent = IntPtr.Zero, attributes = IntPtr.Zero, jobPointer = IntPtr.Zero, environmentBlock = IntPtr.Zero, logHandle = IntPtr.Zero;
        PROCESS_INFORMATION process = new PROCESS_INFORMATION();
        try {
            IntPtr size = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
            attributes = Marshal.AllocHGlobal(size);
            Check(InitializeProcThreadAttributeList(attributes, 1, 0, ref size), "InitializeProcThreadAttributeList");
            jobPointer = Marshal.AllocHGlobal(IntPtr.Size); Marshal.WriteIntPtr(jobPointer, job);
            Check(UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST, jobPointer,
                new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero), "UpdateProcThreadAttribute");
            var startup = new STARTUPINFOEX(); startup.StartupInfo.cb = (uint)Marshal.SizeOf(startup);
            startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES; startup.lpAttributeList = attributes;
            startup.StartupInfo.hStdInput = GetStdHandle(-10); startup.StartupInfo.hStdOutput = GetStdHandle(-11); startup.StartupInfo.hStdError = GetStdHandle(-12);
            if (!String.IsNullOrEmpty(log)) {
                logHandle = CreateFileW(log, FILE_APPEND_DATA | FILE_READ_ATTRIBUTES | SYNCHRONIZE, 7, IntPtr.Zero, OPEN_ALWAYS, 0, IntPtr.Zero);
                if (logHandle == new IntPtr(-1)) { logHandle = IntPtr.Zero; throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateFile(log)"); }
                Check(SetHandleInformation(logHandle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT), "SetHandleInformation(log)");
                startup.StartupInfo.hStdOutput = logHandle; startup.StartupInfo.hStdError = logHandle;
            }
            environmentBlock = EnvironmentBlock(environment);
            uint flags = CREATE_SUSPENDED | CREATE_NEW_PROCESS_GROUP | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT;
            Check(detach ? CreateOutside(command[0], line, true, flags, environmentBlock, ref startup, out process)
                : CreateProcessW(command[0], new StringBuilder(line), IntPtr.Zero, IntPtr.Zero, true, flags,
                environmentBlock, Environment.CurrentDirectory, ref startup, out process), "CreateProcess");
            if (mode == "Daemon") { SetDefaultDacl(process.hProcess, false); parent = Parent(); }
            if (ResumeThread(process.hThread) == 0xffffffff) throw new Win32Exception(Marshal.GetLastWin32Error(), "ResumeThread");
            if (parent != IntPtr.Zero && WaitForMultipleObjects(2, new [] { process.hProcess, parent }, false, INFINITE) == 1) return 1;
            if (String.IsNullOrEmpty(status)) WaitForSingleObject(process.hProcess, INFINITE);
            else {
                while (WaitForSingleObject(process.hProcess, statusMs) == WAIT_TIMEOUT) WriteStatus(job, port, status);
                WriteStatus(job, port, status);
            }
            uint code; Check(GetExitCodeProcess(process.hProcess, out code), "GetExitCodeProcess");
            return unchecked((int)code);
        } catch {
            if (process.hProcess != IntPtr.Zero) TerminateProcess(process.hProcess, 1);
            throw;
        } finally {
            if (process.hThread != IntPtr.Zero) CloseHandle(process.hThread);
            if (process.hProcess != IntPtr.Zero) CloseHandle(process.hProcess);
            if (parent != IntPtr.Zero) CloseHandle(parent);
            if (attributes != IntPtr.Zero) { DeleteProcThreadAttributeList(attributes); Marshal.FreeHGlobal(attributes); }
            if (jobPointer != IntPtr.Zero) Marshal.FreeHGlobal(jobPointer);
            if (environmentBlock != IntPtr.Zero) Marshal.FreeHGlobal(environmentBlock);
            if (logHandle != IntPtr.Zero) CloseHandle(logHandle);
            if (job != IntPtr.Zero) CloseHandle(job);
            if (port != IntPtr.Zero) CloseHandle(port);
        }
    }
}
'@
if ($Mode -eq 'Compile') { Add-Type -TypeDefinition $source -OutputAssembly $Out; exit 0 }
# E4: compiling the class costs every host start 1-3 s (csc). package-windows.mjs compiles it once, at build, beside this
# script in the installed app; a source run has no DLL and compiles here.
$dll = Join-Path $PSScriptRoot 'P9WindowsHost.dll'
if (Test-Path -LiteralPath $dll) { Add-Type -LiteralPath $dll } else { Add-Type -TypeDefinition $source }

if ($Mode -eq 'PipeAcl' -or $Mode -eq 'PipeLock') {
  if ([string]::IsNullOrWhiteSpace($Pipe)) { throw 'pipe-required' }
  # PipeLock (the daemon, right after listen) sets the owner-only DACL, then verifies it like PipeAcl (read-only) does.
  if ($Mode -eq 'PipeLock') { [P9WindowsHost]::LockPipe($Pipe) }
  $acl = [P9WindowsHost]::PipeAcl($Pipe)
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  # Windows may store GA mapped to file rights (FA) and add ACE flags, so check the parsed ACEs, not the SDDL text.
  $aces = @((New-Object Security.AccessControl.RawSecurityDescriptor($acl)).DiscretionaryAcl)
  $bad = @($aces | Where-Object { $_.AceType -ne 'AccessAllowed' -or $_.SecurityIdentifier -ne $sid })
  $fullAccess = @($aces | Where-Object { ($_.AccessMask -band 0x10000000) -ne 0 -or ($_.AccessMask -band 0x001F01FF) -eq 0x001F01FF })
  if ($aces.Count -lt 1 -or $bad.Count -gt 0 -or $fullAccess.Count -lt 1) { throw 'pipe-acl-not-current-user-only' }
  $acl
  exit 0
}
if ([string]::IsNullOrWhiteSpace($Payload)) { throw 'payload-required' }
$decoded = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload)) | ConvertFrom-Json
$command = @($decoded.argv | ForEach-Object { [string]$_ })
$environment = @{}
$decoded.env.psobject.Properties | ForEach-Object { $environment[$_.Name] = [string]$_.Value }
if ($Log) {
  # One old copy at 5 MB, here at the host's start and every 10 min by the running daemon (windows.mjs trimLog).
  if ((Test-Path -LiteralPath $Log) -and (Get-Item -LiteralPath $Log).Length -gt 5MB) { Move-Item -LiteralPath $Log -Destination ($Log + '.1') -Force }
  Add-Content -LiteralPath $Log -Value ((Get-Date -Format o) + ' host started')
}
$verbatim = [bool]$decoded.verbatim
if ($Mode -in 'Console', 'Launch', 'Hidden') { exit [P9WindowsHost]::Start($command, $environment, $verbatim, $Mode) }
$code = [P9WindowsHost]::Run($Mode, $command, $environment, $Log, $verbatim, [bool]$decoded.detach, [uint64]$decoded.mem, [string]$decoded.status,
  [uint32]$(if ($decoded.statusMs) { $decoded.statusMs } else { 5000 }))
# A daemon that ended badly (killed, or dead before it could write) leaves no line of its own: the host writes gone with
# the exit code it read, through events.cjs, to the file main.mjs uses (beside p9.db: --ownership, else LOCALAPPDATA\P9).
# It also does when this host's own parent died first (Run returns 1).
if ($Mode -eq 'Daemon' -and $code -ne 0) {
  $events = Join-Path $PSScriptRoot '..\apps\server\events.cjs'
  $at = [Array]::IndexOf([string[]]$command, '--ownership')
  $folder = if ($at -ge 0 -and $at + 1 -lt $command.Count) { $command[$at + 1] } else { Join-Path $(if ($environment['LOCALAPPDATA']) { $environment['LOCALAPPDATA'] } else { $env:LOCALAPPDATA }) 'P9' }
  if (Test-Path -LiteralPath $events) { try { & $command[0] $events gone (Join-Path $folder 'p9-events.jsonl') $code 2>$null | Out-Null } catch {} }
}
exit $code
