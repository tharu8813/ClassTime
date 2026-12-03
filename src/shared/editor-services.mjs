import { registerJavaCompletion } from '../java-completion.mjs';
import { registerLanguageAssist } from '../language-assist.mjs';
import { setupCSharpCompletion } from '../csharp-completion.mjs';
import { setupJavaLsp } from '../java-lsp.mjs';

export function setupEditorServices(monaco, api) {
  registerLanguageAssist(monaco);
  const javaLsp = setupJavaLsp(monaco, api);
  registerJavaCompletion(monaco, () => !javaLsp.isActive());
  const csharpLsp = setupCSharpCompletion(monaco, api);
  return { javaLsp, csharpLsp };
}
