# ClassTime: Offline Java Language Server (JDT LS)

## What is implemented

The app uses Monaco's basic Java-completion engine by default. When a **complete**
Eclipse JDT Language Server distribution and a Java **25+ runtime** are available,
ClassTime starts JDT LS as a local child process and speaks LSP JSON-RPC over
**stdin/stdout**, bridged via Electron IPC. **No network service is required.**

- Completion items from real Java semantic analysis (fields, local variables,
  classes, methods, overloads, standard library), including LSP insertion ranges
  and snippets, and available additionalTextEdits (e.g. imports).
- Live errors and warnings from `publishDiagnostics` displayed by Monaco markers.
- A `Main.java` work file inside ClassTime's isolated user-data folder, not
  the student's original `.classtime` file.
- If the language server cannot launch, **basic completions and compile-on-run
  checking continue to work** with no blocking error dialog.

## Prepare the server (before offline deployment)

1. Obtain a **prebuilt Eclipse JDT LS distribution** from the official project:
   https://download.eclipse.org/jdtls/milestones/
2. Extract the **contents** to `vendor/jdtls` so these exist:

   ```
   ClassTime/vendor/jdtls/plugins/org.eclipse.equinox.launcher_*.jar
   ClassTime/vendor/jdtls/config_win/
   ```
3. Provide JDK 25 or newer, either installed on the build/test PC or inside
   `vendor/jdk` (the Windows offline installer requires its own bundled JDK for
   independent operation).
4. Run `npm.cmd test` and `npm.cmd start` on Windows, with Java 25+ available.
   The editor header should say `JDT LS 정밀 자동완성 활성화` after initialization.
5. Before distributing offline installers, run the app on a computer without
   internet, and validate completion, Korean stdout, diagnostics, and grading.

**Development environment overrides (PowerShell):**

```powershell
$env:CLASSTIME_JDTLS_HOME = 'C:\path\to\extracted\jdtls'
$env:CLASSTIME_JDTLS_JAVA = 'C:\path\to\jdk-25\bin\java.exe'
npm.cmd start
```

These variables are optional. ClassTime also detects `vendor/jdtls` and
`JAVA_HOME`/`java` in PATH. If either is missing it uses built-in completions.

## Scope and limitations

- This patch **does not include** the third-party JDT LS/JDK binaries. Neither
  binary is downloaded or installed by the application at runtime.
- This environment only had Java 21 and no prebuilt JDT LS package, so the
  production JDT LS process was **not tested end to end**. JSON-RPC framing,
  Monaco translation, fallback, and mocked document/completion flow were tested.
- Maven and Gradle auto-import are disabled so starting the language server does
  not depend on remote dependency downloads. JDT LS itself is third-party
  software; configure OS-level network isolation if a strict no-network
  guarantee is required against all child processes.
- The lesson Java code runner is not yet an OS-level security sandbox.
  Execute only trusted classroom code until isolation is added.
