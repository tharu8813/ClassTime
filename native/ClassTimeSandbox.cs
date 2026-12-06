using System;
using System.IO;
using System.Text;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;
using System.Web.Script.Serialization;

// Runs one student program (or compiler) inside a fresh AppContainer with no capabilities
// (so no network), inside a Job Object (memory, process count, CPU time, kill-on-close).
// The container may read/execute the toolchain roots and fully use the temporary work
// directory; nothing else. docs/RUNTIME_DESIGN.md §3.3, §4.4.
//
// Request (JSON file, argv[0]):
//   binary, args[], cwd            program to start; binary must be inside a root or cwd
//   language                       java | python | csharp | c (GCC: bin on PATH) | native  → fixed environment block
//   roots[]                        toolchain folders (legacy: "jdk")
//   mode                           batch (wall-clock limit) | interactive (CPU limit, long wall cap)
//   isolation                      appcontainer (default) | lowintegrity | job
//                                  The competition track (docs/COMPETITION_DESIGN.md §6) needs localhost
//                                  databases, which AppContainer blocks: lowintegrity runs the program
//                                  with a Low integrity copy of this token (no writes to user files, but
//                                  reads and network are allowed); job adds only the Job Object limits.
//   timeLimitMs, cpuTimeMs, memoryMb, cancelFile, ownerPid (host process lifetime)
//   consoleCodePage                (optional, e.g. 65001) the child shares this helper's windowless console
//                                  set to that code page. .NET Framework programs read redirected stdin in
//                                  the console's code page (CP949 on Korean Windows), so UTF-8 input with
//                                  Korean text arrives broken unless the console says UTF-8.
// Status (JSON file, argv[1]): created, exitCode, timedOut, canceled, cpuLimited,
//   memoryLimited, cpuMs, peakMemoryMb, error
// The child inherits this helper's stdin/stdout/stderr, so the host can stream both ways.
internal static class ClassTimeSandbox {
    [StructLayout(LayoutKind.Sequential)] struct Caps { public IntPtr Sid, Capabilities; public uint Count, Reserved; }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct Startup {
        public int cb; public string reserved, desktop, title; public uint x,y,xSize,ySize,xChars,yChars,fill,flags;
        public short show, reservedSize; public IntPtr reservedPtr, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)] struct StartupEx { public Startup info; public IntPtr attributes; }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public uint pid, tid; }
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
        public long processTime, jobTime; public uint flags; public UIntPtr minWorkingSet,maxWorkingSet;
        public uint activeProcesses; public UIntPtr affinity; public uint priority,scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct Io { public ulong readOps,writeOps,otherOps,readBytes,writeBytes,otherBytes; }
    [StructLayout(LayoutKind.Sequential)] struct Limits { public BasicLimits basic; public Io io; public UIntPtr processMemory,jobMemory,peakProcess,peakJob; }
    [StructLayout(LayoutKind.Sequential)] struct Accounting { public long userTime, kernelTime, periodUser, periodKernel; public uint pageFaults, totalProcesses, activeProcesses, terminatedProcesses; }
    [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int CreateAppContainerProfile(string name,string display,string description,IntPtr capabilities,uint count,out IntPtr sid);
    [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int DeleteAppContainerProfile(string name);
    [DllImport("advapi32.dll")] static extern IntPtr FreeSid(IntPtr sid);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string application,StringBuilder command,IntPtr processSecurity,IntPtr threadSecurity,bool inherit,uint flags,IntPtr environment,string cwd,ref StartupEx startup,out ProcessInfo process);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security,string name);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,ref Limits limits,uint size);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int kind,out Accounting info,uint size,IntPtr returned);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int kind,out Limits info,uint size,IntPtr returned);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetConsoleCP(uint codePage);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetConsoleOutputCP(uint codePage);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint timeout);
    [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process,uint code);
    [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job,uint code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle,uint mask,uint flags);
    [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string sddl,uint revision,out IntPtr descriptor,out uint size);
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool GetSecurityDescriptorSacl(IntPtr descriptor,out bool present,out IntPtr sacl,out bool defaulted);
    [DllImport("advapi32.dll",CharSet=CharSet.Unicode)] static extern uint SetNamedSecurityInfo(string name,int type,uint info,IntPtr owner,IntPtr group,IntPtr dacl,IntPtr sacl);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool DefineDosDevice(uint flags,string name,string target);
    [StructLayout(LayoutKind.Sequential)] struct MandatoryLabel { public IntPtr Sid; public uint Attributes; }
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool DuplicateTokenEx(IntPtr token,uint access,IntPtr attributes,int level,int type,out IntPtr duplicate);
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool SetTokenInformation(IntPtr token,int kind,ref MandatoryLabel label,uint size);
    [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertStringSidToSid(string sid,out IntPtr result);
    [DllImport("advapi32.dll",SetLastError=true)] static extern int GetLengthSid(IntPtr sid);
    [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { public int length; public IntPtr descriptor; public bool inherit; }
    [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr mode,uint flags,uint access,ref SecurityAttributes attributes);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcessAsUser(IntPtr token,string application,StringBuilder command,IntPtr processSecurity,IntPtr threadSecurity,bool inherit,uint flags,IntPtr environment,string cwd,ref StartupEx startup,out ProcessInfo process);

    const string AllApplicationPackages = "S-1-15-2-1";
    static void Check(bool ok) { if(!ok)throw new Win32Exception(Marshal.GetLastWin32Error()); }
    static void Grant(string folder,SecurityIdentifier sid,FileSystemRights rights,bool remove) {
        string mutexName="Local\\ClassTimeAcl-"+Convert.ToBase64String(System.Security.Cryptography.SHA256.Create().ComputeHash(Encoding.UTF8.GetBytes(folder.ToUpperInvariant()))).Replace('/','_').Replace('+','-');
        using(Mutex mutex=new Mutex(false,mutexName)) {
            try { mutex.WaitOne(); } catch(AbandonedMutexException) {}
            try {
                DirectorySecurity security=Directory.GetAccessControl(folder);
                FileSystemAccessRule rule=new FileSystemAccessRule(sid,rights,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow);
                if(remove)security.RemoveAccessRuleSpecific(rule);else security.AddAccessRule(rule);
                Directory.SetAccessControl(folder,security);
            } finally { mutex.ReleaseMutex(); }
        }
    }
    // Toolchains installed by ClassTime (and Program Files) already let every AppContainer read
    // them. Re-granting per run would propagate an ACE over thousands of files each time.
    static bool AppContainersCanRead(string folder) {
        try {
            AuthorizationRuleCollection rules=Directory.GetAccessControl(folder,AccessControlSections.Access).GetAccessRules(true,true,typeof(SecurityIdentifier));
            foreach(FileSystemAccessRule rule in rules) {
                // ClassTime's store uses one inheritable RX ACE; Program Files splits it into an RX ACE
                // for the folder plus an inherit-only generic one. Either way the folder ACE is RX.
                if(rule.IdentityReference.Value==AllApplicationPackages&&rule.AccessControlType==AccessControlType.Allow
                    &&(rule.PropagationFlags&PropagationFlags.InheritOnly)==0
                    &&(rule.FileSystemRights&FileSystemRights.ReadAndExecute)==FileSystemRights.ReadAndExecute)return true;
            }
        } catch {}
        return false;
    }
    static string MapDrive(string target) {
        using(Mutex mutex=new Mutex(false,@"Local\ClassTimeDriveMapping")) {
            try{mutex.WaitOne();}catch(AbandonedMutexException){}
            try {
                foreach(char letter in "ZYXWVUTSRQPONMLKJIHGFED") {
                    string drive=letter+":";bool used=false;
                    foreach(DriveInfo existing in DriveInfo.GetDrives())if(existing.Name.StartsWith(drive,StringComparison.OrdinalIgnoreCase))used=true;
                    if(!used){Check(DefineDosDevice(9,drive,@"\??\"+target));return drive;}
                }
                throw new Exception("No temporary drive available for protected execution");
            } finally {mutex.ReleaseMutex();}
        }
    }
    static void LowIntegrity(string folder) {
        IntPtr descriptor=IntPtr.Zero,sacl; uint size; bool present,defaulted;
        Check(ConvertStringSecurityDescriptorToSecurityDescriptor("S:(ML;OICI;NW;;;LW)",1,out descriptor,out size));
        try {
            Check(GetSecurityDescriptorSacl(descriptor,out present,out sacl,out defaulted));
            uint code=SetNamedSecurityInfo(folder,1,0x10,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,sacl);
            if(code!=0)throw new Win32Exception((int)code);
        } finally { LocalFree(descriptor); }
    }
    static string Quote(string value) {
        StringBuilder output=new StringBuilder("\"");int slash=0;
        foreach(char c in value) {
            if(c=='\\') {slash++;continue;}
            if(c=='"') {output.Append('\\',slash*2+1);output.Append(c);}else {output.Append('\\',slash);output.Append(c);} slash=0;
        }
        output.Append('\\',slash*2);output.Append('"');return output.ToString();
    }
    static bool Inside(string path,string folder) {
        return path.StartsWith(folder.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase);
    }

    // Real folder → temporary drive letter. Longest folders are replaced first so a root
    // nested in another never gets a half-replaced path.
    sealed class Aliases {
        readonly List<KeyValuePair<string,string>> map=new List<KeyValuePair<string,string>>();
        public void Add(string folder,string drive){map.Add(new KeyValuePair<string,string>(folder.TrimEnd('\\'),drive));map.Sort((a,b)=>b.Key.Length.CompareTo(a.Key.Length));}
        public string Apply(string value){
            foreach(KeyValuePair<string,string> item in map){int at=value.IndexOf(item.Key,StringComparison.OrdinalIgnoreCase);if(at>=0)return value.Substring(0,at)+item.Value+value.Substring(at+item.Key.Length);}
            return value;
        }
    }

    // The only environment a student program sees: fixed per language, never inherited and
    // never taken from the request, so a forged request cannot inject variables.
    static string EnvironmentBlock(string language,string work,string root) {
        SortedDictionary<string,string> env=new SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        string system=Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        env["SystemRoot"]=system; env["WINDIR"]=system;
        string bin=root==null?null:(language=="java"||language=="c"?Path.Combine(root,"bin"):root);
        env["PATH"]=(bin!=null?bin+";":"")+Path.Combine(system,"System32");
        foreach(string key in new string[]{"TEMP","TMP","USERPROFILE","LOCALAPPDATA","APPDATA","HOME"})env[key]=work;
        if(language=="java"&&root!=null)env["JAVA_HOME"]=root;
        if(language=="python"){env["PYTHONNOUSERSITE"]="1";env["PYTHONUTF8"]="1";env["PYTHONIOENCODING"]="utf-8";env["PYTHONDONTWRITEBYTECODE"]="1";}
        if(language=="csharp"&&root!=null){
            env["DOTNET_ROOT"]=root;env["DOTNET_CLI_HOME"]=work;env["NUGET_PACKAGES"]=Path.Combine(work,"nuget");env["DOTNET_MULTILEVEL_LOOKUP"]="0";
            env["DOTNET_NOLOGO"]="1";env["DOTNET_CLI_TELEMETRY_OPTOUT"]="1";env["DOTNET_SKIP_FIRST_TIME_EXPERIENCE"]="1";
            env["DOTNET_GENERATE_ASPNET_CERTIFICATE"]="false";env["DOTNET_ADD_GLOBAL_TOOLS_TO_PATH"]="false";env["DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE"]="1";
        }
        StringBuilder block=new StringBuilder();foreach(KeyValuePair<string,string> item in env)block.Append(item.Key).Append('=').Append(item.Value).Append('\0');block.Append('\0');return block.ToString();
    }

    static long Number(Dictionary<string,object> request,string key,long fallback) {
        object value; return request.TryGetValue(key,out value)&&value!=null?Convert.ToInt64(value):fallback;
    }
    static string Text(Dictionary<string,object> request,string key,string fallback) {
        object value; return request.TryGetValue(key,out value)&&value is string?(string)value:fallback;
    }

    static int Execute(Dictionary<string,object> request,string statusFile) {
        string cwd=Path.GetFullPath((string)request["cwd"]), binary=Path.GetFullPath((string)request["binary"]);
        string language=Text(request,"language","java"), mode=Text(request,"mode","batch"), isolation=Text(request,"isolation","appcontainer");
        if(Array.IndexOf(new string[]{"java","python","csharp","c","native"},language)<0)throw new Exception("Invalid sandbox language");
        if(Array.IndexOf(new string[]{"appcontainer","lowintegrity","job"},isolation)<0)throw new Exception("Invalid sandbox isolation");
        bool container=isolation=="appcontainer";
        List<string> roots=new List<string>();
        object rawRoots;
        if(request.TryGetValue("roots",out rawRoots)&&rawRoots is ArrayList)foreach(object root in (ArrayList)rawRoots)roots.Add(Path.GetFullPath((string)root).TrimEnd('\\'));
        else if(request.ContainsKey("jdk"))roots.Add(Path.GetFullPath((string)request["jdk"]).TrimEnd('\\'));
        if(!Directory.Exists(cwd))throw new Exception("Invalid sandbox paths");
        foreach(string root in roots)if(!Directory.Exists(root)||Inside(cwd,root)||Inside(root,cwd))throw new Exception("Invalid sandbox paths");
        bool allowed=Inside(binary,cwd);
        foreach(string root in roots)if(Inside(binary,root))allowed=true;
        if(!allowed)throw new Exception("Invalid sandbox paths");
        long cpuLimitMs=Number(request,"cpuTimeMs",0), wallLimitMs=Number(request,"timeLimitMs",5000), memoryMb=Number(request,"memoryMb",768);
        string cancelFile=Text(request,"cancelFile",null);
        // GUI grading (C6): the program's windows go to a private desktop nobody looks at, so a re-grade of
        // many submissions does not flash forms and message boxes over the user's screen.
        object desktopValue; bool hiddenDesktop=!container&&request.TryGetValue("desktop",out desktopValue)&&desktopValue is bool&&(bool)desktopValue;
        IntPtr desktop=IntPtr.Zero; string desktopName=null, containerTemp=null;

        string profileName="ClassTime.Run."+Guid.NewGuid().ToString("N");
        IntPtr sid=IntPtr.Zero,lowToken=IntPtr.Zero,lowSid=IntPtr.Zero,attrs=IntPtr.Zero,capsMemory=IntPtr.Zero,handlesMemory=IntPtr.Zero,envMemory=IntPtr.Zero,job=IntPtr.Zero;
        IntPtr ownerHandle=IntPtr.Zero;
        ProcessInfo process=new ProcessInfo(); SecurityIdentifier identity=null; bool workGranted=false,assigned=false;
        List<string> granted=new List<string>(), drives=new List<string>(), driveTargets=new List<string>();
        try {
            long ownerPid=Number(request,"ownerPid",0);
            if(ownerPid<=0||ownerPid>uint.MaxValue)throw new Exception("Missing sandbox owner process");
            ownerHandle=OpenProcess(0x00100000,false,(uint)ownerPid);Check(ownerHandle!=IntPtr.Zero);
            if(WaitForSingleObject(ownerHandle,0)!=258)throw new Exception("Sandbox owner has exited");
            Aliases aliases=new Aliases();
            string workDrive=cwd.TrimEnd('\\'), primaryRoot=roots.Count>0?roots[0]+"\\":null;
            if(container) {
                int code=CreateAppContainerProfile(profileName,profileName,"ClassTime isolated execution",IntPtr.Zero,0,out sid);
                if(code<0)Marshal.ThrowExceptionForHR(code);
                identity=new SecurityIdentifier(sid);
                workDrive=MapDrive(cwd);drives.Add(workDrive);driveTargets.Add(cwd);aliases.Add(cwd,workDrive);
                primaryRoot=null;
                foreach(string root in roots) {
                    string drive=MapDrive(root);drives.Add(drive);driveTargets.Add(root);aliases.Add(root,drive);
                    if(primaryRoot==null)primaryRoot=drive+"\\";
                    if(!AppContainersCanRead(root)){Grant(root,identity,FileSystemRights.ReadAndExecute,false);granted.Add(root);}
                }
                Grant(cwd,identity,FileSystemRights.FullControl,false);workGranted=true;LowIntegrity(cwd);
                // GetTempPath() of an AppContainer process is %LOCALAPPDATA%\Packages\<container>\AC\Temp, and
                // LOCALAPPDATA is the work folder here, so that folder must exist inside it. GCC (cc1/as/ld) and
                // other native tools ask Windows for their temp folder instead of reading TEMP. Created through the
                // work folder's drive letter, so a deep work folder never exceeds MAX_PATH.
                containerTemp=Path.Combine(workDrive+"\\","Packages",profileName);
                Directory.CreateDirectory(Path.Combine(containerTemp,"AC","Temp"));
            } else if(isolation=="lowintegrity") {
                // A Low integrity process may write only to Low-labelled objects: the work folder.
                LowIntegrity(cwd);
                IntPtr own;Check(OpenProcessToken(GetCurrentProcess(),0x0002|0x0001|0x0008|0x0080,out own));
                try{Check(DuplicateTokenEx(own,0x0002|0x0001|0x0008|0x0080|0x0100,IntPtr.Zero,2,1,out lowToken));}finally{CloseHandle(own);}
                Check(ConvertStringSidToSid("S-1-16-4096",out lowSid));
                MandatoryLabel label=new MandatoryLabel();label.Sid=lowSid;label.Attributes=0x20;
                Check(SetTokenInformation(lowToken,25,ref label,(uint)(Marshal.SizeOf(typeof(MandatoryLabel))+GetLengthSid(lowSid))));
            }
            job=CreateJobObject(IntPtr.Zero,null);Check(job!=IntPtr.Zero);
            Limits limits=new Limits();limits.basic.flags=0x2000|0x8|0x200;limits.basic.activeProcesses=16;
            limits.jobMemory=new UIntPtr((ulong)memoryMb*1024UL*1024UL);
            Check(SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(Limits))));
            IntPtr size=IntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref size);
            attrs=Marshal.AllocHGlobal(size);Check(InitializeProcThreadAttributeList(attrs,2,0,ref size));
            if(container) {
                Caps caps=new Caps();caps.Sid=sid;capsMemory=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Caps)));Marshal.StructureToPtr(caps,capsMemory,false);
                Check(UpdateProcThreadAttribute(attrs,0,new IntPtr(0x20009),capsMemory,new IntPtr(Marshal.SizeOf(typeof(Caps))),IntPtr.Zero,IntPtr.Zero));
            }
            StartupEx startup=new StartupEx();startup.attributes=attrs;startup.info.cb=Marshal.SizeOf(typeof(StartupEx));startup.info.flags=0x100;
            if(hiddenDesktop) {
                IntPtr descriptor;uint descriptorSize;
                // Everyone may use it; the Low label lets a Low integrity program create windows there.
                Check(ConvertStringSecurityDescriptorToSecurityDescriptor("D:(A;;GA;;;WD)S:(ML;;NW;;;LW)",1,out descriptor,out descriptorSize));
                try {
                    SecurityAttributes security=new SecurityAttributes();security.length=Marshal.SizeOf(typeof(SecurityAttributes));security.descriptor=descriptor;
                    desktopName="ClassTime-"+Guid.NewGuid().ToString("N");
                    desktop=CreateDesktop(desktopName,IntPtr.Zero,IntPtr.Zero,0,0x10000000,ref security);Check(desktop!=IntPtr.Zero);
                } finally { LocalFree(descriptor); }
                startup.info.desktop="WinSta0\\"+desktopName;
            }
            startup.info.input=GetStdHandle(-10);startup.info.output=GetStdHandle(-11);startup.info.error=GetStdHandle(-12);
            IntPtr[] handles=new IntPtr[]{startup.info.input,startup.info.output,startup.info.error};
            handlesMemory=Marshal.AllocHGlobal(IntPtr.Size*handles.Length);
            for(int i=0;i<handles.Length;i++){Check(SetHandleInformation(handles[i],1,1));Marshal.WriteIntPtr(handlesMemory,i*IntPtr.Size,handles[i]);}
            Check(UpdateProcThreadAttribute(attrs,0,new IntPtr(0x20002),handlesMemory,new IntPtr(IntPtr.Size*handles.Length),IntPtr.Zero,IntPtr.Zero));
            StringBuilder command=new StringBuilder(Quote(aliases.Apply(binary)));
            foreach(object argument in (ArrayList)request["args"])command.Append(' ').Append(Quote(aliases.Apply((string)argument)));
            // Without a console code page request the child gets its own windowless console (CREATE_NO_WINDOW).
            uint creation=0x80000|0x400|0x4|0x08000000; long codePage=Number(request,"consoleCodePage",0);
            if(codePage>0) {
                Check(SetConsoleCP((uint)codePage));
                Check(SetConsoleOutputCP((uint)codePage));
                creation&=~0x08000000u;
            }
            envMemory=Marshal.StringToHGlobalUni(EnvironmentBlock(language,workDrive+"\\",primaryRoot==null?null:primaryRoot.TrimEnd('\\')));
            if(WaitForSingleObject(ownerHandle,0)!=258)throw new Exception("Sandbox owner has exited");
            if(lowToken!=IntPtr.Zero)Check(CreateProcessAsUser(lowToken,aliases.Apply(binary),command,IntPtr.Zero,IntPtr.Zero,true,creation,envMemory,workDrive+"\\",ref startup,out process));
            else Check(CreateProcess(aliases.Apply(binary),command,IntPtr.Zero,IntPtr.Zero,true,creation,envMemory,workDrive+"\\",ref startup,out process));
            Check(AssignProcessToJobObject(job,process.process));assigned=true;
            if(WaitForSingleObject(ownerHandle,0)!=258)throw new Exception("Sandbox owner has exited");
            Check(ResumeThread(process.thread)!=0xffffffff);

            bool timedOut=false,canceled=false,cpuLimited=false,ownerExited=false;long cpuMs=0;
            DateTime deadline=DateTime.UtcNow.AddMilliseconds(wallLimitMs);
            while(WaitForSingleObject(process.process,50)==258) {
                Accounting accounting;
                if(QueryInformationJobObject(job,1,out accounting,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero))cpuMs=(accounting.userTime+accounting.kernelTime)/10000;
                ownerExited=WaitForSingleObject(ownerHandle,0)!=258;
                canceled=ownerExited||(cancelFile!=null&&File.Exists(cancelFile));
                timedOut=DateTime.UtcNow>=deadline;
                cpuLimited=cpuLimitMs>0&&cpuMs>=cpuLimitMs;
                if(canceled||timedOut||cpuLimited){TerminateJobObject(job,124);WaitForSingleObject(process.process,5000);break;}
            }
            uint exit;Check(GetExitCodeProcess(process.process,out exit));
            // A student process can exit while descendants are still alive. Stop the entire job
            // before publishing completion or revoking temporary ACLs and drive aliases.
            Check(TerminateJobObject(job,124));
            Accounting final;
            DateTime cleanupDeadline=DateTime.UtcNow.AddSeconds(5);
            while(true) {
                Check(QueryInformationJobObject(job,1,out final,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero));
                if(final.activeProcesses==0)break;
                if(DateTime.UtcNow>=cleanupDeadline)throw new Exception("Sandbox child processes did not terminate");
                Thread.Sleep(25);
            }
            cpuMs=(final.userTime+final.kernelTime)/10000;
            Limits usage; long peakMb=0;
            if(QueryInformationJobObject(job,9,out usage,(uint)Marshal.SizeOf(typeof(Limits)),IntPtr.Zero))peakMb=(long)(usage.peakJob.ToUInt64()/(1024UL*1024UL));
            bool memoryLimited=exit!=0&&peakMb>=memoryMb*97/100;
            File.WriteAllText(statusFile,new JavaScriptSerializer().Serialize(new { created=true, exitCode=exit, timedOut=timedOut, canceled=canceled,
                cpuLimited=cpuLimited, memoryLimited=memoryLimited, ownerExited=ownerExited, cpuMs=cpuMs, peakMemoryMb=peakMb, mode=mode, isolation=isolation }),Encoding.UTF8);
            return unchecked((int)exit);
        } finally {
            if(process.process!=IntPtr.Zero&&!assigned)TerminateProcess(process.process,125);
            if(job!=IntPtr.Zero){TerminateJobObject(job,125);CloseHandle(job);}
            if(ownerHandle!=IntPtr.Zero)CloseHandle(ownerHandle);
            if(desktop!=IntPtr.Zero)CloseDesktop(desktop);
            if(lowToken!=IntPtr.Zero)CloseHandle(lowToken);if(lowSid!=IntPtr.Zero)LocalFree(lowSid);
            if(process.thread!=IntPtr.Zero)CloseHandle(process.thread);if(process.process!=IntPtr.Zero)CloseHandle(process.process);
            if(attrs!=IntPtr.Zero){DeleteProcThreadAttributeList(attrs);Marshal.FreeHGlobal(attrs);}
            if(capsMemory!=IntPtr.Zero)Marshal.FreeHGlobal(capsMemory);if(handlesMemory!=IntPtr.Zero)Marshal.FreeHGlobal(handlesMemory);if(envMemory!=IntPtr.Zero)Marshal.FreeHGlobal(envMemory);
            if(identity!=null){
                try{if(workGranted)Grant(cwd,identity,FileSystemRights.FullControl,true);}catch{}
                foreach(string root in granted){try{Grant(root,identity,FileSystemRights.ReadAndExecute,true);}catch{}}
            }
            if(containerTemp!=null){ // before the drive letter goes away
                try{Directory.Delete(containerTemp,true);}catch{}
                try{string packages=Path.GetDirectoryName(containerTemp);if(Directory.GetFileSystemEntries(packages).Length==0)Directory.Delete(packages);}catch{}
            }
            for(int i=0;i<drives.Count;i++)DefineDosDevice(15,drives[i],@"\??\"+driveTargets[i]);
            if(sid!=IntPtr.Zero)FreeSid(sid);DeleteAppContainerProfile(profileName);
        }
    }
    public static int Main(string[] args) {
        if(args.Length!=2)return 125;
        try { var request=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(args[0]));return Execute(request,args[1]); }
        catch(Exception error){File.WriteAllText(args[1],new JavaScriptSerializer().Serialize(new { created=false, error=error.Message }),Encoding.UTF8);return 125;}
    }
}
