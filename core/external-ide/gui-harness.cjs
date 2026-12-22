'use strict';
// C6 (docs/COMPETITION_DESIGN.md §7): GUI scenario tests for Swing and WinForms programs.
//
// The teacher writes a scenario as a table — no code:
//   set     <control> <value>   type into a text box, choose a combo/list item, tick a check box,
//                               select a table row (1-based)
//   click   <control>           press a button / menu item (doClick, PerformClick)
//   read    <control> <value>   the control's value must equal <value>; a JTable / DataGridView is
//                               compared like a DB check (tab-separated rows, optional header row)
//   message          <value>    a message box shown since the previous "message" step contains <value>
//   answer           <value>    how later message boxes are answered: 예 / 아니오 / 확인 / 취소, or
//                               the text typed into an input dialog
// <control> is the variable name from the competition spec (field name, Swing getName(), WinForms
// Name) or "텍스트:<caption>" to find a button / label by its text.
//
// A harness runs inside the student's program: Java → classtime.gui.GuiCheck compiled next to the
// student classes; C# → ClassTimeGui.exe (csc of .NET Framework 4) that loads the student's .exe.
// It opens the form, runs the steps on the UI thread, answers message boxes (JOptionPane / Win32
// #32770) from a watcher, and prints machine-readable lines:
//   @@CT <TAB> step   <TAB> <index> <TAB> ok|error <TAB> <message>      index 0 = opening the form
//   @@CT <TAB> value  <TAB> <index> <TAB> <text>                          read steps
//   @@CT <TAB> dialog <TAB> <index> <TAB> <text>                          a message box seen during step <index>
//   @@CT <TAB> done
// Fields are escaped (\\ \t \n \r) so student output cannot forge a line by accident; the judge
// only trusts lines that parse.
const { compareRows, canonicalCell } = require('./judge-compare.cjs');

const ACTIONS = Object.freeze(['set', 'click', 'read', 'message', 'answer', 'enabled', 'visible', 'count', 'doubleClick', 'wait', 'focus', 'close', 'key', 'formOpen', 'messageTitle']);
const ACTION_LABEL = Object.freeze({ set: '입력·선택', click: '클릭', read: '값 확인', message: '메시지 확인', answer: '대화 상자 응답', enabled: '활성화 확인', visible: '표시 확인', count: '항목 수 확인', doubleClick: '더블 클릭', wait: '대기', focus: '포커스 이동', close: '폼 닫기', key: '키 이벤트', formOpen: '폼 열림 확인', messageTitle: '대화 상자 제목 확인' });
const TABLE_MARK = '\u0001TABLE';

const escape = text => String(text ?? '').replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
const unescape = text => String(text).replace(/\\(.)/g, (_, c) => c === 't' ? '\t' : c === 'n' ? '\n' : c === 'r' ? '\r' : c);

/** The scenario file the harness reads: "form <TAB> name", then one "step <TAB> action <TAB> target <TAB> value" per line. */
function encodeScenario(test) {
  return [`form\t${escape(test.form)}`, ...test.steps.map(s => `step\t${s.action}\t${escape(s.target || '')}\t${escape(s.value || '')}`)].join('\n') + '\n';
}

function parseHarnessOutput(stdout) {
  const steps = new Map(), values = new Map(), dialogs = [], other = [];
  let done = false;
  for (const line of String(stdout || '').replace(/\r\n/g, '\n').split('\n')) {
    if (!line.startsWith('@@CT\t')) { if (line) other.push(line); continue; }
    const parts = line.split('\t');
    if (parts[1] === 'done') done = true;
    else if (parts[1] === 'step' && parts.length >= 5) { const index = Number(parts[2]); if (steps.get(index)?.ok !== false || parts[3] !== 'ok') steps.set(index, { ok: parts[3] === 'ok', message: unescape(parts.slice(4).join('\t')) }); }
    else if (parts[1] === 'value' && parts.length >= 4) values.set(Number(parts[2]), unescape(parts.slice(3).join('\t')));
    else if (parts[1] === 'dialog' && parts.length >= 4) dialogs.push({ step: Number(parts[2]), text: unescape(parts.slice(3).join('\t')) });
    else if (parts[1] === 'dialogTitle' && parts.length >= 4) { const latest = dialogs[dialogs.length - 1]; if (latest?.step === Number(parts[2])) latest.title = unescape(parts.slice(3).join('\t')); }
  }
  return { steps, values, dialogs, done, output: other.join('\n') };
}

function readTable(text) {
  const [, header = '', ...rows] = text.split('\n');
  return { columns: header ? header.split('\t') : [], rows: rows.map(row => row.split('\t').map(cell => cell === '\u0000' ? null : cell)) };
}
const sameValue = (actual, expected) => canonicalCell(actual) === canonicalCell(expected) || String(actual).trim() === String(expected).trim();

