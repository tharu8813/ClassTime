// Advisory lexical check; javac remains authoritative for Unicode escapes and full Java syntax.
export function javaFileWarnings(file) {
  if (!file.path.endsWith('.java')) return [];
  const source = String(file.content || ''), warnings = [];
  const clean = source.replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*|"""[\s\S]*?(?:"""|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
    value => value.replace(/[^\r\n]/g, ' '));
  const tokens = [...clean.matchAll(/[\p{L}\p{Nl}\p{Sc}_$][\p{L}\p{Nl}\p{N}\p{Mn}\p{Mc}\p{Pc}\p{Sc}$]*|[{};.]/gu)];
  let depth = 0, isPublic = false;
  for (let i = 0; i < tokens.length; i++) {
    const word = tokens[i][0];
    if (word === '{') { depth++; continue; }
    if (word === '}') { depth--; continue; }
    if (depth !== 0) continue;
    if (word === ';') isPublic = false;
    else if (word === 'public') isPublic = true;
    else if (['class', 'interface', 'enum', 'record'].includes(word) && tokens[i - 1]?.[0] !== '.') {
      const name = tokens[i + 1]?.[0];
      if (isPublic && name && `${name}.java` !== file.path.split('/').at(-1)) {
        warnings.push({ lineNumber: clean.slice(0, tokens[i].index).split('\n').length,
          message: `public ${word} ${name} 선언은 ${name}.java 파일에 작성하세요. 현재 파일: ${file.path}` });
      }
      isPublic = false;
    }
  }
  return warnings;
}
