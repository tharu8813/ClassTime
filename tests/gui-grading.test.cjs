'use strict';
// C6 (docs/COMPETITION_DESIGN.md §7): GUI scenario grading of Swing and WinForms programs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { normalizeWorkspace, KIND, SCHEMA_VERSION } = require('../core/workspace.cjs');
const { newSession, sources, applyProjectScan, beginAttempt, finishAttempt } = require('../core/learning.cjs');
const { buildProject, materializeProject } = require('../core/external-ide/project.cjs');
const { collectProject, splitScan, gradingFiles } = require('../core/external-ide/project-sync.cjs');
const { judgeExternal } = require('../core/external-ide/judge.cjs');
const { encodeScenario, parseHarnessOutput, evaluateScenario, escape, unescape, TABLE_MARK } = require('../core/external-ide/gui-harness.cjs');
const { createSubmission, readSubmission } = require('../core/submission.cjs');
const { verifySubmission } = require('../core/gradebook.cjs');

const javaExecutable = name => name + (process.platform === 'win32' ? '.exe' : '');
const JDK = [process.env.CLASSTIME_TEST_JDK, 'C:/Program Files/Java/jdk-12.0.2', process.env.JAVA_HOME, process.env.JAVA_HOME_17_X64]
  .filter(Boolean).find(root => ['java', 'javac'].every(name => fs.existsSync(path.join(root, 'bin', javaExecutable(name))))) || '';

