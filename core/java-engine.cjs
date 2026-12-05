'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { runBinary, toolFor } = require('./multi-runner.cjs');
const { validSourcePath, DEFAULT_SETTINGS } = require('./workspace.cjs');
const assert = (value, message) => { if (!value) throw new Error(message); };

function sourceHash(files) {
  return createHash('sha256').update(JSON.stringify(files.map(f => [f.id, f.path, f.content]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))).digest('hex');
}
function compare(actual, expected, mode) {
  const normalize = x => String(x).replace(/\r\n?/g, '\n');
  if (mode === 'whitespace') return normalize(actual).trim().split(/\s+/).join(' ') === normalize(expected).trim().split(/\s+/).join(' ');
  if (mode === 'trim-lines') return normalize(actual).replace(/[\t ]+$/gm, '').trimEnd() === normalize(expected).replace(/[\t ]+$/gm, '').trimEnd();
  return normalize(actual) === normalize(expected);
}
function javaValue(value) {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number' && Number.isFinite(value)) return Number.isInteger(value) && value >= -2147483648 && value <= 2147483647 ? `Integer.valueOf(${value})` : `Double.valueOf(${value})`;
  if (Array.isArray(value)) return `new Object[]{${value.map(javaValue).join(',')}}`;
  throw new Error('메서드 인수는 문자열·숫자·불리언·null·배열을 지원합니다.');
}
function methodHarness(test) {
  return `package classtime.internal;
import java.lang.reflect.*;
import java.util.*;
public class MethodCheck {
  static Object adapt(Object x, Class<?> t) {
    if (x == null) { if(t.isPrimitive()) throw new IllegalArgumentException(); return null; }
    if (t.isArray() && x instanceof Object[]) { Object[] a=(Object[])x; Object r=Array.newInstance(t.getComponentType(),a.length); for(int i=0;i<a.length;i++)Array.set(r,i,adapt(a[i],t.getComponentType())); return r; }
    if (x instanceof Number) { Number n=(Number)x; if(t==int.class||t==Integer.class)return n.intValue(); if(t==long.class||t==Long.class)return n.longValue(); if(t==double.class||t==Double.class)return n.doubleValue(); if(t==float.class||t==Float.class)return n.floatValue(); if(t==short.class||t==Short.class)return n.shortValue(); if(t==byte.class||t==Byte.class)return n.byteValue(); }
    if ((t==char.class||t==Character.class) && x instanceof String && ((String)x).length()==1)return ((String)x).charAt(0);
    if ((t==boolean.class && x instanceof Boolean)||t.isInstance(x)) return x;
    throw new IllegalArgumentException("Argument type mismatch");
  }
  static boolean equal(Object a, Object b) {
    if(a==null||b==null)return a==b;
    if(a.getClass().isArray() && b.getClass().isArray()){if(Array.getLength(a)!=Array.getLength(b))return false;for(int i=0;i<Array.getLength(a);i++)if(!equal(Array.get(a,i),Array.get(b,i)))return false;return true;}
    if(a instanceof Number && b instanceof Number)return new java.math.BigDecimal(a.toString()).compareTo(new java.math.BigDecimal(b.toString()))==0;
    if(a instanceof Character && b instanceof String)return a.toString().equals(b);
    return a.equals(b);
  }
  public static void main(String[] unused) throws Exception {
    Class<?> c=Class.forName(${JSON.stringify(test.className)}); Object[] args=new Object[]{${test.arguments.map(javaValue).join(',')}};
    Method chosen=null; Object[] adapted=null;
    for(Method m:c.getMethods()) if(m.getName().equals(${JSON.stringify(test.methodName)}) && m.getParameterCount()==args.length && Modifier.isStatic(m.getModifiers())==${test.isStatic}) {
      try{Object[] values=new Object[args.length];for(int i=0;i<args.length;i++)values[i]=adapt(args[i],m.getParameterTypes()[i]);if(chosen!=null)throw new IllegalStateException("Ambiguous overload");chosen=m;adapted=values;}catch(IllegalArgumentException ignored){}
    }
    if(chosen==null)throw new NoSuchMethodException();
    Object instance=${test.isStatic ? 'null' : 'c.getDeclaredConstructor().newInstance()'};
    try { Object actual=chosen.invoke(instance,adapted);
      if(!${JSON.stringify(test.expectedException || '')}.isEmpty())throw new AssertionError("Expected exception");
      if(!equal(actual,${javaValue(test.expected)}))throw new AssertionError("Unexpected return value: "+String.valueOf(actual));
    } catch(InvocationTargetException e) {
      if(${JSON.stringify(test.expectedException || '')}.isEmpty() || !Class.forName(${JSON.stringify(test.expectedException || 'java.lang.Throwable')}).isInstance(e.getCause()))throw e;
    }
  }
}`;
}
async function prepared({ files, libraries = [], settings, toolchains = {}, signal, useJUnit = false }, callback) {
  if (toolchains.requireIsolation && !toolchains.sandboxRoot) throw new Error('보호된 Java 실행은 Windows 10/11에서 지원합니다.');
  settings = { ...DEFAULT_SETTINGS, ...settings };
  assert(Array.isArray(files) && files.length > 0 && files.length <= 100, 'Java 소스 파일은 1~100개여야 합니다.');
  const names = new Set(); let size = 0;
  for (const file of files) {
    assert(validSourcePath(file.path) && file.path.endsWith('.java') && !file.path.startsWith('classtime/internal/'), 'Java 소스 경로 오류');
    assert(typeof file.content === 'string' && file.content.length <= 150000 && !names.has(file.path.toLowerCase()), 'Java 소스 크기/중복 오류');
    assert(!/^\s*package\s+classtime\.internal\b/m.test(file.content), 'ClassTime 내부 패키지는 사용할 수 없습니다.');
    names.add(file.path.toLowerCase()); size += file.content.length;
  }
  assert(size <= 10_000_000, '전체 소스 크기 초과');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-java-'));
  try {
    const sources = [];
    for (const file of files) {
      const target = path.join(dir, 'source', ...file.path.split('/'));
      await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, file.content, 'utf8'); sources.push(target);
    }
    const classpath = [], junit = [];
    for (const lib of libraries) {
      const bytes = Buffer.from(lib.data, 'base64');
      assert(createHash('sha256').update(bytes).digest('hex') === lib.sha256 && /^[\w-]+$/.test(lib.id), 'JAR 무결성 오류');
      const target = path.join(dir, `${lib.id}.jar`); await fs.writeFile(target, bytes);
      classpath.push(target); if (lib.purpose === 'junit') junit.push(target);
    }
    if (useJUnit && junit.length === 0 && toolchains.junitJar) {
      const bytes = await fs.readFile(toolchains.junitJar);
      if (createHash('sha256').update(bytes).digest('hex') !== '7c6968cbcaf4301c729f202b23b7d736c5d88be625fc7d27ad5d746146a8bc28') throw new Error('내장 JUnit 라이브러리 해시 오류');
      const target = path.join(dir, 'junit.jar'); await fs.writeFile(target, bytes); classpath.push(target); junit.push(target);
    }
    const out = path.join(dir, 'out'); await fs.mkdir(out);
    let javac = toolFor('java', 'javac', toolchains), java = toolFor('java', 'java', toolchains), sandbox = null;
    if (toolchains.sandboxRoot) {
      const { sandboxJdk, runInSandbox, inStore } = require('./windows-sandbox.cjs');
      const original = toolchains.jdk || path.dirname(path.dirname(await fs.realpath(javac)));
      // A JDK from ClassTime's store is protected and AppContainer-readable: use it in place.
      const cached = inStore(original, toolchains.storeRoot) ? path.resolve(original) : await sandboxJdk(original, toolchains.sandboxRoot);
      javac = path.join(cached, 'bin', 'javac.exe'); java = path.join(cached, 'bin', 'java.exe');
      sandbox = (binary, args, input, limit) => runInSandbox({ binary, args, cwd: dir, input, limit, signal, jdk: cached, helper: toolchains.sandboxHelper, memoryMb: Math.max(768, settings.memoryMb + 512) });
    }
    const execute = (binary, args, input, limit) => sandbox ? sandbox(binary, args, input, limit) : runBinary(binary, args, dir, input, limit, signal);
    const compile = async extra => execute(javac, ['-J-Xmx256m', '-encoding', 'UTF-8', '-proc:none', ...(toolchains.diagnostics ? ['-XDdev'] : []),
      ...(settings.javaVersion ? ['--release', String(settings.javaVersion)] : []), '-cp', [out, ...classpath].join(path.delimiter), '-d', out, ...sources, ...extra], '', 30000);
    const result = await compile([]);
    let javaVersion = 'unknown';
    try {
      const home = path.dirname(path.dirname(await fs.realpath(java)));
      const release = await fs.readFile(path.join(home, 'release'), 'utf8'); javaVersion = /^JAVA_RUNTIME_VERSION="(.*)"/m.exec(release)?.[1] || /^JAVA_VERSION="(.*)"/m.exec(release)?.[1] || 'unknown';
    } catch {}
    const runtime = { java, javac, settings, dir, out, classpath, junit, compile, execute, signal, toolchains,
      environment: { javaVersion, version: toolchains.selected?.java?.version ?? javaVersion, language: 'java',
        toolchainId: toolchains.selected?.java?.id ?? null, sourceRelease: settings.javaVersion || null, isolated: !!sandbox,
        isolation: sandbox ? 'appcontainer' : 'none', compileIsolation: sandbox ? 'appcontainer' : 'none',
        platform: process.platform, heapMb: settings.memoryMb, processGroupMemoryMb: Math.max(768, settings.memoryMb + 512) } };
    if (/release version .*not supported|invalid target release/i.test(result.stderr || '')) result.error = '선택한 JDK가 문제의 Java 버전을 지원하지 않습니다.';
    if (result.exitCode !== 0 || result.error || result.timedOut || result.overflow || result.canceled) return await callback({ ...runtime, compilation: result });
    return await callback(runtime);
  } finally {
    assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep), '실행 폴더 경로 오류');
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}
function launch(prep, mainClass, input = '') {
  return prep.execute(prep.java, [`-Xmx${prep.settings.memoryMb}m`, '-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8',
    '-cp', [prep.out, ...prep.classpath].join(path.delimiter), mainClass], input, prep.settings.timeLimitMs);
}
async function runJava(options) {
  assert(typeof (options.input ?? '') === 'string' && (options.input || '').length <= 10000, '표준 입력 크기 오류');
  return prepared(options, async prep => prep.compilation ? { stage: 'compile', ...prep.compilation, runtime: prep.environment } : { stage: 'run', ...await launch(prep, prep.settings.mainClass, options.input || ''), runtime: prep.environment });
}
function scoreTests(problem, tests, details, settings) {
  if (!tests.length) return { passed: false, score: null, available: false, details: [], error: '해당 테스트 세트가 없습니다.' };
  const total = tests.reduce((sum, t) => sum + t.weight, 0), earned = tests.reduce((sum, t, i) => sum + (details[i].passed ? t.weight : 0), 0);
  const anyRequired = tests.some(t => t.required);
  const required = tests.every((t, i) => (anyRequired && !t.required) || details[i].passed);
  const percent = settings.partialCredit ? 100 * earned / total : required ? 100 : 0;
  const infrastructure = details.some(t => !!t.error && !t.canceled);
  return { passed: !infrastructure && required && percent >= settings.passPercent, score: Math.round(problem.points * percent) / 100,
    available: !infrastructure, infrastructure, details };
}
async function judgeJava({ problem, tests, ...options }) {
  return prepared({ ...options, useJUnit: tests.some(t => t.type === 'junit') }, async prep => {
    const details = [];
    for (const test of tests) {
      let result = prep.compilation, stage = 'compile';
      if (!result) {
        stage = 'run';
        if (test.type === 'console') result = await launch(prep, prep.settings.mainClass, test.input);
        else if (test.type === 'method') {
          const target = path.join(prep.dir, 'MethodCheck.java'); await fs.writeFile(target, methodHarness(test), 'utf8');
          const compiled = await prep.compile([target]);
          result = compiled.exitCode !== 0 || compiled.error ? { ...compiled, error: compiled.error || '메서드 테스트 구성을 확인하세요.' } : await launch(prep, 'classtime.internal.MethodCheck');
        } else if (test.type === 'junit') {
          if (prep.junit.length !== 1) result = { exitCode: -1, error: 'JUnit Console Standalone JAR을 하나 연결하세요.' };
          else {
            const target = path.join(prep.dir, `${test.className.split('.').pop()}.java`); await fs.writeFile(target, test.source, 'utf8');
            const compiled = await prep.compile([target]);
            result = compiled.exitCode !== 0 || compiled.error ? { ...compiled, error: compiled.error || '고급 테스트 코드 컴파일 오류' } :
              await prep.execute(prep.java, [`-Xmx${prep.settings.memoryMb}m`, '-jar', prep.junit[0], 'execute', '--class-path', [prep.out, ...prep.classpath].join(path.delimiter), '--select-class', test.className, '--disable-banner', '--details=none', '--fail-if-no-tests', '--disable-ansi-colors'], '', prep.settings.timeLimitMs);
          }
        }
      }
      const passed = result.exitCode === 0 && !result.error && !result.timedOut && !result.overflow && !result.canceled && (test.type !== 'console' || compare(result.stdout, test.expectedOutput, prep.settings.comparison));
      details.push({ id: test.id, stage, ...result, passed, expectedOutput: test.expectedOutput });
      if (prep.signal?.aborted) break;
    }
    // A canceled run is a valid failed attempt; keep one result per test for scoring.
    while (details.length < tests.length) details.push({ id: tests[details.length].id, stage: 'run', passed: false, canceled: true });
    return { ...scoreTests(problem, tests, details, prep.settings), runtime: prep.environment };
  });
}
module.exports = { sourceHash, compare, methodHarness, runJava, judgeJava, scoreTests };
