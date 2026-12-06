'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { canceledProcess } = require('./process-outcome.cjs');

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
async function runJavaHarness(test, prep, launch) {
  if (prep.signal?.aborted) return canceledProcess();
  let result;
  if (test.type === 'method') {
    const target = path.join(prep.dir, 'MethodCheck.java'); await fs.writeFile(target, methodHarness(test), 'utf8');
    const compiled = await prep.compile([target]);
    if (compiled.canceled || prep.signal?.aborted) return { ...compiled, canceled: true };
    result = compiled.exitCode !== 0 || compiled.error ? { ...compiled, error: compiled.error || '메서드 테스트 구성을 확인하세요.' } : await launch(prep, 'classtime.internal.MethodCheck');
  } else if (test.type === 'junit') {
    if (prep.junit.length !== 1) result = { exitCode: -1, error: 'JUnit Console Standalone JAR을 하나 연결하세요.' };
    else {
      const target = path.join(prep.dir, `${test.className.split('.').pop()}.java`); await fs.writeFile(target, test.source, 'utf8');
      const compiled = await prep.compile([target]);
      if (compiled.canceled || prep.signal?.aborted) return { ...compiled, canceled: true };
      result = compiled.exitCode !== 0 || compiled.error ? { ...compiled, error: compiled.error || '고급 테스트 코드 컴파일 오류' } :
        await prep.execute(prep.java, [`-Xmx${prep.settings.memoryMb}m`, '-jar', prep.junit[0], 'execute', '--class-path', [prep.out, ...prep.classpath].join(path.delimiter), '--select-class', test.className, '--disable-banner', '--details=none', '--fail-if-no-tests', '--disable-ansi-colors'], '', prep.settings.timeLimitMs);
    }
  }
  return result;
}
module.exports = { methodHarness, runJavaHarness };
