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
    [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int DeriveAppContainerSidFromAppContainerName(string name,out IntPtr sid);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint QueryDosDevice(string name,StringBuilder target,int max);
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

    // An exclusive, durable write-ahead log lives outside the AppContainer's work directory.
    // A record is flushed BEFORE the corresponding Windows resource is created or modified.
    const string RecoveryFile="recovery.jsonl";
    static string CurrentUser() { using(WindowsIdentity user=WindowsIdentity.GetCurrent())return user.User.Value; }
    static int CurrentSession() { using(System.Diagnostics.Process p=System.Diagnostics.Process.GetCurrentProcess())return p.SessionId; }
    static bool IsReparse(string path) { return (File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0; }
    static bool IsJournalDirectory(string directory) {
        string parent=Path.GetDirectoryName(Path.GetFullPath(directory));
        return string.Equals(parent.TrimEnd('\\'),Path.GetFullPath(Path.GetTempPath()).TrimEnd('\\'),StringComparison.OrdinalIgnoreCase)
            && System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(directory),@"^ct-host-[A-Za-z0-9]{6,32}$")
            && Directory.Exists(directory)&&!IsReparse(directory);
    }
    static void Record(FileStream journal,object item) {
        byte[] data=Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(item)+"\n");
        if(journal.Length+data.Length>65536)throw new Exception("Sandbox recovery record too large");
        journal.Seek(0,SeekOrigin.End);journal.Write(data,0,data.Length);journal.Flush(true);
    }
    static string RecoveryPath(string value) {
        if(string.IsNullOrEmpty(value)||!System.Text.RegularExpressions.Regex.IsMatch(value,@"^[A-Za-z]:\\")
            ||value.Substring(2).Contains(":")||Path.GetFullPath(value)!=value||value.Length<=3)
            throw new Exception("Invalid sandbox recovery path");
        return value;
    }
    static bool ExistingOrdinaryDirectory(string folder) {
        try {
            FileAttributes attr=File.GetAttributes(folder);
            if((attr&FileAttributes.Directory)==0||(attr&FileAttributes.ReparsePoint)!=0)
                throw new Exception("Unsafe sandbox recovery directory");
            // Do not traverse a reparse point substituted for any ancestor.
            for(DirectoryInfo p=Directory.GetParent(folder);p!=null;p=p.Parent)
                if((p.Attributes&FileAttributes.ReparsePoint)!=0)throw new Exception("Unsafe sandbox recovery ancestor");
            return true;
        } catch(DirectoryNotFoundException) { return false; }
        catch(FileNotFoundException) { return false; }
    }
    static string DeviceTarget(string drive) {
        StringBuilder buffer=new StringBuilder(32768);
        if(QueryDosDevice(drive,buffer,buffer.Capacity)==0) {
            int error=Marshal.GetLastWin32Error();if(error==2)return null;throw new Win32Exception(error);
        }
        return buffer.ToString().Split('\0')[0];
    }
    static void RemoveDrive(string drive,string folder) {
        string target=@"\??\"+folder;
        // Never remove a different/reassigned mapping.
        if(string.Equals(DeviceTarget(drive),target,StringComparison.OrdinalIgnoreCase))
            Check(DefineDosDevice(15,drive,target));
    }
    static bool ReplayJournal(FileStream stream) {
        if(stream.Length>65536)throw new Exception("Sandbox recovery record too large");
        stream.Position=0;
        string data;using(StreamReader reader=new StreamReader(stream,Encoding.UTF8,false,4096,true))data=reader.ReadToEnd();
        string[] lines=data.Split('\n');
        // Ignore only a trailing incomplete record: no resource operation follows an unflushed record.
        if(lines.Length==1)return true;
        var serializer=new JavaScriptSerializer();
        var header=serializer.Deserialize<Dictionary<string,object>>(lines[0]);
        string profile=Text(header,"profile",null);
        if(Text(header,"kind",null)!="header"||Number(header,"version",0)!=1||
            !System.Text.RegularExpressions.Regex.IsMatch(profile??"",@"^ClassTime\.Run\.[0-9a-f]{32}$"))
            throw new Exception("Invalid sandbox recovery header");
        if(Text(header,"user",null)!=CurrentUser()||Number(header,"session",-1)!=CurrentSession())return false;
        string work=RecoveryPath(Text(header,"work",null));
        var allowed=new HashSet<string>(StringComparer.OrdinalIgnoreCase);allowed.Add(work);
        object raw;if(!header.TryGetValue("roots",out raw)||!(raw is ArrayList))throw new Exception("Invalid sandbox recovery roots");
        foreach(object entry in (ArrayList)raw)allowed.Add(RecoveryPath((string)entry));
        var entries=new List<Dictionary<string,object>>();
        for(int i=1;i<lines.Length-1;i++){
            var item=serializer.Deserialize<Dictionary<string,object>>(lines[i]);
            string kind=Text(item,"kind",null),folder=RecoveryPath(Text(item,"path",null));
            if(!allowed.Contains(folder)||!(kind=="drive"||kind=="grant"))throw new Exception("Invalid sandbox recovery entry");
            if(kind=="drive"&&!System.Text.RegularExpressions.Regex.IsMatch(Text(item,"drive",""),@"^[D-Z]:$"))
                throw new Exception("Invalid sandbox recovery drive");
            if(kind=="grant"&&Text(item,"rights",null)!=(string.Equals(work,folder,StringComparison.OrdinalIgnoreCase)?"write":"read"))
                throw new Exception("Invalid sandbox recovery permission");
            entries.Add(item);
        }
        IntPtr derived=IntPtr.Zero;
        try{
            int code=DeriveAppContainerSidFromAppContainerName(profile,out derived);
            if(code<0)Marshal.ThrowExceptionForHR(code);
            SecurityIdentifier identity=new SecurityIdentifier(derived);
            // Remove only the ACE for this unique ClassTime AppContainer SID, never reset a DACL.
            foreach(var item in entries)if(Text(item,"kind",null)=="grant"){
                string folder=Text(item,"path",null);
                if(ExistingOrdinaryDirectory(folder))Grant(folder,identity,Text(item,"rights",null)=="write"?FileSystemRights.FullControl:FileSystemRights.ReadAndExecute,true);
            }
            foreach(var item in entries)if(Text(item,"kind",null)=="drive")RemoveDrive(Text(item,"drive",null),Text(item,"path",null));
            code=DeleteAppContainerProfile(profile);if(code<0)Marshal.ThrowExceptionForHR(code);
            return true;
        }finally{if(derived!=IntPtr.Zero)FreeSid(derived);}
    }
    // The caller holds the same mutex as drive allocation and normal journal deletion.
    static int RecoverAbandonedLocked() {
        int failed=0;
        foreach(string directory in Directory.GetDirectories(Path.GetTempPath(),"ct-host-*",SearchOption.TopDirectoryOnly)){
            try{
                if(!IsJournalDirectory(directory))continue;
                string filename=Path.Combine(directory,RecoveryFile);
                if(!File.Exists(filename))continue;
                if(IsReparse(filename))throw new Exception("Unsafe sandbox recovery record");
                bool recovered=false;
                try{
                    using(FileStream stream=new FileStream(filename,FileMode.Open,FileAccess.ReadWrite,FileShare.None))
                        recovered=ReplayJournal(stream);
                }catch(IOException error){
                    int win32=Marshal.GetHRForException(error)&0xffff;
                    if(win32==32||win32==33)continue; // active helper owns its log
                    if(win32==2||win32==3)continue;
                    throw;
                }
                if(recovered)File.Delete(filename);
            }catch(Exception){failed++;}
        }
        return failed;
    }
    static void LockDrive(Mutex mutex){try{mutex.WaitOne();}catch(AbandonedMutexException){}}
    static int RecoverAbandoned(){
        using(Mutex mutex=new Mutex(false,@"Local\ClassTimeDriveMapping")){
            LockDrive(mutex);
            try{return RecoverAbandonedLocked();}finally{mutex.ReleaseMutex();}
        }
    }

    static string MapDrive(string target,FileStream journal) {
        using(Mutex mutex=new Mutex(false,@"Local\ClassTimeDriveMapping")) {
            try{mutex.WaitOne();}catch(AbandonedMutexException){}
            try {
                if(RecoverAbandonedLocked()!=0)throw new Exception("Previous sandbox recovery is incomplete");
                foreach(char letter in "ZYXWVUTSRQPONMLKJIHGFED") {
                    string drive=letter+":";
                    if(DeviceTarget(drive)==null){
                        Record(journal,new {kind="drive",drive=drive,path=target});
                        Check(DefineDosDevice(9,drive,@"\??\"+target));return drive;
                    }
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
    static string EnvironmentBlock(string language,string work,string root,Dictionary<string,object> db=null,string binary=null) {
        SortedDictionary<string,string> env=new SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        string system=Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        env["SystemRoot"]=system; env["WINDIR"]=system;
        // Native Windows clients (including the .NET Framework SQL network
        // provider) need standard OS identity/path values. Derive them from
        // Windows, not the caller's environment; profiles and secrets remain
        // redirected or excluded.
        env["SystemDrive"]=Path.GetPathRoot(system).TrimEnd('\\');
        env["ComSpec"]=Path.Combine(system,"System32","cmd.exe");
        env["OS"]="Windows_NT";
        env["COMPUTERNAME"]=Environment.MachineName;
        env["PATHEXT"]=".COM;.EXE;.BAT;.CMD";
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
        // MSBuild 18.9+ rejects any typed <data> in a .resx when the zone check fails (MSB3821), which
        // breaks ordinary WinForms designer resources. Every .resx is validated against a stricter
        // allowlist before the build (core/external-ide/build-security.cjs), so keep the pre-18.9 rule.
        if(language=="native"&&binary!=null&&string.Equals(Path.GetFileName(binary),"MSBuild.exe",StringComparison.OrdinalIgnoreCase))
            env["MSBUILDDISABLEFEATURESFROMVERSION"]="18.9";
        if(db!=null){
            string database=Text(db,"database",""),user=Text(db,"user",""),password=Text(db,"password","");
            if(!System.Text.RegularExpressions.Regex.IsMatch(database,@"^ct_grade_[0-9a-f]{32}$")||!System.Text.RegularExpressions.Regex.IsMatch(user,@"^ctdb_[0-9a-f]{24}$")||!System.Text.RegularExpressions.Regex.IsMatch(password,@"^Ct!9[0-9a-f]{48}$"))throw new Exception("Invalid temporary DB connection");
            env["CLASSTIME_DB_NAME"]=database;env["CLASSTIME_DB_USER"]=user;env["CLASSTIME_DB_PASSWORD"]=password;
        }
        StringBuilder block=new StringBuilder();foreach(KeyValuePair<string,string> item in env)block.Append(item.Key).Append('=').Append(item.Value).Append('\0');block.Append('\0');return block.ToString();
    }

    static long Number(Dictionary<string,object> request,string key,long fallback) {
        object value; return request.TryGetValue(key,out value)&&value!=null?Convert.ToInt64(value):fallback;
    }
    static string Text(Dictionary<string,object> request,string key,string fallback) {
        object value; return request.TryGetValue(key,out value)&&value is string?(string)value:fallback;
    }

    // AI CLI is a separate entry point, not a student sandbox mode. It needs the
    // signed-in profile/network, but it must never escape the lifetime of its job.
    static string CliEnvironmentBlock(string work) {
        SortedDictionary<string,string> env=new SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        foreach(string key in new string[]{"PATH","PATHEXT","SystemRoot","WINDIR","SystemDrive","ComSpec","ProgramFiles","ProgramFiles(x86)","ProgramW6432","ProgramData","NUMBER_OF_PROCESSORS","PROCESSOR_ARCHITECTURE","OS","HOME","USERPROFILE","HOMEDRIVE","HOMEPATH","APPDATA","LOCALAPPDATA","USERNAME","USER","LANG","LC_ALL","LC_CTYPE"}) {
            string value=Environment.GetEnvironmentVariable(key);if(!string.IsNullOrEmpty(value))env[key]=value;
        }
        env["TEMP"]=work;env["TMP"]=work;
        StringBuilder block=new StringBuilder();
        foreach(var item in env)block.Append(item.Key).Append('=').Append(item.Value).Append('\0');
        block.Append('\0');return block.ToString();
    }
    static bool SafeCliPath(string value) {
        return !string.IsNullOrEmpty(value)&&System.Text.RegularExpressions.Regex.IsMatch(value,@"^[A-Za-z]:\\")&&
            value.Substring(2).IndexOf(':')<0&&value.IndexOfAny(new char[]{'%','!','&','|','<','>','^','"','\r','\n','\0'})<0;
    }
    static int Execute(Dictionary<string,object> request,string statusFile,bool aiCli=false) {
        string cwd=Path.GetFullPath((string)request["cwd"]), binary=Path.GetFullPath((string)request["binary"]);
        string language=Text(request,"language","java"), mode=Text(request,"mode","batch"), isolation=Text(request,"isolation","appcontainer");
        if(Array.IndexOf(new string[]{"java","python","csharp","c","native"},language)<0)throw new Exception("Invalid sandbox language");
        if(Array.IndexOf(new string[]{"appcontainer","lowintegrity","job"},isolation)<0)throw new Exception("Invalid sandbox isolation");
        if(aiCli&&(isolation!="job"||language!="native"))throw new Exception("Invalid AI CLI execution policy");
        if(aiCli)mode="ai-cli";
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
        IntPtr ownerHandle=IntPtr.Zero,jobAttributeMemory=IntPtr.Zero;
        ProcessInfo process=new ProcessInfo(); SecurityIdentifier identity=null; bool assigned=false;
        FileStream journal=null;string journalPath=null;
        try {
            long ownerPid=Number(request,"ownerPid",0);
            if(ownerPid<=0||ownerPid>uint.MaxValue)throw new Exception("Missing sandbox owner process");
            ownerHandle=OpenProcess(0x00100000,false,(uint)ownerPid);Check(ownerHandle!=IntPtr.Zero);
            if(WaitForSingleObject(ownerHandle,0)!=258)throw new Exception("Sandbox owner has exited");
            Aliases aliases=new Aliases();
            string workDrive=cwd.TrimEnd('\\'), primaryRoot=roots.Count>0?roots[0]+"\\":null;
            if(container) {
                // The metadata directory must be a freshly created host-only ct-host folder.
                string metadata=Path.GetDirectoryName(Path.GetFullPath(statusFile));
                if(!IsJournalDirectory(metadata))throw new Exception("Invalid sandbox metadata directory");
                journalPath=Path.Combine(metadata,RecoveryFile);
                journal=new FileStream(journalPath,FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None);
                RecoveryPath(cwd);foreach(string root in roots)RecoveryPath(root);
                if(!ExistingOrdinaryDirectory(cwd))throw new Exception("Invalid sandbox work directory");
                foreach(string root in roots)if(!ExistingOrdinaryDirectory(root))throw new Exception("Invalid sandbox root");
                Record(journal,new {kind="header",version=1,profile=profileName,user=CurrentUser(),session=CurrentSession(),work=cwd,roots=roots});
                int code=CreateAppContainerProfile(profileName,profileName,"ClassTime isolated execution",IntPtr.Zero,0,out sid);
                if(code<0)Marshal.ThrowExceptionForHR(code);
                identity=new SecurityIdentifier(sid);
                workDrive=MapDrive(cwd,journal);aliases.Add(cwd,workDrive);
                primaryRoot=null;
                foreach(string root in roots) {
                    string drive=MapDrive(root,journal);aliases.Add(root,drive);
                    if(primaryRoot==null)primaryRoot=drive+"\\";
                    if(!AppContainersCanRead(root)){Record(journal,new {kind="grant",path=root,rights="read"});Grant(root,identity,FileSystemRights.ReadAndExecute,false);}
                }
                Record(journal,new {kind="grant",path=cwd,rights="write"});Grant(cwd,identity,FileSystemRights.FullControl,false);LowIntegrity(cwd);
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
            IntPtr size=IntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,container?3:2,0,ref size);
            attrs=Marshal.AllocHGlobal(size);Check(InitializeProcThreadAttributeList(attrs,container?3:2,0,ref size));
            // All processes are assigned to the kill-on-close job at creation. There is no
            // suspended-but-unowned child if the native helper dies before ResumeThread.
            jobAttributeMemory=Marshal.AllocHGlobal(IntPtr.Size);Marshal.WriteIntPtr(jobAttributeMemory,job);
            Check(UpdateProcThreadAttribute(attrs,0,new IntPtr(0x2000D),jobAttributeMemory,new IntPtr(IntPtr.Size),IntPtr.Zero,IntPtr.Zero));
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
            string shim=aiCli?Text(request,"shim",null):null;
            if(aiCli){
                if(!SafeCliPath(binary))throw new Exception("Invalid AI CLI binary path");
                foreach(object argument in (ArrayList)request["args"])
                    if(!System.Text.RegularExpressions.Regex.IsMatch((string)argument,@"^[\w.:/=-]*$"))throw new Exception("Invalid AI CLI argument");
                if(shim!=null){
                    string cmd=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),"cmd.exe");
                    if(!string.Equals(binary,cmd,StringComparison.OrdinalIgnoreCase)||!SafeCliPath(shim)||!shim.EndsWith(".cmd",StringComparison.OrdinalIgnoreCase)||!File.Exists(shim))
                        throw new Exception("Invalid AI CLI shim");
                    command.Append(" /d /v:off /s /c \"").Append(Quote(shim));
                    foreach(object argument in (ArrayList)request["args"])command.Append(' ').Append(Quote((string)argument));
                    command.Append('"');
                }else foreach(object argument in (ArrayList)request["args"])command.Append(' ').Append(Quote((string)argument));
            }else foreach(object argument in (ArrayList)request["args"])command.Append(' ').Append(Quote(aliases.Apply((string)argument)));
            // Without a console code page request the child gets its own windowless console (CREATE_NO_WINDOW).
            uint creation=0x80000|0x400|0x4|0x08000000; long codePage=Number(request,"consoleCodePage",0);
            if(codePage>0) {
                Check(SetConsoleCP((uint)codePage));
                Check(SetConsoleOutputCP((uint)codePage));
                creation&=~0x08000000u;
            }
            object dbValue;Dictionary<string,object> db=null;
            if(request.TryGetValue("dbConnection",out dbValue)){
                db=dbValue as Dictionary<string,object>;
                if(db==null||aiCli||isolation!="lowintegrity")throw new Exception("Invalid temporary DB execution policy");
            }
            envMemory=Marshal.StringToHGlobalUni(aiCli?CliEnvironmentBlock(cwd):EnvironmentBlock(language,workDrive+"\\",primaryRoot==null?null:primaryRoot.TrimEnd('\\'),db,binary));
            if(WaitForSingleObject(ownerHandle,0)!=258)throw new Exception("Sandbox owner has exited");
            if(lowToken!=IntPtr.Zero)Check(CreateProcessAsUser(lowToken,aliases.Apply(binary),command,IntPtr.Zero,IntPtr.Zero,true,creation,envMemory,workDrive+"\\",ref startup,out process));
            else Check(CreateProcess(aliases.Apply(binary),command,IntPtr.Zero,IntPtr.Zero,true,creation,envMemory,workDrive+"\\",ref startup,out process));
            assigned=true;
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
                cpuLimited=cpuLimited, memoryLimited=memoryLimited, ownerExited=ownerExited, cpuMs=cpuMs, peakMemoryMb=peakMb, mode=mode, isolation=isolation, jobDrained=true }),Encoding.UTF8);
            return unchecked((int)exit);
        } finally {
            if(process.process!=IntPtr.Zero&&!assigned)TerminateProcess(process.process,125);
            if(job!=IntPtr.Zero){TerminateJobObject(job,125);CloseHandle(job);}
            if(ownerHandle!=IntPtr.Zero)CloseHandle(ownerHandle);
            if(desktop!=IntPtr.Zero)CloseDesktop(desktop);
            if(lowToken!=IntPtr.Zero)CloseHandle(lowToken);if(lowSid!=IntPtr.Zero)LocalFree(lowSid);
            if(process.thread!=IntPtr.Zero)CloseHandle(process.thread);if(process.process!=IntPtr.Zero)CloseHandle(process.process);
            if(attrs!=IntPtr.Zero){DeleteProcThreadAttributeList(attrs);Marshal.FreeHGlobal(attrs);}
            if(jobAttributeMemory!=IntPtr.Zero)Marshal.FreeHGlobal(jobAttributeMemory);
            if(capsMemory!=IntPtr.Zero)Marshal.FreeHGlobal(capsMemory);if(handlesMemory!=IntPtr.Zero)Marshal.FreeHGlobal(handlesMemory);if(envMemory!=IntPtr.Zero)Marshal.FreeHGlobal(envMemory);
            if(containerTemp!=null){ // before the drive letter goes away
                try{Directory.Delete(containerTemp,true);}catch{}
                try{string packages=Path.GetDirectoryName(containerTemp);if(Directory.GetFileSystemEntries(packages).Length==0)Directory.Delete(packages);}catch{}
            }
            if(sid!=IntPtr.Zero)FreeSid(sid);
            if(journal!=null){
                using(Mutex mutex=new Mutex(false,@"Local\ClassTimeDriveMapping")){
                    LockDrive(mutex);
                    try{
                        bool recovered;
                        try{recovered=ReplayJournal(journal);}finally{journal.Dispose();}
                        if(!recovered)throw new Exception("Sandbox recovery requires its original user/session");
                        File.Delete(journalPath);
                    }finally{mutex.ReleaseMutex();}
                }
            }
        }
    }
    // A machine-wide, per-engine lock intentionally serializes all ClassTime
    // operations even when server aliases/collations differ. Other OS users may
    // lack access to this mutex; that is an error, never a reason to run unlocked.
    static int HoldDatabaseLock(string engine,string owner) {
        uint pid;
        if((engine!="mysql"&&engine!="mssql")||!uint.TryParse(owner,out pid)||pid==0)return 125;
        IntPtr handle=OpenProcess(0x00100000,false,pid);
        if(handle==IntPtr.Zero)return 125;
        try{
            using(Mutex mutex=new Mutex(false,@"Global\ClassTime.DatabaseSecurity.v1."+engine)){
                bool held;
                try{held=mutex.WaitOne(0);}catch(AbandonedMutexException){held=true;}
                if(!held){Console.WriteLine("BUSY");Console.Out.Flush();return 3;}
                try{
                    if(WaitForSingleObject(handle,0)!=258)return 125;
                    using(ManualResetEvent done=new ManualResetEvent(false)){
                        Thread reader=new Thread(()=>{try{Console.ReadLine();}catch{}finally{try{done.Set();}catch(ObjectDisposedException){}}});
                        reader.IsBackground=true;reader.Start();
                        Console.WriteLine("LOCKED");Console.Out.Flush();
                        while(!done.WaitOne(100)&&WaitForSingleObject(handle,0)==258){}
                    }
                    return 0;
                }finally{mutex.ReleaseMutex();}
            }
        }finally{CloseHandle(handle);}
    }
    public static int Main(string[] args) {
        if(args.Length==3&&args[0]=="--db-lock"){
            try{return HoldDatabaseLock(args[1],args[2]);}catch(Exception){return 125;}
        }
        if(args.Length==1&&args[0]=="--recover"){
            try{return RecoverAbandoned()==0?0:125;}catch(Exception){return 125;}
        }
        bool aiCli=args.Length==3&&args[0]=="--ai-cli";
        if(!aiCli&&args.Length!=2)return 125;
        int offset=aiCli?1:0;
        try { var request=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(args[offset]));return Execute(request,args[offset+1],aiCli); }
        catch(Exception error){File.WriteAllText(args[offset+1],new JavaScriptSerializer().Serialize(new { created=false, error=error.Message }),Encoding.UTF8);return 125;}
    }
}