/** Turn harness output into per-step verdicts. */
function evaluateScenario(test, parsed) {
  const results = [];
  const opened = parsed.steps.get(0);
  if (!opened?.ok) return { passed: false, opened: false, error: opened ? `폼을 열지 못했습니다: ${opened.message}` : '폼을 열기 전에 프로그램이 끝났습니다.', steps: [] };
  let lastMessage = 0, passed = true;
  test.steps.forEach((step, i) => {
    const index = i + 1, ran = parsed.steps.get(index);
    const item = { action: step.action, target: step.target || '', value: step.value || '', passed: false, message: '' };
    if (!ran) item.message = '실행되지 않았습니다(앞 단계에서 멈췄거나 시간이 초과됨).';
    else if (!ran.ok) item.message = ran.message;
    else if (['read', 'enabled', 'visible', 'count', 'formOpen'].includes(step.action)) {
      const actual = parsed.values.get(index);
      if (!parsed.values.has(index)) {
        item.message = '컨트롤 상태 결과를 받지 못했습니다.';
      } else if (actual.startsWith(TABLE_MARK)) {
        const verdict = compareRows(readTable(actual), step.value || '');
        item.passed = verdict.passed; item.message = verdict.message; item.actual = verdict.actual;
      } else { item.passed = sameValue(actual, step.value || ''); item.actual = actual; if (!item.passed) item.message = `기대 "${step.value}", 실제 "${actual}"`; }
    } else if (step.action === 'message' || step.action === 'messageTitle') {
      const seen = parsed.dialogs.filter(d => d.step > lastMessage && d.step <= index);
      lastMessage = index;
      const want = String(step.value || '').trim();
      const getText = d => step.action === 'messageTitle' ? d.title || '' : d.text;
      item.passed = seen.some(d => !want || getText(d).includes(want));
      item.actual = seen.map(getText).join(' / ');
      if (!item.passed) item.message = seen.length ? `"${want}"이(가) 들어 있는 메시지가 없습니다. 표시된 메시지: ${item.actual}` : '메시지 상자가 나타나지 않았습니다.';
    } else item.passed = true;
    passed = passed && item.passed;
    results.push(item);
  });
  return { passed: passed && parsed.done, opened: true, steps: results, dialogs: parsed.dialogs, ...(parsed.done ? {} : { error: '시나리오가 끝나기 전에 프로그램이 멈췄습니다(시간 초과 또는 강제 종료).' }) };
}

