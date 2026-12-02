'use strict';
// docs/RUNTIME_DESIGN.md §3.4: with stdout on a pipe, Java keeps `System.out.print("이름: ")` in a
// buffer, so an interactive program would wait for input with its prompt still invisible. The
// launcher flushes System.out/err before every read of System.in, flushes every 30 ms from a
// daemon thread and on exit, then calls the student's main(String[]). Run sessions only; grading
// runs the student's class directly so results never depend on it. Students cannot declare
// classes in classtime.internal (java-engine.cjs), so this name cannot collide.
const JAVA_LAUNCHER = String.raw`package classtime.internal;

import java.io.*;
import java.lang.reflect.*;

public final class Launcher {
  static void flush() { System.out.flush(); System.err.flush(); }

  public static void main(String[] args) throws Throwable {
    final InputStream original = System.in;
    System.setIn(new FilterInputStream(original) {
      @Override public int read() throws IOException { flush(); return super.read(); }
      @Override public int read(byte[] b, int off, int len) throws IOException { flush(); return super.read(b, off, len); }
      @Override public int available() throws IOException { flush(); return super.available(); }
    });
    Thread flusher = new Thread(() -> {
      while (true) { try { Thread.sleep(30); } catch (InterruptedException e) { return; } flush(); }
    }, "classtime-flush");
    flusher.setDaemon(true);
    flusher.start();
    Runtime.getRuntime().addShutdownHook(new Thread(Launcher::flush));
    String[] rest = new String[args.length - 1];
    System.arraycopy(args, 1, rest, 0, rest.length);
    Method main;
    try {
      main = Class.forName(args[0], false, Launcher.class.getClassLoader()).getMethod("main", String[].class);
    } catch (ClassNotFoundException | NoSuchMethodException e) {
      System.err.println("오류: " + args[0] + " 클래스에서 public static void main(String[] args)를 찾지 못했습니다.");
      flush(); System.exit(1); return;
    }
    if (!Modifier.isStatic(main.getModifiers())) { System.err.println("오류: main 메서드가 static이 아닙니다."); flush(); System.exit(1); return; }
    main.setAccessible(true);
    try {
      main.invoke(null, (Object) rest);
    } catch (InvocationTargetException e) {
      // Report like the JVM does for an uncaught exception, without the launcher's frames.
      Throwable cause = e.getCause();
      StackTraceElement[] trace = cause.getStackTrace();
      int keep = trace.length;
      for (int i = 0; i < trace.length; i++) if (trace[i].getClassName().startsWith("jdk.internal.reflect.") || trace[i].getClassName().startsWith("sun.reflect.") || trace[i].getClassName().equals("java.lang.reflect.Method")) { keep = i; break; }
      StackTraceElement[] shown = new StackTraceElement[keep];
      System.arraycopy(trace, 0, shown, 0, keep);
      cause.setStackTrace(shown);
      flush();
      System.err.print("Exception in thread \"main\" ");
      cause.printStackTrace();
      flush();
      System.exit(1);
    }
    flush();
  }
}
`;
module.exports = { JAVA_LAUNCHER, LAUNCHER_VERSION: 1 };