const CONNECTOR = 'C:/Program Files (x86)/MySQL/Connector J 8.0/mysql-connector-java-8.0.16.jar';
const helper = path.resolve(__dirname, '..', 'native-bin', 'ClassTimeSandbox.exe');
const toolchains = { jdk: JDK, sandboxHelper: helper, requireIsolation: true };
const profile = { id: 'student-1', name: '홍길동', className: '2', number: '7' };
const distribution = { id: 'dist-1', contentHash: 'b'.repeat(64), metadata: { workspaceId: 'w-c6', contentVersion: 1 } };
const temp = (t, prefix) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const write = (root, rel, text) => { const file = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const gui = (id, form, steps, extra = {}) => ({ id, type: 'gui', form, steps: steps.map(([action, target = '', value = '']) => ({ action, target, value })), weight: 1, required: true, ...extra });
function workspaceWith(problem, { language = 'java', libraries = [] } = {}) {
  return normalizeWorkspace({ kind: KIND, schemaVersion: SCHEMA_VERSION, id: 'w-c6', title: 'C6 수업', settings: { language }, libraries,
    lessons: [{ id: 'l1', title: '대회', settings: {}, problems: [{ type: 'console', points: 10, description: '', ...problem }] }] });
}

// ------------------------------------------------------------------------------------------- units
test('시나리오 파일·출력 형식: 이스케이프, 학생 출력과 구분', () => {
  assert.equal(unescape(escape('a\tb\nc\\d\r')), 'a\tb\nc\\d\r');
  const text = encodeScenario(gui('g', 'app.MainFrame', [['set', 'txtName', '홍\t길동\n'], ['click', 'btnAdd']]));
  assert.equal(text, 'form\tapp.MainFrame\nstep\tset\ttxtName\t홍\\t길동\\n\nstep\tclick\tbtnAdd\t\n');
  const parsed = parseHarnessOutput(['학생이 출력한 줄', '@@CT\tstep\t0\tok\t', '@@CT\tdialog\t1\t등록되었습니다.', '@@CT\tvalue\t2\t회원 수: 2', '@@CT\tstep\t1\tok\t', '@@CT\tstep\t2\tok\t', '@@CT\tdone'].join('\r\n'));
  assert.deepEqual([parsed.done, parsed.output, parsed.values.get(2), parsed.dialogs], [true, '학생이 출력한 줄', '회원 수: 2', [{ step: 1, text: '등록되었습니다.' }]]);
});

test('시나리오 판정: 값 확인, 메시지는 직전 메시지 단계 이후만, 표는 DB 검사처럼 비교, 멈추면 실패', () => {
  const scenario = gui('g', 'F', [['click', 'btnAdd'], ['message', '', '이름을'], ['set', 'txtName', 'A'], ['click', 'btnAdd'], ['message', '', '등록'], ['read', 'lblCount', '2'], ['read', 'grid', '번호\t이름\n1\tA']]);
  const out = values => parseHarnessOutput(values.join('\n'));
  const ok = out(['@@CT\tstep\t0\tok\t', '@@CT\tdialog\t1\t이름을 입력하세요.', ...[1, 2, 3, 4, 5, 6, 7].map(i => `@@CT\tstep\t${i}\tok\t`), '@@CT\tdialog\t4\t등록되었습니다.',
    '@@CT\tvalue\t6\t2.0', `@@CT\tvalue\t7\t${escape(`${TABLE_MARK}\n번호\t이름\n1\tA`)}`, '@@CT\tdone']);
  const verdict = evaluateScenario(scenario, ok);
  assert.equal(verdict.passed, true, JSON.stringify(verdict.steps));
  // the first dialog does not satisfy the second message step
  const late = evaluateScenario(scenario, out(['@@CT\tstep\t0\tok\t', '@@CT\tdialog\t1\t이름을 입력하세요. 등록', ...[1, 2, 3, 4, 5, 6, 7].map(i => `@@CT\tstep\t${i}\tok\t`), '@@CT\tvalue\t6\t2', `@@CT\tvalue\t7\t${escape(`${TABLE_MARK}\n번호\t이름\n1\tA`)}`, '@@CT\tdone']));
  assert.deepEqual(late.steps.map(s => s.passed), [true, true, true, true, false, true, true]);
  assert.match(late.steps[4].message, /메시지 상자가 나타나지 않았습니다/);
  const hung = evaluateScenario(scenario, out(['@@CT\tstep\t0\tok\t', '@@CT\tstep\t1\terror\tIllegalStateException: 15초 안에 끝나지 않았습니다']));
  assert.equal(hung.passed, false); assert.match(hung.steps[0].message, /15초/); assert.match(hung.steps[6].message, /실행되지 않았습니다/);
  const closed = evaluateScenario(scenario, out(['@@CT\tstep\t0\terror\tNoSuchMethodException: <init>()', '@@CT\tdone']));
  assert.match(closed.error, /폼을 열지 못했습니다/);
});

test('스키마: 화면 테스트는 Java 화면 앱 또는 외부 IDE 문제에서만, 단계 형식 검사', () => {
  const base = { id: 'p', title: 'x', files: [{ id: 'f', path: 'Main.java', content: '', readOnly: false }] };
  assert.throws(() => workspaceWith({ ...base, tests: [gui('g', 'F', [['click', 'b']])] }), /화면 테스트는 Java 화면 앱 또는 외부 IDE/);
  const external = { ...base, externalIde: { enabled: true } };
  assert.throws(() => workspaceWith({ ...external, tests: [gui('g', 'F', [['press', 'b']])] }), /단계 형식/);
  assert.doesNotThrow(() => workspaceWith({ ...external, tests: [gui('g', '', [['click', '']])] }), '편집 중인 빈 단계는 저장할 수 있음(채점 때 알림)');
  assert.throws(() => workspaceWith({ ...external, tests: [gui('g', 'bad name', [['click', 'b']])] }), /폼 클래스/);
  const ok = workspaceWith({ ...external, tests: [gui('g', 'app.MainFrame', [['set', ' txtName ', 'A'], ['message']])] });
  assert.deepEqual(ok.lessons[0].problems[0].tests[0].steps, [{ action: 'set', target: 'txtName', value: 'A' }, { action: 'message', target: '', value: '' }]);
});

// --------------------------------------------------------------------------- real programs on this PC
async function realDb(t, engine, schema) {
  const { createDbClient } = require('../core/db/connection.cjs');
  const { inspectSchema, dropDatabase } = require('../core/db/provision.cjs');
  const { createDbService } = require('../electron/db-ipc.cjs');
  const client = createDbClient({ connections: { mssql: { integrated: true } } });
  const probe = await client.query(engine, { sql: 'SELECT 1' }).catch(error => ({ ok: false, error }));
  if (!probe.ok) return null;
  const inspected = await inspectSchema(client, { engine, schema });
  assert.equal(inspected.ok, true, JSON.stringify(inspected.errors));
  const name = `classtime_test_c6_${engine}_${process.pid}`;
  t.after(() => dropDatabase(client, engine, name).catch(() => {}));
  const service = createDbService({ userData: temp(t, 'ct-c6reg-'), client, dialog: { showMessageBox: async () => ({ response: 0 }) } });
  return { name, structure: inspected.structure, service, drop: () => dropDatabase(client, engine, name) };
}
const SCENARIOS = (form, grid) => [
  gui('add', form, [['read', 'lblCount', '회원 수: 1'], ['click', 'btnAdd'], ['message', '', '이름을 입력'], ['set', 'txtName', '홍길동'], ['click', 'btnAdd'], ['message', '', '등록되었습니다'],
    ['read', 'lblCount', '회원 수: 2'], ['read', 'txtName', ''], ['read', grid, '번호\t이름\n1\t기존회원\n2\t홍길동']], { database: { query: 'SELECT 이름 FROM 회원 ORDER BY 번호', expected: '기존회원\n홍길동' } }),
  gui('delete', form, [['set', grid, '1'], ['answer', '', '아니오'], ['click', 'btnDelete'], ['message', '', '삭제하시겠습니까'], ['read', 'lblCount', '회원 수: 1'],
    ['answer', '', '예'], ['click', 'btnDelete'], ['message', '', '삭제'], ['read', 'lblCount', '회원 수: 0']], { database: { query: 'SELECT COUNT(*) FROM 회원', expected: '0' } })
];

/** Solve in the "IDE" (files in the project folder), check locally, submit, re-grade as the teacher: same result. */
async function solveCheckRegrade(t, { workspace, edit, db, studentProfile = profile, runtimeTools = toolchains }) {
  const studentWorkspace = structuredClone(workspace);
  const session = newSession(studentProfile, studentWorkspace, distribution), lesson = studentWorkspace.lessons[0], sp = lesson.problems[0];
  const root = temp(t, 'ct-c6proj-');
  await materializeProject(buildProject({ workspace: studentWorkspace, lesson, problem: sp, sources: sources(session, sp) }), root);
  edit(root);
  applyProjectScan(session, sp.id, splitScan({ workspace: studentWorkspace, lesson, problem: sp, current: sources(session, sp), scan: await collectProject(root) }));
  const attempt = beginAttempt(session, sp.id);
  const local = await judgeExternal({ workspace: studentWorkspace, lesson, problem: sp, settings: { language: sp.settings.language }, toolchains:runtimeTools, db: db.service.forProblem(sp.externalIde.database), tests: sp.tests,
    files: gradingFiles({ workspace: studentWorkspace, lesson, problem: sp, sources: attempt.files.filter(f => !f.id.startsWith('project:')),
      snapshot: { files: attempt.files.filter(f => f.id.startsWith('project:')).map(f => ({ path: f.path, content: f.content })), missing: [] } }) });
  finishAttempt(session, sp.id, attempt.id, local);
  const imported = await readSubmission((await createSubmission(session)).buffer);
  const verdict = await verifySubmission({ id: 'sub', manifest: { metadata: { distributionId: distribution.id } }, session: imported.session }, workspace,
    { toolchains:runtimeTools, judgeExternal, databaseFor: p => db.service.forProblem(p.externalIde.database) });
  return { local, verdict };
}
const steps = detail => JSON.stringify({ error: detail.error, stderr: detail.stderr?.slice(0, 1500), gui: detail.gui, database: detail.database, stdout: detail.stdout }, null, 1);

test('Swing 대화 상자는 창이 뜬 동안 이벤트 스레드에서 읽고 응답한다', { skip: process.platform !== 'win32' || !JDK, timeout: 60_000 }, async () => {
  const scenario = gui('dialog', 'Main', [['answer', '', '아니오'], ['click', 'button'], ['message', '', '삭제하시겠습니까'],
    ['read', 'label', '1'], ['answer', '', '예'], ['click', 'button'], ['message', '', '삭제하시겠습니까'], ['read', 'label', '0']]);
  const workspace = workspaceWith({ id: 'p-dialog', title: '대화 상자', files: [], externalIde: { enabled: true }, tests: [scenario] });
  const lesson = workspace.lessons[0], problem = lesson.problems[0];
  const files = [{ path: 'src/Main.java', content: `
    import java.awt.*;
    import javax.swing.*;
    public class Main extends JFrame {
      JButton button = new JButton("삭제");
      JLabel label = new JLabel("1");
      public Main() {
        add(button, BorderLayout.NORTH);
        add(label, BorderLayout.SOUTH);
        button.addActionListener(e -> {
          JDialog dialog = new JDialog(this, "확인", true);
          JPanel content = new JPanel() {
            @Override public Component[] getComponents() {
              if (!SwingUtilities.isEventDispatchThread()) throw new IllegalStateException("off EDT");
              return super.getComponents();
            }
          };
          JOptionPane pane = new JOptionPane("삭제하시겠습니까?", JOptionPane.QUESTION_MESSAGE, JOptionPane.YES_NO_OPTION);
          pane.addPropertyChangeListener(JOptionPane.VALUE_PROPERTY, change -> dialog.dispose());
          content.add(pane);
          dialog.setContentPane(content);
          dialog.pack();
          dialog.setVisible(true);
          if (Integer.valueOf(JOptionPane.YES_OPTION).equals(pane.getValue())) label.setText("0");
        });
        pack();
      }
    }` }];
  const result = await judgeExternal({ workspace, lesson, problem, files, tests: problem.tests, toolchains: { jdk: JDK } });
  assert.equal(result.passed, true, steps(result.details[0]));
  assert.deepEqual(result.details[0].gui.dialogs.map(dialog => dialog.step), [2, 6]);
});

test('Swing 상태 검사는 지연된 이벤트를 기다리되 클릭을 반복하지 않는다', { skip: process.platform !== 'win32' || !JDK, timeout: 60_000 }, async () => {
  const scenario = gui('delayed', 'Main', [['click', 'button'], ['read', 'label', '1']]);
  const workspace = workspaceWith({ id: 'p-delayed', title: '지연 이벤트', files: [], externalIde: { enabled: true }, tests: [scenario] });
  const lesson = workspace.lessons[0], problem = lesson.problems[0];
  const files = [{ path: 'src/Main.java', content: `
    import javax.swing.*;
    import java.awt.*;
    public class Main extends JFrame {
      JButton button = new JButton("시작");
      JLabel label = new JLabel("0");
      int clicks;
      public Main() {
        add(button, BorderLayout.NORTH);
        add(label, BorderLayout.SOUTH);
        button.addActionListener(e -> {
          clicks++;
          Timer timer = new Timer(450, tick -> label.setText(Integer.toString(clicks)));
          timer.setRepeats(false);
          timer.start();
        });
        pack();
      }
    }` }];
  const result = await judgeExternal({ workspace, lesson, problem, files, tests: problem.tests, toolchains: { jdk: JDK } });
  assert.equal(result.passed, true, steps(result.details[0]));
  assert.equal(result.details[0].gui.steps[1].actual, '1');
});

test('실제: 대회 예제(회원 등록·삭제) Swing 폼을 숨은 데스크톱에서 채점하고 교사 재채점과 일치', { skip: process.env.CLASSTIME_CI_NO_LOCAL_DB === '1' || process.platform !== 'win32' || !JDK || !fs.existsSync(CONNECTOR), timeout: 300_000 }, async t => {
  const schema = 'CREATE TABLE 회원 (번호 INT AUTO_INCREMENT PRIMARY KEY, 이름 VARCHAR(20) NOT NULL);';
  const db = await realDb(t, 'mysql', schema);
  if (!db) { t.skip('MySQL 서버가 없거나 대회 계정이 다름'); return; }
  const libraries = [{ id: 'mysqlj', name: 'mysql-connector-java-8.0.16.jar', data: fs.readFileSync(CONNECTOR).toString('base64'), purpose: 'classpath' }];
  const workspace = workspaceWith({ id: 'p-swing', title: '회원 관리', libraryIds: ['mysqlj'],
    files: [{ id: 'f-frame', path: 'MemberFrame.java', content: 'import javax.swing.*;\npublic class MemberFrame extends JFrame {\n}\n', readOnly: false }],
    externalIde: { enabled: true, projectName: 'MemberSwing', database: { engine: 'mysql', name: db.name, schema, structure: db.structure, data: { 회원: [[null, '기존회원']] } } },
    tests: SCENARIOS('MemberFrame', 'table') }, { libraries });
  // WindowBuilder style: fields for the controls, DAO in its own package.
  const { local, verdict } = await solveCheckRegrade(t, { workspace, db, edit: root => {
    write(root, 'src/dao/MemberDao.java', `package dao;\nimport java.sql.*;\nimport java.util.*;\npublic class MemberDao {\n  static Connection open() throws SQLException { return DriverManager.getConnection("jdbc:mysql://localhost:3306/${db.name}?serverTimezone=Asia/Seoul&useSSL=false&allowPublicKeyRetrieval=true", "root", "1234"); }\n  public static List<Object[]> all() throws SQLException { List<Object[]> rows = new ArrayList<>(); try (Connection c = open(); ResultSet r = c.createStatement().executeQuery("SELECT 번호, 이름 FROM 회원 ORDER BY 번호")) { while (r.next()) rows.add(new Object[] { r.getInt(1), r.getString(2) }); } return rows; }\n  public static void add(String name) throws SQLException { try (Connection c = open(); PreparedStatement p = c.prepareStatement("INSERT INTO 회원 (이름) VALUES (?)")) { p.setString(1, name); p.executeUpdate(); } }\n  public static void delete(int no) throws SQLException { try (Connection c = open(); PreparedStatement p = c.prepareStatement("DELETE FROM 회원 WHERE 번호 = ?")) { p.setInt(1, no); p.executeUpdate(); } }\n}\n`);
    write(root, 'src/MemberFrame.java', `import java.awt.*;\nimport javax.swing.*;\nimport javax.swing.table.DefaultTableModel;\nimport dao.MemberDao;\n\npublic class MemberFrame extends JFrame {\n  private JTextField txtName = new JTextField(10);\n  private JButton btnAdd = new JButton("등록");\n  private JButton btnDelete = new JButton("삭제");\n  private JLabel lblCount = new JLabel();\n  private DefaultTableModel model = new DefaultTableModel(new Object[] { "번호", "이름" }, 0);\n  private JTable table = new JTable(model);\n\n  public MemberFrame() {\n    super("회원 관리");\n    setDefaultCloseOperation(EXIT_ON_CLOSE);\n    JPanel top = new JPanel();\n    top.add(new JLabel("이름")); top.add(txtName); top.add(btnAdd); top.add(btnDelete); top.add(lblCount);\n    add(top, BorderLayout.NORTH); add(new JScrollPane(table), BorderLayout.CENTER);\n    btnAdd.addActionListener(e -> add());\n    btnDelete.addActionListener(e -> delete());\n    setSize(500, 300);\n    refresh();\n  }\n  private void add() {\n    if (txtName.getText().trim().isEmpty()) { JOptionPane.showMessageDialog(this, "이름을 입력하세요."); return; }\n    try { MemberDao.add(txtName.getText().trim()); JOptionPane.showMessageDialog(this, "등록되었습니다."); txtName.setText(""); refresh(); }\n    catch (Exception ex) { JOptionPane.showMessageDialog(this, ex.getMessage(), "오류", JOptionPane.ERROR_MESSAGE); }\n  }\n  private void delete() {\n    int row = table.getSelectedRow();\n    if (row < 0) { JOptionPane.showMessageDialog(this, "삭제할 회원을 선택하세요."); return; }\n    if (JOptionPane.showConfirmDialog(this, "삭제하시겠습니까?", "확인", JOptionPane.YES_NO_OPTION) != JOptionPane.YES_OPTION) return;\n    try { MemberDao.delete((Integer) model.getValueAt(row, 0)); JOptionPane.showMessageDialog(this, "삭제했습니다."); refresh(); }\n    catch (Exception ex) { JOptionPane.showMessageDialog(this, ex.getMessage()); }\n  }\n  private void refresh() {\n    model.setRowCount(0);\n    try { for (Object[] r : MemberDao.all()) model.addRow(r); } catch (Exception ex) { JOptionPane.showMessageDialog(this, ex.getMessage()); }\n    lblCount.setText("회원 수: " + model.getRowCount());\n  }\n  public static void main(String[] args) { EventQueue.invokeLater(() -> new MemberFrame().setVisible(true)); }\n}\n`);
  } });
  assert.equal(local.passed, true, steps(local.details[0]));
  assert.equal(local.runtime.isolation, 'lowintegrity');
  assert.deepEqual(local.details[0].gui.dialogs.map(d => d.text), ['이름을 입력하세요.', '등록되었습니다.']);
  assert.equal(verdict.status, 'verified', JSON.stringify(verdict.problems, null, 1));
  assert.equal(verdict.score, 10, '교사 재채점: 삭제 시나리오(아니오 → 예)까지 통과');
  await db.drop();
});

test('실제: 같은 예제 WinForms 폼(MSBuild + SQL Server)을 채점하고 교사 재채점과 일치, 틀린 답은 단계별로 실패', { skip: process.env.CLASSTIME_CI_NO_LOCAL_DB === '1' || process.platform !== 'win32', timeout: 300_000 }, async t => {
  const vs = await require('../core/external-ide/ide-detect.cjs').detectVisualStudio({ framework: 'v4.7.2' });
  if (!vs.msbuild) { t.skip('MSBuild 없음'); return; }
  const schema = 'CREATE TABLE 회원 (번호 INT IDENTITY(1,1) PRIMARY KEY, 이름 NVARCHAR(20) NOT NULL)';
  const db = await realDb(t, 'mssql', schema);
  if (!db) { t.skip('SQL Server에 Windows 인증으로 연결하지 못함'); return; }
  const workspace = workspaceWith({ id: 'p-wf', title: '회원 관리', settings: { language: 'csharp' }, files: [],
    externalIde: { enabled: true, projectName: 'MemberForms', database: { engine: 'mssql', name: db.name, schema, structure: db.structure, data: { 회원: [[null, '기존회원']] } } },
    tests: SCENARIOS('Form1', 'dgvMember') }, { language: 'csharp' });
  const designer = `namespace MemberForms {\r\n  partial class Form1 {\r\n    private System.ComponentModel.IContainer components = null;\r\n    protected override void Dispose(bool disposing) { if (disposing && (components != null)) components.Dispose(); base.Dispose(disposing); }\r\n    private void InitializeComponent() {\r\n      this.txtName = new System.Windows.Forms.TextBox();\r\n      this.btnAdd = new System.Windows.Forms.Button();\r\n      this.btnDelete = new System.Windows.Forms.Button();\r\n      this.lblCount = new System.Windows.Forms.Label();\r\n      this.dgvMember = new System.Windows.Forms.DataGridView();\r\n      ((System.ComponentModel.ISupportInitialize)(this.dgvMember)).BeginInit();\r\n      this.SuspendLayout();\r\n      this.txtName.Location = new System.Drawing.Point(12, 12); this.txtName.Name = "txtName"; this.txtName.Size = new System.Drawing.Size(120, 21);\r\n      this.btnAdd.Location = new System.Drawing.Point(140, 10); this.btnAdd.Name = "btnAdd"; this.btnAdd.Text = "등록"; this.btnAdd.Click += new System.EventHandler(this.btnAdd_Click);\r\n      this.btnDelete.Location = new System.Drawing.Point(220, 10); this.btnDelete.Name = "btnDelete"; this.btnDelete.Text = "삭제"; this.btnDelete.Click += new System.EventHandler(this.btnDelete_Click);\r\n      this.lblCount.Location = new System.Drawing.Point(300, 14); this.lblCount.Name = "lblCount"; this.lblCount.AutoSize = true;\r\n      this.dgvMember.Location = new System.Drawing.Point(12, 44); this.dgvMember.Name = "dgvMember"; this.dgvMember.Size = new System.Drawing.Size(400, 200);\r\n      this.dgvMember.AllowUserToAddRows = false; this.dgvMember.ReadOnly = true; this.dgvMember.SelectionMode = System.Windows.Forms.DataGridViewSelectionMode.FullRowSelect;\r\n      this.ClientSize = new System.Drawing.Size(430, 260);\r\n      this.Controls.Add(this.txtName); this.Controls.Add(this.btnAdd); this.Controls.Add(this.btnDelete); this.Controls.Add(this.lblCount); this.Controls.Add(this.dgvMember);\r\n      this.Name = "Form1"; this.Text = "회원 관리"; this.Load += new System.EventHandler(this.Form1_Load);\r\n      ((System.ComponentModel.ISupportInitialize)(this.dgvMember)).EndInit();\r\n      this.ResumeLayout(false); this.PerformLayout();\r\n    }\r\n    private System.Windows.Forms.TextBox txtName;\r\n    private System.Windows.Forms.Button btnAdd;\r\n    private System.Windows.Forms.Button btnDelete;\r\n    private System.Windows.Forms.Label lblCount;\r\n    private System.Windows.Forms.DataGridView dgvMember;\r\n  }\r\n}\r\n`;
  const form = answerText => `\uFEFFusing System;\r\nusing System.Data;\r\nusing System.Data.SqlClient;\r\nusing System.Windows.Forms;\r\n\r\nnamespace MemberForms {\r\n  public partial class Form1 : Form {\r\n    const string Db = @"Data Source=.\\SQLEXPRESS;Initial Catalog=${db.name};Integrated Security=True";\r\n    public Form1() { InitializeComponent(); }\r\n    void Form1_Load(object sender, EventArgs e) { Refresh2(); }\r\n    void Refresh2() {\r\n      var table = new DataTable();\r\n      using (var a = new SqlDataAdapter("SELECT 번호, 이름 FROM 회원 ORDER BY 번호", Db)) a.Fill(table);\r\n      dgvMember.DataSource = table;\r\n      lblCount.Text = "회원 수: " + table.Rows.Count;\r\n    }\r\n    void btnAdd_Click(object sender, EventArgs e) {\r\n      if (txtName.Text.Trim() == "") { MessageBox.Show("이름을 입력하세요."); return; }\r\n      using (var c = new SqlConnection(Db)) { c.Open(); var cmd = new SqlCommand("INSERT INTO 회원 (이름) VALUES (@n)", c); cmd.Parameters.AddWithValue("@n", txtName.Text.Trim()); cmd.ExecuteNonQuery(); }\r\n      MessageBox.Show("${answerText}"); txtName.Text = ""; Refresh2();\r\n    }\r\n    void btnDelete_Click(object sender, EventArgs e) {\r\n      if (dgvMember.CurrentRow == null) { MessageBox.Show("삭제할 회원을 선택하세요."); return; }\r\n      if (MessageBox.Show("삭제하시겠습니까?", "확인", MessageBoxButtons.YesNo) != DialogResult.Yes) return;\r\n      using (var c = new SqlConnection(Db)) { c.Open(); var cmd = new SqlCommand("DELETE FROM 회원 WHERE 번호 = @n", c); cmd.Parameters.AddWithValue("@n", dgvMember.CurrentRow.Cells[0].Value); cmd.ExecuteNonQuery(); }\r\n      MessageBox.Show("삭제했습니다."); Refresh2();\r\n    }\r\n  }\r\n}\r\n`;
  const { local, verdict } = await solveCheckRegrade(t, { workspace, db, edit: root => {
    write(root, 'MemberForms/Form1.Designer.cs', '\uFEFF' + designer);
    write(root, 'MemberForms/Form1.cs', form('등록되었습니다.'));
  } });
  assert.equal(local.passed, true, steps(local.details[0]));
  assert.equal(local.runtime.isolation, 'job');
  assert.equal(verdict.status, 'verified', JSON.stringify(verdict.problems, null, 1));
  assert.equal(verdict.score, 10);

  // a student who shows the wrong message fails exactly that step
  const wrong = await solveCheckRegrade(t, { workspace, db, edit: root => {
    write(root, 'MemberForms/Form1.Designer.cs', '\uFEFF' + designer);
    write(root, 'MemberForms/Form1.cs', form('저장 완료'));
  } });
  assert.equal(wrong.local.passed, false);
  const failed = wrong.local.details[0].gui.steps.filter(s => !s.passed);
  assert.deepEqual(failed.map(s => [s.action, s.value]), [['message', '등록되었습니다']], steps(wrong.local.details[0]));
  assert.match(failed[0].message, /저장 완료/);
  await db.drop();
});


test('필수 폼 설정 저장·배포 및 소스 파일 보호, 중복 컨트롤 검증', async () => {
  const form = { className: 'Sample.Form1', controls: [{ name: 'btnSubmit', type: 'Button' }] };
  const item = { id: 'f', path: 'Form1.cs', content: 'namespace Sample { class Form1 : System.Windows.Forms.Form {} }', readOnly: false, guiForm: form };
  const problem = { id: 'p', title: '폼', files: [item], externalIde: { enabled: true, projectName: 'Sample', csharp: { projectType: 'windows-forms' } },
    tests: [gui('g', 'Sample.Form1', [['enabled', 'btnSubmit', 'true'], ['formOpen', 'Sample.Form1', 'true'], ['wait', '', '100'], ['messageTitle', '', '확인']])] };
  const workspace = workspaceWith(problem, { language: 'csharp' });
  assert.deepEqual(workspace.lessons[0].problems[0].files[0].guiForm, form);
  const { createDistribution, readDistribution } = require('../core/package-engine.cjs');
  const distributed = await createDistribution(workspace, 1);
  assert.deepEqual((await readDistribution(distributed.buffer)).workspace.lessons[0].problems[0].files[0].guiForm, form);
  assert.throws(() => workspaceWith({ ...problem, files: [{ ...item, allowStudentDelete: true }] }, { language: 'csharp' }), /삭제/);
  assert.throws(() => workspaceWith({ ...problem, files: [{ ...item, guiForm: { ...form, controls: [form.controls[0], form.controls[0]] } }] }, { language: 'csharp' }), /중복/);
  const session = newSession(profile, workspace, distribution), lesson = workspace.lessons[0], p = lesson.problems[0];
  const attempt = beginAttempt(session, p.id);
  const result = await judgeExternal({ workspace, lesson, problem: p, files: [], tests: p.tests, settings: { language: 'csharp' } });
  assert.equal(result.requiredControls, true);
  assert.equal(result.infrastructure, true);
  finishAttempt(session, p.id, attempt.id, result);
  assert.equal(session.progress[p.id].used, 0);
  assert.deepEqual((await readSubmission((await createSubmission(session)).buffer)).session.workspace.lessons[0].problems[0].files[0].guiForm, form);
});
test('추가 화면 동작 판정 및 중복 성공 로그가 앞선 오류를 덮지 않음', () => {
  const scenario = gui('g', 'F', [['enabled','b','true'], ['visible','b','false'], ['count','list','2'], ['messageTitle','','확인'], ['formOpen','F','true']]);
  const out = parseHarnessOutput([
    '@@CT\tstep\t0\tok\t', ...[1,2,3,4,5].map(i => '@@CT\tstep\t' + i + '\tok\t'),
    '@@CT\tvalue\t1\ttrue', '@@CT\tvalue\t2\tfalse', '@@CT\tvalue\t3\t2', '@@CT\tdialog\t3\t계속할까요?', '@@CT\tdialogTitle\t3\t확인',
    '@@CT\tvalue\t5\ttrue', '@@CT\tdone'
  ].join('\n'));
  assert.equal(evaluateScenario(scenario, out).passed, true);
  const bad = parseHarnessOutput('@@CT\tstep\t1\terror\tmissing\n@@CT\tstep\t1\tok\t\n');
  assert.equal(bad.steps.get(1).ok, false);
});
test('실제 WinForms 필수 컨트롤 누락·종류 불일치는 차감 없이 실패하고 올바른 컨트롤은 채점', { skip: process.platform !== 'win32', timeout: 180000 }, async t => {
  const vs = await require('../core/external-ide/ide-detect.cjs').detectVisualStudio({ framework: 'v4.7.2' });
  if (!vs.msbuild) { t.skip('MSBuild 없음'); return; }
  const base = 'using System; using System.Windows.Forms; namespace Sample { public class Form1 : Form { public Form1() { %CONTROL% } } static class Program { [STAThread] static void Main() { Application.Run(new Form1()); } } }';
  const required = { className: 'Sample.Form1', controls: [{ name: 'btnSubmit', type: 'Button' }] };
  const workspace = workspaceWith({ id:'p', title:'Sample', externalIde:{ enabled:true, projectName:'Sample', csharp:{projectType:'windows-forms',framework:'v4.7.2'} },
    files:[{id:'f',path:'Form1.cs',content:base.replace('%CONTROL%',''),readOnly:false,guiForm:required}],
    tests:[gui('g','Sample.Form1',[['enabled','btnSubmit','true']])] }, { language:'csharp' });
  const lesson=workspace.lessons[0], problem=lesson.problems[0], session=newSession(profile,workspace,distribution);
  for (const [code, expected] of [['',false], ['Controls.Add(new Label { Name = "btnSubmit" });',false], ['Controls.Add(new Button { Name = "btnSubmit" });',true]]) {
    session.codes.f=base.replace('%CONTROL%',code);
    const attempt=beginAttempt(session,problem.id);
    const files=gradingFiles({workspace,lesson,problem,sources:sources(session,problem),snapshot:null});
    const result=await judgeExternal({workspace,lesson,problem,files,tests:problem.tests,settings:{language:'csharp'},tools:{msbuild:vs.msbuild}});
    assert.equal(result.passed, expected, JSON.stringify(result));
    if (!expected) assert.equal(result.requiredControls,true,JSON.stringify(result));
    finishAttempt(session,problem.id,attempt.id,result);
    assert.equal(session.progress.p.used,expected?1:0);
  }
});

test('실제 WinForms 지연된 한글 상태 갱신은 클릭을 반복하지 않고 관측한다', { skip: process.platform !== 'win32', timeout: 180000 }, async t => {
  const vs = await require('../core/external-ide/ide-detect.cjs').detectVisualStudio({ framework: 'v4.7.2' });
  if (!vs.msbuild) { t.skip('MSBuild 없음'); return; }
  const code = `using System;
using System.Windows.Forms;
namespace Sample {
 public class Form1 : Form {
  int clicks;
  readonly Timer timer = new Timer { Interval = 300 };
  readonly Button button = new Button { Name = "btnSubmit", Text = "등록" };
  readonly Label label = new Label { Name = "lblStatus", Text = "대기", Top = 40 };
  public Form1() {
   AutoScaleMode = AutoScaleMode.Dpi;
   Controls.Add(button); Controls.Add(label);
   button.Click += (s,e) => { clicks++; timer.Start(); };
   timer.Tick += (s,e) => { timer.Stop(); label.Text = "완료 " + clicks; };
  }
 }
 static class Program { [STAThread] static void Main() { Application.Run(new Form1()); } }
}`;
  const workspace = workspaceWith({ id:'p', title:'Delayed', externalIde:{ enabled:true, projectName:'Sample', csharp:{projectType:'windows-forms',framework:'v4.7.2'} },
    files:[{id:'f',path:'Form1.cs',content:code,readOnly:false}], tests:[gui('g','Sample.Form1',[['click','btnSubmit'],['read','lblStatus','완료 1']])] }, { language:'csharp' });
  const lesson=workspace.lessons[0], problem=lesson.problems[0], session=newSession(profile,workspace,distribution);
  const files=gradingFiles({workspace,lesson,problem,sources:sources(session,problem),snapshot:null});
  const result=await judgeExternal({workspace,lesson,problem,files,tests:problem.tests,settings:{language:'csharp'},tools:{msbuild:vs.msbuild}});
  assert.equal(result.passed,true,JSON.stringify(result));
});

test('WinForms named controls remain gradeable after 100, 150 and 200 percent layout scaling', {skip:process.platform!=='win32',timeout:180_000}, async t=>{
  const vs=await require('../core/external-ide/ide-detect.cjs').detectVisualStudio({framework:'v4.7.2'});
  if (!vs.msbuild) return t.skip('MSBuild 없음');
  for (const scale of [100,150,200]) {
    const code=`using System;
using System.Drawing;
using System.Windows.Forms;
namespace Scaled {
 public class Form1:Form {
  public Form1() {
   AutoScaleMode=AutoScaleMode.None;
   ClientSize=new Size(250,140);
   var input=new TextBox {Name="inputName",Left=10,Top=10,Width=130};
   var button=new Button {Name="btnApply",Text="적용",Left=10,Top=40};
   var label=new Label {Name="lblResult",Text="대기",Left=10,Top=80,AutoSize=true};
   Controls.Add(input); Controls.Add(button); Controls.Add(label);
   button.Click+=(sender,e)=>{label.Text=input.Text;};
   float factor=${scale}.0f / 100.0f;
   Scale(new SizeF(factor,factor));
   label.Text=button.Width.ToString();
  }
 }
 static class Program { [STAThread] static void Main(){Application.Run(new Form1());} }
}`;
    const workspace=workspaceWith({id:'p',title:'Scaled',externalIde:{enabled:true,projectName:'Scaled',csharp:{projectType:'windows-forms',framework:'v4.7.2'}},
      files:[{id:'f',path:'Form1.cs',content:code,readOnly:false}],
      tests:[gui('g','Scaled.Form1',[['visible','inputName','true'],['enabled','btnApply','true'],['set','inputName','한글 입력'],['click','btnApply'],['read','lblResult','한글 입력']])]}, {language:'csharp'});
    const lesson=workspace.lessons[0],problem=lesson.problems[0];
    const result=await judgeExternal({workspace,lesson,problem,files:gradingFiles({workspace,lesson,problem,sources:problem.files,snapshot:null}),tests:problem.tests,settings:{language:'csharp'},tools:{msbuild:vs.msbuild}});
    assert.equal(result.passed,true,scale+'% '+JSON.stringify(result));
  }
});

test('Phase 5 real LocalDB WinForms: simultaneous student grading, submission and teacher regrade with independent session databases', {skip:process.platform!=='win32'||process.env.CLASSTIME_DB_TEST_ENGINE!=='mssql',timeout:900_000}, async t=>{
  const {createDbClient}=require('../core/db/connection.cjs');
  const {inspectSchema}=require('../core/db/provision.cjs');
  const {SESSION_DB}=require('../core/db/grading-session.cjs');
  const {createDbService}=require('../electron/db-ipc.cjs');
  const server=process.env.CLASSTIME_DB_TEST_MSSQL_SERVER;
  assert.ok(server && /^\(localdb\)\\ClassTimePhase5$/i.test(server),'Dedicated disposable LocalDB instance required');
  const guiServer=process.env.CLASSTIME_DB_TEST_GUI_SERVER;
  assert.ok(guiServer && /^np:\\\\.\\pipe\\LOCALDB#[a-z0-9]+\\tsql\\query$/i.test(guiServer),'Disposable LocalDB pipe required');
  const client=require('./helpers/db-integration-client.cjs').createIntegrationClient({connections:{mssql:{server,integrated:true}}});
  const schema='CREATE TABLE Entries (Id INT IDENTITY(1,1) PRIMARY KEY, Name NVARCHAR(40) NOT NULL)';
  const inspected=await inspectSchema(client,{engine:'mssql',schema});
  assert.equal(inspected.ok,true,JSON.stringify(inspected));
  require('../scripts/build-sandbox.cjs').buildSandbox();
  // Distinguish a stale pipe, host SQL provider failure and native Job/desktop
  // connection failure before building and grading four student projects.
  const { spawnSync } = require('node:child_process');
  const { runInSandbox } = require('../core/windows-sandbox.cjs');
  const probeDir = temp(t, 'ct-localdb-probe-');
  const source = path.join(probeDir, 'Probe.cs'), exe = path.join(probeDir, 'Probe.exe');
  fs.writeFileSync(source, `using System;
using System.Data.SqlClient;
using System.IO.Pipes;
class Probe {
 static int Main(string[] args) {
  string endpoint=args[0];
  try {
   using(var c=new SqlConnection("Data Source="+endpoint+";Initial Catalog=master;Integrated Security=True;Pooling=False;Connect Timeout=5")){
    c.Open();using(var cmd=new SqlCommand("SELECT 1",c)){if(Convert.ToInt32(cmd.ExecuteScalar())!=1)return 2;}
   }
   Console.WriteLine("SQL probe passed");return 0;
  } catch(SqlException ex) {
   Console.WriteLine("SQL probe failed: number="+ex.Number+" state="+ex.State+" "+ex.Message);
   try { using(var p=new NamedPipeClientStream(".",endpoint.Substring(endpoint.IndexOf("LOCALDB#",StringComparison.OrdinalIgnoreCase)),PipeDirection.InOut)){p.Connect(1000);Console.WriteLine("Raw named pipe reachable");} }
   catch(Exception pipeError){Console.WriteLine("Raw named pipe failed: "+pipeError.GetType().Name+" "+pipeError.Message);}
   return 1;
  }
 }
}`, 'utf8');
  const csc=path.join(process.env.SystemRoot||'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  const built=spawnSync(csc,['/nologo','/target:exe','/r:System.Data.dll','/out:'+exe,source],{windowsHide:true,encoding:'utf8',timeout:30000});
  assert.equal(built.status,0,built.error?.message||built.stderr||built.stdout);
  const hostProbe=spawnSync(exe,[guiServer],{windowsHide:true,encoding:'utf8',timeout:15000});
  assert.equal(hostProbe.status,0,'Trusted host LocalDB probe: '+(hostProbe.error?.message||hostProbe.stdout||hostProbe.stderr));
  const sandboxProbe=await runInSandbox({binary:exe,args:[guiServer],cwd:probeDir,input:'',limit:15000,roots:[],language:'native',isolation:'job',desktop:true,helper,memoryMb:768});
  assert.equal(sandboxProbe.exitCode,0,'Native Job + private desktop LocalDB probe: '+JSON.stringify(sandboxProbe));
  assert.equal(sandboxProbe.isolation,'job');
  assert.equal(sandboxProbe.isolationConfirmed,true);
  console.log('[LocalDB WinForms] trusted host and native Job/desktop SQL probes passed');
  // Reproduce the actual build -> Job-only runtime transition, not just
  // a host-built executable. Windows may inherit the image's Low IL label.
  const lowOutput=path.join(probeDir,'low-output');
  fs.mkdirSync(lowOutput);
  const lowExe=path.join(lowOutput,'LowProbe.exe');
  const lowBuilt=await runInSandbox({binary:csc,args:['/nologo','/target:exe','/r:System.Data.dll','/out:'+lowExe,source],
    cwd:probeDir,input:'',limit:30000,roots:[path.dirname(csc)],language:'native',isolation:'lowintegrity',helper,memoryMb:768});
  assert.equal(lowBuilt.exitCode,0,'Low Integrity compiler probe: '+JSON.stringify(lowBuilt));
  assert.equal(lowBuilt.isolation,'lowintegrity');
  const staged=await require('../core/external-ide/job-runtime.cjs').stageJobRuntime(lowOutput,{binary:lowExe,exe:lowExe});
  t.after(()=>fs.rmSync(staged.directory,{recursive:true,force:true}));
  const restored=await runInSandbox({binary:staged.launch.binary,args:[guiServer],cwd:probeDir,input:'',limit:15000,
    roots:staged.launch.roots,language:'native',isolation:'job',desktop:true,helper,memoryMb:768});
  assert.equal(restored.exitCode,0,'Staged Job-only SQL probe: '+JSON.stringify(restored));
  assert.equal(restored.isolation,'job');
  assert.equal(restored.isolationConfirmed,true);
  console.log('[LocalDB WinForms] Low Integrity compiler -> staged Job-only SQL probe passed');

  const service=createDbService({userData:temp(t,'ct-phase5-gui-session-'),client,dialog:{showMessageBox:async()=>assert.fail('isolated grading must not request named DB replacement')}});
  const code=`using System;
using System.Data.SqlClient;
using System.Windows.Forms;
namespace SessionForms {
 public class Form1:Form {
  readonly TextBox input=new TextBox { Name="txtName" };
  readonly Button add=new Button { Name="btnAdd",Text="등록",Top=35 };
  readonly Label status=new Label { Name="lblCount",Top=75,AutoSize=true };
  const string Db=@"Data Source=${guiServer};Initial Catalog=${SESSION_DB};Integrated Security=True;Pooling=False;Connect Timeout=5";
  public Form1(){
   Controls.Add(input);Controls.Add(add);Controls.Add(status);
   Load+=(s,e)=>RefreshCount();
   add.Click+=(s,e)=>{
    using(var c=new SqlConnection(Db)){c.Open();using(var cmd=new SqlCommand("INSERT INTO Entries(Name) VALUES (@name)",c)){cmd.Parameters.AddWithValue("@name",input.Text);cmd.ExecuteNonQuery();}}
    RefreshCount();
   };
  }
  void RefreshCount(){using(var c=new SqlConnection(Db)){c.Open();using(var cmd=new SqlCommand("SELECT COUNT(*) FROM Entries",c)){status.Text="회원 수: "+cmd.ExecuteScalar();}}}
 }
 static class Program {[STAThread]static void Main(){Application.Run(new Form1());}}
}`;
  const workspace=workspaceWith({id:'p-session',title:'독립 DB GUI',settings:{language:'csharp'},externalIde:{enabled:true,projectName:'SessionForms',csharp:{projectType:'windows-forms',framework:'v4.7.2'},database:{engine:'mssql',name:SESSION_DB,schema,structure:inspected.structure,data:{Entries:[[null,'기존회원']]}}},
    files:[{id:'f-session',path:'Form1.cs',content:code,readOnly:false,guiForm:{className:'SessionForms.Form1',controls:[{name:'btnAdd',type:'Button'}]}}],
    tests:[gui('g','SessionForms.Form1',[['read','lblCount','회원 수: 1'],['set','txtName','새회원'],['click','btnAdd'],['read','lblCount','회원 수: 2']],{database:{query:'SELECT Name FROM Entries ORDER BY Id',expected:'기존회원\n새회원'}})]},{language:'csharp'});
  const seen=new Set();
  const db={service:{forProblem(definition){
    const facade=service.forProblem(definition);
    return {...facade,withGradingLease:(task,opts)=>facade.withGradingLease(leased=>{assert.ok(leased.sessionDatabaseName);assert.ok(!seen.has(leased.sessionDatabaseName));seen.add(leased.sessionDatabaseName);return task(leased);},opts)};
  }}};
  const results=await Promise.allSettled(['student-A','student-B'].map((id,i)=>solveCheckRegrade(t,{workspace,db,studentProfile:{...profile,id,number:String(i+1)},edit:()=>{}})));
  for(const outcome of results){
    assert.equal(outcome.status,'fulfilled',String(outcome.reason?.stack||outcome.reason));
    const {local,verdict}=outcome.value;
    assert.equal(local.passed,true,JSON.stringify(local));
    assert.equal(local.runtime.databaseMode,'session');
    assert.equal(verdict.status,'verified',JSON.stringify(verdict.problems));
    assert.equal(verdict.score,10);
  }
  assert.equal(seen.size,4);
  const {databaseExists}=require('../core/db/provision.cjs');
  for(const name of seen)assert.equal(await databaseExists(client,'mssql',name),false);
  assert.deepEqual(await service.recoveryRecords(),[]);
  assert.ok(workspace.lessons[0].problems[0].files[0].content.includes(SESSION_DB));
});

test('Phase 5 real MySQL Swing: concurrent JDBC GUI grading and submission regrade on Xvfb', {skip:process.platform!=='linux'||process.env.CLASSTIME_DB_TEST_ENGINE!=='mysql'||process.env.CLASSTIME_PHASE5_SWING_TEST!=='1',timeout:900_000}, async t=>{
  // Trusted test fixture only: Linux/Xvfb is not a supported isolated production runtime.
  const {createDbClient}=require('../core/db/connection.cjs');
  const {inspectSchema,databaseExists}=require('../core/db/provision.cjs');
  const {SESSION_DB}=require('../core/db/grading-session.cjs');
  const {createDbService}=require('../electron/db-ipc.cjs');
  assert.ok(JDK,'JDK required');
  assert.ok(process.env.DISPLAY,'Xvfb required');
  const connector=process.env.CLASSTIME_TEST_MYSQL_JAR;
  assert.ok(connector&&fs.existsSync(connector),'Pinned JDBC test artifact required');
  const password=process.env.CLASSTIME_DB_TEST_PASSWORD;
  assert.equal(password,'classtime-ci-disposable','Disposable CI MySQL required');
  const port=Number(process.env.CLASSTIME_DB_TEST_PORT||3306);
  assert.ok(Number.isInteger(port)&&port>0&&port<=65535);
  const client=require('./helpers/db-integration-client.cjs').createIntegrationClient({platform:'win32',locateMysql:async()=>process.env.CLASSTIME_DB_TEST_MYSQL_CLIENT||'mysql',connections:{mysql:{host:'127.0.0.1',port,user:'root',password}}});
  const schema='CREATE TABLE Entries (Id INT AUTO_INCREMENT PRIMARY KEY, Name VARCHAR(40) NOT NULL)';
  const inspected=await inspectSchema(client,{engine:'mysql',schema});
  assert.equal(inspected.ok,true,JSON.stringify(inspected));
  const service=createDbService({userData:temp(t,'ct-phase5-swing-session-'),client,dialog:{showMessageBox:async()=>assert.fail('isolated database grading must not request named DB replacement')}});
  const code=`import javax.swing.*;
import java.sql.*;
public class EntryFrame extends JFrame {
  JTextField txtName=new JTextField(12);
  JButton btnAdd=new JButton("등록");
  JLabel lblCount=new JLabel();
  Connection open() throws SQLException {
    return DriverManager.getConnection("jdbc:mysql://127.0.0.1:${port}/${SESSION_DB}?useSSL=false&allowPublicKeyRetrieval=true&characterEncoding=UTF-8","root","${password}");
  }
  public EntryFrame() throws SQLException {
    JPanel panel=new JPanel();
    panel.add(txtName);panel.add(btnAdd);panel.add(lblCount);add(panel);pack();
    refreshCount();
    btnAdd.addActionListener(e->{
      try(Connection c=open();PreparedStatement p=c.prepareStatement("INSERT INTO Entries(Name) VALUES (?)")){
        p.setString(1,txtName.getText());p.executeUpdate();refreshCount();
      }catch(SQLException ex){throw new RuntimeException(ex);}
    });
  }
  void refreshCount() throws SQLException {
    try(Connection c=open();Statement s=c.createStatement();ResultSet r=s.executeQuery("SELECT COUNT(*) FROM Entries")){
      r.next();lblCount.setText("회원 수: "+r.getInt(1));
    }
  }
}`;
  const libraries=[{id:'mysqlj',name:'mysql-connector-j-8.4.0.jar',data:fs.readFileSync(connector).toString('base64'),purpose:'classpath'}];
  const workspace=workspaceWith({id:'p-session-java',title:'독립 DB GUI',libraryIds:['mysqlj'],
    externalIde:{enabled:true,projectName:'EntrySwing',java:{projectType:'swing',compliance:12},database:{engine:'mysql',name:SESSION_DB,schema,structure:inspected.structure,data:{Entries:[[null,'기존회원']]}}},
    files:[{id:'f-swing',path:'EntryFrame.java',content:code,readOnly:false}],
    tests:[gui('g','EntryFrame',[['read','lblCount','회원 수: 1'],['set','txtName','새회원'],['click','btnAdd'],['read','lblCount','회원 수: 2']],{database:{query:'SELECT Name FROM Entries ORDER BY Id',expected:'기존회원\n새회원'}})]},{libraries});
  const seen=new Set();
  const db={service:{forProblem(definition){
    const facade=service.forProblem(definition);
    return {...facade,withGradingLease:(task,opts)=>facade.withGradingLease(leased=>{assert.ok(leased.sessionDatabaseName);assert.ok(!seen.has(leased.sessionDatabaseName));seen.add(leased.sessionDatabaseName);return task(leased);},opts)};
  }}};
  const outcomes=await Promise.allSettled(['student-A','student-B'].map((id,i)=>solveCheckRegrade(t,{workspace,db,studentProfile:{...profile,id,number:String(i+1)},runtimeTools:{jdk:JDK,requireIsolation:false},edit:()=>{}})));
  for(const outcome of outcomes){
    assert.equal(outcome.status,'fulfilled',String(outcome.reason?.stack||outcome.reason));
    const {local,verdict}=outcome.value;
    assert.equal(local.passed,true,JSON.stringify(local));
    assert.equal(local.runtime.databaseMode,'session');
    assert.equal(local.runtime.dependencies.length,1);
    assert.equal(verdict.status,'verified',JSON.stringify(verdict.problems));
    assert.equal(verdict.score,10);
  }
  assert.equal(seen.size,4);
  for(const name of seen)assert.equal(await databaseExists(client,'mysql',name),false);
  assert.deepEqual(await service.recoveryRecords(),[]);
  assert.ok(workspace.lessons[0].problems[0].files[0].content.includes(SESSION_DB));
});
