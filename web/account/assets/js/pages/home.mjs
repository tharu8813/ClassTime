// 계정 홈. Mock 모드에서는 메일 링크 처리 화면을 미리 볼 수 있는 예시 링크를 보여 준다.

import { startPage } from './common.mjs';
import { $ } from '../ui.mjs';

async function main() {
  const page = await startPage();
  if (!page) return;
  $('[data-mock-links]').hidden = page.config.mode !== 'mock';
  $('[data-teacher-preview]').hidden = page.config.mode !== 'mock';
}

main();