// ------------------------------------------------------------------------------------------ Java
const JAVA_HARNESS = String.raw`package classtime.gui;

import java.awt.*;
import java.lang.reflect.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import javax.swing.*;
import javax.swing.table.TableModel;
import javax.swing.text.JTextComponent;

/** ClassTime GUI scenario harness (generated; docs/COMPETITION_DESIGN.md §7). */
public final class GuiCheck {
  static java.io.PrintStream out;
  static Object root;
  static Window window;

  static String esc(String s) {
    if (s == null) return "";
    StringBuilder b = new StringBuilder();
    for (char c : s.toCharArray()) {
      if (c == '\\') b.append("\\\\"); else if (c == '\t') b.append("\\t"); else if (c == '\n') b.append("\\n"); else if (c == '\r') b.append("\\r"); else b.append(c);
    }
    return b.toString();
  }
  static String unesc(String s) {
    StringBuilder b = new StringBuilder();
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (c == '\\' && i + 1 < s.length()) { char n = s.charAt(++i); b.append(n == 't' ? '\t' : n == 'n' ? '\n' : n == 'r' ? '\r' : n); } else b.append(c);
    }
    return b.toString();
  }
  static synchronized void emit(String... parts) { out.println("@@CT\t" + String.join("\t", parts)); out.flush(); }
  static Throwable cause(Throwable t) {
    while ((t instanceof InvocationTargetException || t instanceof java.util.concurrent.ExecutionException) && t.getCause() != null) t = t.getCause();
    return t;
  }
  static String describe(Throwable t) { t = cause(t); return t.getClass().getSimpleName() + (t.getMessage() != null ? ": " + t.getMessage() : ""); }

  public static void main(String[] args) throws Exception {
    out = new java.io.PrintStream(new java.io.FileOutputStream(java.io.FileDescriptor.out), true, "UTF-8");
    List<String> lines = Files.readAllLines(Paths.get(args[0]), StandardCharsets.UTF_8);
    final String form = unesc(lines.get(0).split("\t", -1)[1]);
    try {
      onEdt(0, "", new Callable<Object>() { public Object call() throws Exception {
        Class<?> type = Class.forName(form);
        Constructor<?> make = type.getDeclaredConstructor();
        make.setAccessible(true);
        root = make.newInstance();
        window = root instanceof Window ? (Window) root : windowField(root);
        if (window == null) throw new IllegalStateException(form + "에서 창(JFrame)을 찾지 못했습니다.");
        window.setVisible(true);
        return null;
      } });
      emit("step", "0", "ok", "");
    } catch (Throwable t) { emit("step", "0", "error", esc(describe(t))); finish(); }
    String answer = "";
    for (int i = 1; i < lines.size(); i++) {
      String[] p = lines.get(i).split("\t", -1);
      if (p.length < 4 || !p[0].equals("step")) continue;
      final String action = p[1], target = unesc(p[2]), value = unesc(p[3]);
      try {
        if (action.equals("answer")) { answer = value; emit("step", String.valueOf(i), "ok", ""); continue; }
        final Callable<Object> operation = () -> {
          if (action.equals("message") || action.equals("messageTitle")) return null;
          if (action.equals("formOpen")) {
            for (Window w : Window.getWindows()) if (w.isShowing() && (w.getClass().getName().equals(target) || w.getClass().getSimpleName().equals(target))) return "true";
            return "false";
          }
          if (action.equals("wait")) return null;
          if (action.equals("close")) { window.dispose(); return null; }
          return run(action, find(target), value);
        };
        boolean observe = Arrays.asList("read", "enabled", "visible", "count", "formOpen").contains(action);
        Object result = onEdt(i, answer, operation);
        if (action.equals("wait")) Thread.sleep(Math.max(0, Math.min(5000, Integer.parseInt(value))));
        // Only repeat observations, never clicks or writes. Give delayed UI callbacks a bounded chance
        // to update state; the host still makes the final normalized comparison.
        if (observe) {
          long until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(750);
          while (!String.valueOf(result).trim().equals(value.trim()) && System.nanoTime() < until) {
            result = onEdt(i, answer, operation);
          }
          emit("value", String.valueOf(i), esc(String.valueOf(result)));
        }
        emit("step", String.valueOf(i), "ok", "");
      } catch (Throwable t) { emit("step", String.valueOf(i), "error", esc(describe(t))); }
    }
    finish();
  }
  static void finish() { emit("done"); out.flush(); Runtime.getRuntime().halt(0); }

  /** Modal dialogs keep dispatching events on the EDT while the action itself waits. */
  static Object onEdt(int index, String reply, Callable<Object> task) throws Exception {
    FutureTask<Object> action = new FutureTask<>(task);
    javax.swing.Timer dialogs = new javax.swing.Timer(50, event -> pump(index, reply));
    long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
    dialogs.start();
    try {
      EventQueue.invokeLater(action);
      Object result = action.get(deadline - System.nanoTime(), TimeUnit.NANOSECONDS);
      // Give handlers that post follow-up callbacks a chance to finish under the same step.
      Thread.sleep(120);
      FutureTask<Void> drain = new FutureTask<>(() -> { pump(index, reply); return null; });
      EventQueue.invokeLater(drain);
      drain.get(deadline - System.nanoTime(), TimeUnit.NANOSECONDS);
      return result;
    } catch (TimeoutException timeout) {
      throw new IllegalStateException("15초 안에 끝나지 않았습니다(창이나 대화 상자가 응답을 기다리는 중일 수 있습니다).", timeout);
    } finally {
      dialogs.stop();
    }
  }

  /** Read and answer currently open JOptionPanes on the EDT. */
  static void pump(int index, String reply) {
    for (Window w : Window.getWindows()) {
      if (!w.isShowing() || w == window) continue;
      final JOptionPane pane = optionPane(w);
      if (pane == null || pane.getValue() != JOptionPane.UNINITIALIZED_VALUE) continue;
      emit("dialog", String.valueOf(index), esc(messageText(pane.getMessage())));
      if (w instanceof Dialog) emit("dialogTitle", String.valueOf(index), esc(((Dialog) w).getTitle()));
      if (pane.getWantsInput()) pane.setInputValue(reply);
      Object[] options = pane.getOptions();
      if (options != null && options.length > 0) {
        Object chosen = options[0];
        for (Object option : options) if (String.valueOf(option).equals(reply)) chosen = option;
        pane.setValue(chosen);
      } else pane.setValue(Integer.valueOf(code(reply)));
    }
  }
  static int code(String reply) {
    String r = reply.trim().toLowerCase();
    if (r.equals("아니오") || r.equals("아니요") || r.equals("no")) return JOptionPane.NO_OPTION;
    if (r.equals("취소") || r.equals("cancel")) return JOptionPane.CANCEL_OPTION;
    return JOptionPane.YES_OPTION; // 예 / 확인 / OK / default
  }
  static JOptionPane optionPane(Component c) {
    if (c instanceof JOptionPane) return (JOptionPane) c;
    if (c instanceof Container) for (Component child : ((Container) c).getComponents()) { JOptionPane p = optionPane(child); if (p != null) return p; }
    return null;
  }
  static String messageText(Object m) {
    if (m == null) return "";
    if (m instanceof Object[]) { StringBuilder b = new StringBuilder(); for (Object o : (Object[]) m) b.append(messageText(o)).append('\n'); return b.toString().trim(); }
    if (m instanceof JLabel) return ((JLabel) m).getText();
    if (m instanceof JTextComponent) return ((JTextComponent) m).getText();
    if (m instanceof Container) { StringBuilder b = new StringBuilder(); for (Component c : ((Container) m).getComponents()) b.append(messageText(c)).append('\n'); return b.toString().trim(); }
    return String.valueOf(m);
  }

  static Window windowField(Object o) throws IllegalAccessException {
    for (Class<?> k = o.getClass(); k != null && !k.getName().startsWith("java"); k = k.getSuperclass())
      for (Field f : k.getDeclaredFields()) if (Window.class.isAssignableFrom(f.getType())) { f.setAccessible(true); Object v = f.get(o); if (v != null) return (Window) v; }
    return null;
  }
  static Object find(String target) {
    if (target.startsWith("텍스트:")) {
      String text = target.substring(4).trim();
      for (Window w : Window.getWindows()) { if (!w.isShowing()) continue; Component c = byText(w, text); if (c != null) return c; }
      throw new NoSuchElementException("\"" + text + "\" 텍스트의 컨트롤을 찾지 못했습니다.");
    }
    for (Class<?> k = root.getClass(); k != null && !k.getName().startsWith("java"); k = k.getSuperclass()) {
      try {
        Field f = k.getDeclaredField(target); f.setAccessible(true);
        Object v = f.get(root);
        if (v instanceof Component) return v;
      } catch (NoSuchFieldException ignored) { } catch (IllegalAccessException e) { throw new IllegalStateException(e); }
    }
    for (Window w : Window.getWindows()) { if (!w.isShowing()) continue; Component c = byName(w, target); if (c != null) return c; }
    throw new NoSuchElementException("컨트롤 \"" + target + "\"을(를) 찾지 못했습니다. 명세의 변수 이름(필드)인지 확인하세요.");
  }
  static Component byName(Component c, String name) {
    if (name.equals(c.getName())) return c;
    if (c instanceof JMenu) for (Component child : ((JMenu) c).getMenuComponents()) { Component f = byName(child, name); if (f != null) return f; }
    if (c instanceof Container) for (Component child : ((Container) c).getComponents()) { Component f = byName(child, name); if (f != null) return f; }
    return null;
  }
  static Component byText(Component c, String text) {
    if ((c instanceof AbstractButton && text.equals(((AbstractButton) c).getText())) || (c instanceof JLabel && text.equals(((JLabel) c).getText()))) return c;
    if (c instanceof JMenu) for (Component child : ((JMenu) c).getMenuComponents()) { Component f = byText(child, text); if (f != null) return f; }
    if (c instanceof Container) for (Component child : ((Container) c).getComponents()) { Component f = byText(child, text); if (f != null) return f; }
    return null;
  }
  static boolean truthy(String v) { String s = v.trim().toLowerCase(); return s.equals("true") || s.equals("1") || s.equals("예") || s.equals("선택") || s.equals("체크") || s.equals("on") || s.equals("yes"); }
  static Component unwrap(Object c) {
    if (c instanceof JScrollPane) { Component view = ((JScrollPane) c).getViewport().getView(); if (view != null) return view; }
    return (Component) c;
  }

  static Object run(String action, Object target, String value) throws Exception {
    Component c = unwrap(target);
    if (action.equals("enabled")) return String.valueOf(c.isEnabled());
    if (action.equals("visible")) return String.valueOf(c.isShowing());
    if (action.equals("focus")) { c.requestFocusInWindow(); return null; }
    if (action.equals("key")) {
      int code = java.awt.event.KeyEvent.class.getField("VK_" + value.toUpperCase(java.util.Locale.ROOT)).getInt(null);
      long now = System.currentTimeMillis();
      for (java.awt.event.KeyListener listener : c.getKeyListeners()) {
        listener.keyPressed(new java.awt.event.KeyEvent(c, java.awt.event.KeyEvent.KEY_PRESSED, now, 0, code, java.awt.event.KeyEvent.CHAR_UNDEFINED));
        listener.keyReleased(new java.awt.event.KeyEvent(c, java.awt.event.KeyEvent.KEY_RELEASED, now, 0, code, java.awt.event.KeyEvent.CHAR_UNDEFINED));
      }
      return null;
    }
    if (action.equals("doubleClick")) { c.dispatchEvent(new java.awt.event.MouseEvent(c, java.awt.event.MouseEvent.MOUSE_CLICKED, System.currentTimeMillis(), 0, 1, 1, 2, false)); return null; }
    if (action.equals("count")) {
      if (c instanceof JComboBox) return ((JComboBox<?>) c).getItemCount();
      if (c instanceof JList) return ((JList<?>) c).getModel().getSize();
      if (c instanceof JTable) return ((JTable) c).getRowCount();
      throw new IllegalArgumentException("항목 수를 확인할 수 없는 컨트롤입니다.");
    }
    if (action.equals("click")) {
      if (!(c instanceof AbstractButton)) throw new IllegalArgumentException(c.getClass().getSimpleName() + "은(는) 누를 수 있는 버튼이 아닙니다.");
      if (!c.isEnabled()) throw new IllegalStateException("버튼이 비활성화되어 있습니다.");
      ((AbstractButton) c).doClick();
      return null;
    }
    if (action.equals("set")) {
      if (c instanceof JTextComponent) ((JTextComponent) c).setText(value);
      else if (c instanceof JComboBox) {
        JComboBox<?> box = (JComboBox<?>) c; int hit = -1;
        for (int i = 0; i < box.getItemCount(); i++) if (String.valueOf(box.getItemAt(i)).equals(value)) hit = i;
        if (hit >= 0) box.setSelectedIndex(hit); else if (box.isEditable()) box.setSelectedItem(value); else throw new NoSuchElementException("목록에 \"" + value + "\" 항목이 없습니다.");
      } else if (c instanceof JToggleButton) ((JToggleButton) c).setSelected(truthy(value));
      else if (c instanceof JList) {
        JList<?> list = (JList<?>) c; int hit = -1;
        for (int i = 0; i < list.getModel().getSize(); i++) if (String.valueOf(list.getModel().getElementAt(i)).equals(value)) hit = i;
        if (hit < 0) throw new NoSuchElementException("목록에 \"" + value + "\" 항목이 없습니다.");
        list.setSelectedIndex(hit);
      } else if (c instanceof JTable) {
        JTable table = (JTable) c; int row = Integer.parseInt(value.trim()) - 1;
        if (row < 0 || row >= table.getRowCount()) throw new IndexOutOfBoundsException("표에 " + (row + 1) + "행이 없습니다.");
        table.setRowSelectionInterval(row, row);
      } else if (c instanceof JSpinner) {
        JSpinner spinner = (JSpinner) c;
        spinner.setValue(spinner.getModel() instanceof SpinnerNumberModel ? (Object) Double.valueOf(value.trim()) : value);
      } else throw new IllegalArgumentException(c.getClass().getSimpleName() + "에는 값을 넣을 수 없습니다.");
      return null;
    }
    if (action.equals("read")) {
      if (c instanceof JTextComponent) return ((JTextComponent) c).getText();
      if (c instanceof JLabel) return ((JLabel) c).getText();
      if (c instanceof JToggleButton && !(c instanceof JButton)) return String.valueOf(((JToggleButton) c).isSelected());
      if (c instanceof AbstractButton) return ((AbstractButton) c).getText();
      if (c instanceof JComboBox) return String.valueOf(((JComboBox<?>) c).getSelectedItem());
      if (c instanceof JList) { StringBuilder b = new StringBuilder(); for (Object o : ((JList<?>) c).getSelectedValuesList()) b.append(o).append('\n'); return b.toString().trim(); }
      if (c instanceof JSpinner) return String.valueOf(((JSpinner) c).getValue());
      if (c instanceof JTable) {
        JTable table = (JTable) c; StringBuilder b = new StringBuilder("\u0001TABLE\n");
        for (int col = 0; col < table.getColumnCount(); col++) b.append(col > 0 ? "\t" : "").append(table.getColumnName(col));
        for (int row = 0; row < table.getRowCount(); row++) {
          b.append('\n');
          for (int col = 0; col < table.getColumnCount(); col++) { Object v = table.getValueAt(row, col); b.append(col > 0 ? "\t" : "").append(v == null ? "\u0000" : String.valueOf(v).replace('\t', ' ').replace('\n', ' ')); }
        }
        return b.toString();
      }
      throw new IllegalArgumentException(c.getClass().getSimpleName() + "의 값은 읽을 수 없습니다.");
    }
    throw new IllegalArgumentException("알 수 없는 동작: " + action);
  }
}
`;

