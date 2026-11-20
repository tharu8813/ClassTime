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

// The host grants this unique AppContainer only the temporary work directory and
// read/execute access to a dedicated JDK copy. No network capabilities are granted.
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
    [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int CreateAppContainerProfile(string name,string display,string description,IntPtr capabilities,uint count,out IntPtr sid);
    [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int DeleteAppContainerProfile(string name);
    [DllImport("advapi32.dll")] static extern IntPtr FreeSid(IntPtr sid);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string application,StringBuilder command,IntPtr processSecurity,IntPtr threadSecurity,bool inherit,uint flags,IntPtr environment,string cwd,ref StartupEx startup,out ProcessInfo process);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security,string name);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,ref Limits limits,uint size);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle,uint timeout);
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
    static string MapDrive(string target) {
        using(Mutex mutex=new Mutex(false,@"Local\ClassTimeDriveMapping")) {
            try{mutex.WaitOne();}catch(AbandonedMutexException){}
            try {
                foreach(char letter in "ZYXWVUTSRQPONMLKJIHGFED") {
                    string drive=letter+":";bool used=false;
                    foreach(DriveInfo existing in DriveInfo.GetDrives())if(existing.Name.StartsWith(drive,StringComparison.OrdinalIgnoreCase))used=true;
                    if(!used){Check(DefineDosDevice(9,drive,@"\??\"+target));return drive;}
                }
                throw new Exception("No temporary drive available for protected Java execution");
            } finally {mutex.ReleaseMutex();}
        }
    }
    static string Alias(string value,string cwd,string jdk,string workDrive,string jdkDrive) {
        return value.Replace(cwd,workDrive).Replace(jdk,jdkDrive);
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
    static string EnvironmentBlock(string cwd,string jdk) {
        SortedDictionary<string,string> env=new SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        env["SystemRoot"]=Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        env["WINDIR"]=env["SystemRoot"]; env["PATH"]=Path.Combine(jdk,"bin")+";"+Path.Combine(env["SystemRoot"],"System32");
        foreach(string key in new string[]{"TEMP","TMP","USERPROFILE","LOCALAPPDATA","APPDATA","HOME"})env[key]=cwd;
        StringBuilder block=new StringBuilder();foreach(KeyValuePair<string,string> item in env)block.Append(item.Key).Append('=').Append(item.Value).Append('\0');block.Append('\0');return block.ToString();
    }
    static int Execute(Dictionary<string,object> request,string statusFile) {
        string cwd=Path.GetFullPath((string)request["cwd"]), jdk=Path.GetFullPath((string)request["jdk"]), binary=Path.GetFullPath((string)request["binary"]);
        if(!binary.StartsWith(jdk+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)||!Directory.Exists(cwd))throw new Exception("Invalid sandbox paths");
        string profileName="ClassTime.Run."+Guid.NewGuid().ToString("N");
        IntPtr sid=IntPtr.Zero,attrs=IntPtr.Zero,capsMemory=IntPtr.Zero,handlesMemory=IntPtr.Zero,envMemory=IntPtr.Zero,job=IntPtr.Zero;
        ProcessInfo process=new ProcessInfo(); SecurityIdentifier identity=null; bool jdkGranted=false,workGranted=false,assigned=false;
        string workDrive=null,jdkDrive=null;
        try {
            int code=CreateAppContainerProfile(profileName,profileName,"ClassTime isolated Java execution",IntPtr.Zero,0,out sid);
            if(code<0)Marshal.ThrowExceptionForHR(code);
            identity=new SecurityIdentifier(sid);
            jdkDrive=MapDrive(jdk);workDrive=MapDrive(cwd);
            Grant(jdk,identity,FileSystemRights.ReadAndExecute,false);jdkGranted=true;
            Grant(cwd,identity,FileSystemRights.FullControl,false);workGranted=true;LowIntegrity(cwd);
            job=CreateJobObject(IntPtr.Zero,null);Check(job!=IntPtr.Zero);
            Limits limits=new Limits();limits.basic.flags=0x2000|0x8|0x200;limits.basic.activeProcesses=16;
            limits.jobMemory=new UIntPtr(Convert.ToUInt64(request["memoryMb"])*1024UL*1024UL);
            Check(SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(Limits))));
            IntPtr size=IntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref size);
            attrs=Marshal.AllocHGlobal(size);Check(InitializeProcThreadAttributeList(attrs,2,0,ref size));
            Caps caps=new Caps();caps.Sid=sid;capsMemory=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Caps)));Marshal.StructureToPtr(caps,capsMemory,false);
            Check(UpdateProcThreadAttribute(attrs,0,new IntPtr(0x20009),capsMemory,new IntPtr(Marshal.SizeOf(typeof(Caps))),IntPtr.Zero,IntPtr.Zero));
            StartupEx startup=new StartupEx();startup.attributes=attrs;startup.info.cb=Marshal.SizeOf(typeof(StartupEx));startup.info.flags=0x100;
            startup.info.input=GetStdHandle(-10);startup.info.output=GetStdHandle(-11);startup.info.error=GetStdHandle(-12);
            IntPtr[] handles=new IntPtr[]{startup.info.input,startup.info.output,startup.info.error};
            handlesMemory=Marshal.AllocHGlobal(IntPtr.Size*handles.Length);
            for(int i=0;i<handles.Length;i++){Check(SetHandleInformation(handles[i],1,1));Marshal.WriteIntPtr(handlesMemory,i*IntPtr.Size,handles[i]);}
            Check(UpdateProcThreadAttribute(attrs,0,new IntPtr(0x20002),handlesMemory,new IntPtr(IntPtr.Size*handles.Length),IntPtr.Zero,IntPtr.Zero));
            StringBuilder command=new StringBuilder(Quote(Alias(binary,cwd,jdk,workDrive,jdkDrive)));foreach(object argument in (ArrayList)request["args"])command.Append(' ').Append(Quote(Alias((string)argument,cwd,jdk,workDrive,jdkDrive)));
            envMemory=Marshal.StringToHGlobalUni(EnvironmentBlock(workDrive+"\\",jdkDrive+"\\"));
            Check(CreateProcess(Alias(binary,cwd,jdk,workDrive,jdkDrive),command,IntPtr.Zero,IntPtr.Zero,true,0x80000|0x400|0x4|0x08000000,envMemory,workDrive+"\\",ref startup,out process));
            Check(AssignProcessToJobObject(job,process.process));assigned=true;Check(ResumeThread(process.thread)!=0xffffffff);
            bool timedOut=false,canceled=false;DateTime deadline=DateTime.UtcNow.AddMilliseconds(Convert.ToInt32(request["timeLimitMs"]));
            while(WaitForSingleObject(process.process,50)==258) {
                canceled=File.Exists((string)request["cancelFile"]);timedOut=DateTime.UtcNow>=deadline;
                if(canceled||timedOut){TerminateJobObject(job,124);WaitForSingleObject(process.process,5000);break;}
            }
            uint exit;Check(GetExitCodeProcess(process.process,out exit));
            File.WriteAllText(statusFile,new JavaScriptSerializer().Serialize(new { created=true, exitCode=exit, timedOut=timedOut, canceled=canceled }),Encoding.UTF8);
            return unchecked((int)exit);
        } finally {
            if(process.process!=IntPtr.Zero&&!assigned)TerminateProcess(process.process,125);
            if(job!=IntPtr.Zero)CloseHandle(job);
            if(process.thread!=IntPtr.Zero)CloseHandle(process.thread);if(process.process!=IntPtr.Zero)CloseHandle(process.process);
            if(attrs!=IntPtr.Zero){DeleteProcThreadAttributeList(attrs);Marshal.FreeHGlobal(attrs);}
            if(capsMemory!=IntPtr.Zero)Marshal.FreeHGlobal(capsMemory);if(handlesMemory!=IntPtr.Zero)Marshal.FreeHGlobal(handlesMemory);if(envMemory!=IntPtr.Zero)Marshal.FreeHGlobal(envMemory);
            if(identity!=null){try{if(workGranted)Grant(cwd,identity,FileSystemRights.FullControl,true);}catch{}try{if(jdkGranted)Grant(jdk,identity,FileSystemRights.ReadAndExecute,true);}catch{}}
            if(workDrive!=null)DefineDosDevice(15,workDrive,@"\??\"+cwd);if(jdkDrive!=null)DefineDosDevice(15,jdkDrive,@"\??\"+jdk);
            if(sid!=IntPtr.Zero)FreeSid(sid);DeleteAppContainerProfile(profileName);
        }
    }
    public static int Main(string[] args) {
        if(args.Length!=2)return 125;
        try { var request=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(args[0]));return Execute(request,args[1]); }
        catch(Exception error){File.WriteAllText(args[1],new JavaScriptSerializer().Serialize(new { created=false, error=error.Message }),Encoding.UTF8);return 125;}
    }
}
