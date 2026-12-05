// Shared by teacher UI, Clio authoring and publication checks.
export const CONTROL_TYPES = Object.freeze(['Button','TextBox','RichTextBox','MaskedTextBox','Label','LinkLabel','ComboBox','ListBox','CheckedListBox','CheckBox','RadioButton','NumericUpDown','DateTimePicker','DataGridView','ListView','TreeView','PictureBox','Panel','GroupBox','TabControl','TabPage','ProgressBar','TrackBar','MenuStrip','ToolStrip','ToolStripMenuItem','ToolStripButton','StatusStrip']);
export const CONTROL_ID = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;
export const needsControl = action => !['message','messageTitle','answer','wait','close','formOpen'].includes(action);
export const isCsharpGui = (problem, language) => language === 'csharp' && problem.externalIde?.enabled && problem.externalIde.csharp?.projectType !== 'console';
export function inferredForm(file) {
  if (file.allowStudentDelete || file.allowStudentRename || !/\.cs$/i.test(file.path) || /\.Designer\.cs$/i.test(file.path)) return '';
  if (file.guiForm) return file.guiForm.className;
  const source = file.content || '';
  const found = /\bclass\s+([\p{L}_][\p{L}\p{N}_]*)\s*:\s*(?:System\.Windows\.Forms\.)?Form\b/u.exec(source);
  if (!found) return '';
  const ns = /\bnamespace\s+([\p{L}\p{N}_.]+)\s*[;{]/u.exec(source)?.[1];
  return ns ? ns + '.' + found[1] : found[1];
}
export function guiForms(problem) {
  return (problem?.files || []).map(file => ({ file, className: inferredForm(file), controls: file.guiForm?.controls || [] })).filter(f => f.className);
}
export function findGuiForm(problem, name) {
  const forms = guiForms(problem);
  const exact = forms.filter(f => f.className === name);
  if (exact.length === 1) return exact[0];
  if (exact.length || !name || name.includes('.')) return null;
  const short = forms.filter(f => f.className.split('.').pop() === name);
  return short.length === 1 ? short[0] : null;
}
// Inspect only the selected form and matching designer, including teacher reference code.
// A name prefix or a test action is never evidence of the control's type.
export function controlCandidates(problem, form) {
  const stem = form.file.path.replace(/\.cs$/i,'').toLowerCase();
  const related = problem.files.filter(f => [stem+'.cs',stem+'.designer.cs'].includes(f.path.toLowerCase()));
  const detected = new Map();
  const field = /\b(?:System\.Windows\.Forms\.)?([\p{L}_][\p{L}\p{N}_]*)\s+([\p{L}_$][\p{L}\p{N}_$]*)\s*(?=[;=,])/gu;
  const assignment = /\b(?:this\.)?([\p{L}_$][\p{L}\p{N}_$]*)\s*=\s*new\s+(?:System\.Windows\.Forms\.)?([\p{L}_][\p{L}\p{N}_]*)\s*\(/gu;
  for (const f of related) for (const code of [f.content, problem.referenceCode?.[f.id]]) {
    if (typeof code !== 'string') continue;
    const source = code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,'');
    const named = new Map([...source.matchAll(/\b(?:this\.)?([\p{L}_$][\p{L}\p{N}_$]*)\.Name\s*=\s*"([^"]*)"/gu)].map(m=>[m[1],m[2]]));
    const add = (variable,type) => {
      if (!CONTROL_TYPES.includes(type)) return;
      const name = named.has(variable) ? named.get(variable) : variable;
      if (!CONTROL_ID.test(name)) return;
      if (!detected.has(name)) detected.set(name,new Set());
      detected.get(name).add(type);
    };
    for (const m of source.matchAll(field)) add(m[2],m[1]);
    for (const m of source.matchAll(assignment)) add(m[1],m[2]);
  }
  return new Map([...detected].filter(([,types])=>types.size===1).map(([name,types])=>[name,[...types][0]]));
}
export function missingControls(problem, form) {
  const registered = new Set(form.controls.map(c=>c.name)), names = new Set();
  for (const t of problem.tests || []) {
    if (t.type !== 'gui' || findGuiForm(problem,t.form)?.file !== form.file) continue;
    for (const s of t.steps || []) if (needsControl(s.action) && s.target && !registered.has(s.target)) names.add(s.target);
  }
  const candidates = controlCandidates(problem,form);
  return [...names].map(name=>({name,type:candidates.get(name)||''}));
}
export function guiRegistrationIssues(problem) {
  const errors = [];
  for (const t of problem.tests || []) {
    if (t.type !== 'gui') continue;
    const form = findGuiForm(problem,t.form);
    if (!form) { errors.push('보호된 폼 클래스를 선택하세요: '+(t.form||'(미선택)')); continue; }
    for (const s of t.steps || []) {
      if (needsControl(s.action) && !form.controls.some(c=>c.name===s.target)) errors.push(form.className+' · 미등록 컨트롤: '+(s.target||'(미선택)'));
      if (s.action==='formOpen' && !findGuiForm(problem,s.target)) errors.push('열림 확인 대상 폼 미등록: '+(s.target||'(미선택)'));
    }
  }
  return [...new Set(errors)];
}
// AI changes are atomic; unresolved references require explicit guiForm metadata.
export function registerScenarioControls(problem) {
  for (const t of problem.tests || []) {
    if (t.type !== 'gui') continue;
    const form = findGuiForm(problem,t.form);
    if (!form) continue;
    t.form = form.className;
    for (const s of t.steps || []) if (s.action==='formOpen') {
      const other = findGuiForm(problem,s.target);
      if (other) s.target=other.className;
    }
  }
  for (const form of guiForms(problem)) {
    if (!(problem.tests||[]).some(t=>t.type==='gui' && findGuiForm(problem,t.form)?.file===form.file)) continue;
    const known = missingControls(problem,form).filter(c=>c.type && CONTROL_ID.test(c.name));
    if (known.length || !form.file.guiForm) form.file.guiForm={className:form.className,controls:[...form.controls,...known]};
  }
  const issues = guiRegistrationIssues(problem);
  if (issues.length) throw new Error('C# 화면 테스트의 필수 폼/컨트롤을 files[].guiForm={className,controls:[{name,type}]}에 함께 등록하세요. 정확한 컨트롤 종류를 확인하세요. '+issues.join('; '));
}