// ------------------------------------------------------------------------------------------- C#
// C# 5 (csc of .NET Framework 4 that ships with Windows): no interpolation or ?. operators.
const CSHARP_HARNESS = String.raw`using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

// ClassTime GUI scenario harness (generated; docs/COMPETITION_DESIGN.md §7).
static class ClassTimeGui {
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumThreadWindows(uint thread, EnumProc callback, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr dialog, int id);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint GetDlgItemText(IntPtr dialog, int id, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr w, IntPtr l);

    static TextWriter Out;
    static readonly object Lock = new object();
    static volatile string Answer = "";
    static volatile int Step = 0;
    static uint UiThread;
    static Form Root;
    static readonly HashSet<IntPtr> Seen = new HashSet<IntPtr>();

    static string Esc(string s) {
        if (s == null) return "";
        return s.Replace("\\", "\\\\").Replace("\t", "\\t").Replace("\n", "\\n").Replace("\r", "\\r");
    }
    static string Unesc(string s) {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < s.Length; i++) {
            char c = s[i];
            if (c == '\\' && i + 1 < s.Length) { char n = s[++i]; b.Append(n == 't' ? '\t' : n == 'n' ? '\n' : n == 'r' ? '\r' : n); } else b.Append(c);
        }
        return b.ToString();
    }
    static void Emit(params string[] parts) { lock (Lock) { Out.WriteLine("@@CT\t" + string.Join("\t", parts)); Out.Flush(); } }
    static Exception Cause(Exception e) { while (e is TargetInvocationException && e.InnerException != null) e = e.InnerException; return e; }
    static string Describe(Exception e) { e = Cause(e); return e.GetType().Name + ": " + e.Message; }

    [STAThread]
    static int Main(string[] args) {
        StreamWriter stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
        stdout.AutoFlush = true; Out = stdout;
        string[] lines = File.ReadAllLines(args[0], Encoding.UTF8);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += delegate(object s, ThreadExceptionEventArgs e) { Emit("step", Step.ToString(), "error", Esc(Describe(e.Exception))); };
        UiThread = GetCurrentThreadId();
        Thread watcher = new Thread(Watch); watcher.IsBackground = true; watcher.Start();
        string formName = Unesc(lines[0].Split('\t')[1]);
        try {
            // UnsafeLoadFrom: .NET Framework refuses LoadFrom (0x80131515) when Windows maps the build
            // folder to the Internet zone, as on the CI runner. The file is the student program ClassTime
            // built moments ago, and this host already runs in the same Low Integrity sandbox.
            Assembly assembly = Assembly.UnsafeLoadFrom(args[1]);
            Type type = assembly.GetType(formName);
            if (type == null) foreach (Type t in assembly.GetTypes()) if (t.Name == formName && typeof(Form).IsAssignableFrom(t)) { if (type != null) throw new InvalidOperationException("폼 클래스 이름이 중복됩니다: " + formName); type = t; }
            if (type == null || !typeof(Form).IsAssignableFrom(type)) throw new InvalidOperationException(formName + " 폼 클래스를 찾지 못했습니다.");
            Root = (Form)Activator.CreateInstance(type, true);
        } catch (Exception e) { Emit("step", "0", "error", Esc(Describe(e))); Finish(); }
        System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer(); timer.Interval = 300;
        timer.Tick += delegate { timer.Stop(); Emit("step", "0", "ok", ""); RunSteps(lines); Finish(); };
        Root.Shown += delegate { timer.Start(); };
        Application.Run(Root);
        Finish();
        return 0;
    }
    static void Finish() { Emit("done"); Out.Flush(); Environment.Exit(0); }

    static void Settle() { for (int i = 0; i < 6; i++) { Application.DoEvents(); Thread.Sleep(25); } }

    // Poll observations only; actions with side effects must execute exactly once.
    static string Observe(Func<string> read, string expected) {
        System.Diagnostics.Stopwatch timer = System.Diagnostics.Stopwatch.StartNew();
        string result = read();
        while ((result ?? "").Trim() != expected.Trim() && timer.ElapsedMilliseconds < 750) {
            Application.DoEvents(); Thread.Sleep(25); result = read();
        }
        return result;
    }

    static void RunSteps(string[] lines) {
        for (int i = 1; i < lines.Length; i++) {
            string[] p = lines[i].Split('\t');
            if (p.Length < 4 || p[0] != "step") continue;
            string action = p[1], target = Unesc(p[2]), value = Unesc(p[3]);
            Step = i;
            try {
                if (action == "answer") { Answer = value; Emit("step", i.ToString(), "ok", ""); continue; }
                if (action == "message" || action == "messageTitle") { Settle(); Emit("step", i.ToString(), "ok", ""); continue; }
                if (action == "formOpen") {
                    string open = Observe(delegate {
                        foreach (Form f in Application.OpenForms) if (f.Visible && (f.GetType().FullName == target || f.GetType().Name == target)) return "true";
                        return "false";
                    }, value);
                    Emit("value", i.ToString(), open); Emit("step", i.ToString(), "ok", ""); continue;
                }
                if (action == "wait") { int ms = Math.Max(0, Math.Min(5000, int.Parse(value))); DateTime until = DateTime.UtcNow.AddMilliseconds(ms); while (DateTime.UtcNow < until) { Application.DoEvents(); Thread.Sleep(15); } Emit("step", i.ToString(), "ok", ""); continue; }
                if (action == "close") { Root.Close(); Emit("step", i.ToString(), "ok", ""); continue; }
                if (action == "require") {
                    Control[] matches = Root.Controls.Find(target, true);
                    object required = matches.Length == 1 && matches[0].Name == target ? matches[0] : null;
                    if (required == null && matches.Length == 0) {
                        for (Type t = Root.GetType(); t != null && t != typeof(Form); t = t.BaseType) {
                            FieldInfo field = t.GetField(target, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly);
                            if (field != null) { ToolStripItem menu = field.GetValue(Root) as ToolStripItem; if (menu != null && menu.Name == target && menu.Owner != null) required = menu; break; }
                        }
                    }
                    if (required == null) throw new InvalidOperationException(target + " 필수 컨트롤이 없거나 중복됩니다.");
                    Type expected = typeof(Form).Assembly.GetType("System.Windows.Forms." + value);
                    if (expected == null || !expected.IsInstanceOfType(required)) throw new InvalidOperationException(target + " 컨트롤 종류: 기대 " + value + ", 실제 " + required.GetType().Name);
                    Emit("step", i.ToString(), "ok", ""); continue;
                }
                bool observe = action == "read" || action == "enabled" || action == "visible" || action == "count";
                string result = observe ? Observe(delegate { return Run(action, Find(target), value); }, value) : Run(action, Find(target), value);
                Settle();
                if (observe) Emit("value", i.ToString(), Esc(result));
                Emit("step", i.ToString(), "ok", "");
            } catch (Exception e) { Emit("step", i.ToString(), "error", Esc(Describe(e))); }
        }
        Settle();
    }

    // Message boxes (#32770) run their own modal loop on the UI thread: answer them from here.
    static void Watch() {
        while (true) {
            Thread.Sleep(40);
            List<IntPtr> found = new List<IntPtr>();
            EnumThreadWindows(UiThread, delegate(IntPtr h, IntPtr l) {
                StringBuilder name = new StringBuilder(64); GetClassName(h, name, 64);
                if (name.ToString() == "#32770" && IsWindowVisible(h)) found.Add(h);
                return true;
            }, IntPtr.Zero);
            foreach (IntPtr h in found) {
                lock (Lock) { if (Seen.Contains(h)) continue; Seen.Add(h); }
                StringBuilder text = new StringBuilder(4096); GetDlgItemText(h, 0xFFFF, text, 4096);
                Emit("dialog", Step.ToString(), Esc(text.ToString()));
                StringBuilder caption = new StringBuilder(4096); GetWindowText(h, caption, caption.Capacity); Emit("dialogTitle", Step.ToString(), Esc(caption.ToString()));
                string r = Answer.Trim().ToLowerInvariant();
                int[] order = r == "아니오" || r == "아니요" || r == "no" ? new int[] { 7 } : r == "취소" || r == "cancel" ? new int[] { 2 } : r == "yes" || r == "예" ? new int[] { 6 } : r == "ok" || r == "확인" ? new int[] { 1 } : r == "retry" ? new int[] { 4 } : r == "abort" ? new int[] { 3 } : r == "ignore" ? new int[] { 5 } : new int[] { 1, 6, 2, 7 };
                bool foundButton = false;
                foreach (int id in order) { IntPtr button = GetDlgItem(h, id); if (button != IntPtr.Zero) { PostMessage(button, 0x00F5, IntPtr.Zero, IntPtr.Zero); foundButton = true; break; } }
                if (!foundButton) {
                    List<IntPtr> available = new List<IntPtr>();
                    for (int id = 1; id <= 7; id++) { IntPtr b = GetDlgItem(h, id); if (b != IntPtr.Zero && IsWindowVisible(b)) available.Add(b); }
                    // A single acknowledgement button is not a decision dialog.
                    if (available.Count != 1) Emit("step", Step.ToString(), "error", Esc("요청한 대화 상자 버튼이 없습니다: " + Answer));
                    if (available.Count > 0) PostMessage(available[0], 0x00F5, IntPtr.Zero, IntPtr.Zero);
                }
            }
            lock (Lock) { if (Seen.Count > 500) Seen.Clear(); }
        }
    }

    static object Find(string target) {
        if (target.StartsWith("텍스트:")) {
            string text = target.Substring(4).Trim();
            foreach (Form f in Application.OpenForms) { Control c = ByText(f, text); if (c != null) return c; }
            throw new KeyNotFoundException("\"" + text + "\" 텍스트의 컨트롤을 찾지 못했습니다.");
        }
        foreach (Form f in Application.OpenForms) { Control[] hits = f.Controls.Find(target, true); if (hits.Length > 0) return hits[0]; }
        for (Type t = Root.GetType(); t != null && t != typeof(Form); t = t.BaseType) {
            FieldInfo field = t.GetField(target, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly);
            if (field != null) { object v = field.GetValue(Root); if (v is Control || v is ToolStripItem) return v; }
        }
        throw new KeyNotFoundException("컨트롤 \"" + target + "\"을(를) 찾지 못했습니다. 명세의 컨트롤 이름(Name)인지 확인하세요.");
    }
    static Control ByText(Control c, string text) {
        if ((c is ButtonBase || c is Label) && c.Text == text) return c;
        foreach (Control child in c.Controls) { Control f = ByText(child, text); if (f != null) return f; }
        return null;
    }
    static bool Truthy(string v) { string s = v.Trim().ToLowerInvariant(); return s == "true" || s == "1" || s == "예" || s == "선택" || s == "체크" || s == "on" || s == "yes"; }
    static void Invoke(object target, string method, object argument) {
        MethodInfo m = target.GetType().GetMethod(method, BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
        if (m != null) m.Invoke(target, new object[] { argument });
    }
    static string Cell(object v) {
        if (v == null || v is DBNull) return "\u0000";
        if (v is DateTime) { DateTime d = (DateTime)v; return d.TimeOfDay == TimeSpan.Zero ? d.ToString("yyyy-MM-dd") : d.ToString("yyyy-MM-dd HH:mm:ss"); }
        if (v is IFormattable) return ((IFormattable)v).ToString(null, System.Globalization.CultureInfo.InvariantCulture);
        return v.ToString().Replace('\t', ' ').Replace('\n', ' ');
    }

    static string Run(string action, object target, string value) {
        ToolStripItem item = target as ToolStripItem;
        if (item != null) {
            if (action == "click") { if (!item.Enabled) throw new InvalidOperationException("메뉴가 비활성화되어 있습니다."); item.PerformClick(); return null; }
            if (action == "read") return item.Text;
            if (action == "enabled") return item.Enabled ? "true" : "false";
            if (action == "visible") return item.Visible ? "true" : "false";
            throw new ArgumentException(item.GetType().Name + "에는 값을 넣을 수 없습니다.");
        }
        Control c = (Control)target;
        if (action == "enabled") return c.Enabled ? "true" : "false";
        if (action == "visible") return c.Visible ? "true" : "false";
        if (action == "focus") { c.Focus(); return null; }
        if (action == "key") {
            Keys key; string name = value == "ESCAPE" ? "Escape" : value == "BACK_SPACE" ? "Back" : value;
            if (!Enum.TryParse<Keys>(name, true, out key)) throw new ArgumentException("지원하지 않는 키: " + value);
            c.Focus(); Invoke(c, "OnKeyDown", new KeyEventArgs(key)); Invoke(c, "OnKeyUp", new KeyEventArgs(key)); return null;
        }
        if (action == "doubleClick") { Invoke(c, "OnDoubleClick", EventArgs.Empty); return null; }
        if (action == "count") {
            if (c is ComboBox) return ((ComboBox)c).Items.Count.ToString();
            if (c is ListBox) return ((ListBox)c).Items.Count.ToString();
            if (c is DataGridView) { int count = 0; foreach (DataGridViewRow row in ((DataGridView)c).Rows) if (!row.IsNewRow) count++; return count.ToString(); }
            if (c is ListView) return ((ListView)c).Items.Count.ToString();
            throw new ArgumentException("항목 수를 확인할 수 없는 컨트롤입니다.");
        }
        if (action == "click") {
            if (!c.Enabled) throw new InvalidOperationException("버튼이 비활성화되어 있습니다.");
            if (!c.Visible) throw new InvalidOperationException("버튼이 보이지 않습니다.");
            IButtonControl button = c as IButtonControl;
            if (button != null) button.PerformClick(); else Invoke(c, "OnClick", EventArgs.Empty);
            return null;
        }
        if (action == "set") {
            if (c is CheckBox) ((CheckBox)c).Checked = Truthy(value);
            else if (c is RadioButton) ((RadioButton)c).Checked = Truthy(value);
            else if (c is ComboBox) {
                ComboBox box = (ComboBox)c; int hit = -1;
                for (int i = 0; i < box.Items.Count; i++) if (box.GetItemText(box.Items[i]) == value) hit = i;
                if (hit >= 0) box.SelectedIndex = hit; else if (box.DropDownStyle != ComboBoxStyle.DropDownList) box.Text = value; else throw new KeyNotFoundException("목록에 \"" + value + "\" 항목이 없습니다.");
            } else if (c is ListBox) {
                ListBox list = (ListBox)c; int hit = -1;
                for (int i = 0; i < list.Items.Count; i++) if (list.GetItemText(list.Items[i]) == value) hit = i;
                if (hit < 0) throw new KeyNotFoundException("목록에 \"" + value + "\" 항목이 없습니다.");
                list.SelectedIndex = hit;
            } else if (c is NumericUpDown) ((NumericUpDown)c).Value = decimal.Parse(value.Trim(), System.Globalization.CultureInfo.InvariantCulture);
            else if (c is DateTimePicker) ((DateTimePicker)c).Value = DateTime.Parse(value.Trim(), System.Globalization.CultureInfo.InvariantCulture);
            else if (c is DataGridView) {
                DataGridView grid = (DataGridView)c; int row = int.Parse(value.Trim()) - 1;
                if (row < 0 || row >= grid.Rows.Count || grid.Rows[row].IsNewRow) throw new ArgumentOutOfRangeException("value", "표에 " + (row + 1) + "행이 없습니다.");
                int column = 0; while (column < grid.Columns.Count && !grid.Columns[column].Visible) column++;
                grid.ClearSelection(); grid.CurrentCell = grid.Rows[row].Cells[column]; grid.Rows[row].Selected = true;
                Invoke(grid, "OnCellClick", new DataGridViewCellEventArgs(column, row));
            } else c.Text = value;
            return null;
        }
        if (action == "read") {
            if (c is CheckBox) return ((CheckBox)c).Checked ? "true" : "false";
            if (c is RadioButton) return ((RadioButton)c).Checked ? "true" : "false";
            if (c is ListBox) { ListBox list = (ListBox)c; return list.SelectedItem == null ? "" : list.GetItemText(list.SelectedItem); }
            if (c is NumericUpDown) return ((NumericUpDown)c).Value.ToString(System.Globalization.CultureInfo.InvariantCulture);
            if (c is DateTimePicker) return ((DateTimePicker)c).Value.ToString("yyyy-MM-dd");
            if (c is DataGridView) {
                DataGridView grid = (DataGridView)c; StringBuilder b = new StringBuilder("\u0001TABLE\n"); bool first = true;
                foreach (DataGridViewColumn column in grid.Columns) { if (!column.Visible) continue; b.Append(first ? "" : "\t").Append(column.HeaderText); first = false; }
                foreach (DataGridViewRow row in grid.Rows) {
                    if (row.IsNewRow) continue; b.Append('\n'); first = true;
                    foreach (DataGridViewColumn column in grid.Columns) { if (!column.Visible) continue; b.Append(first ? "" : "\t").Append(Cell(row.Cells[column.Index].Value)); first = false; }
                }
                return b.ToString();
            }
            return c.Text;
        }
        throw new ArgumentException("알 수 없는 동작: " + action);
    }
}
`;

module.exports = { ACTIONS, ACTION_LABEL, TABLE_MARK, encodeScenario, parseHarnessOutput, evaluateScenario, escape, unescape, JAVA_HARNESS, CSHARP_HARNESS };
