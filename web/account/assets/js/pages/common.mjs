// 모든 계정 페이지 공통 시작: 설정 해석 → 모드 표시 → 인증 어댑터 준비.

import { resolveConfig } from '../config.mjs';
import { createAuth } from '../auth-client.mjs';
import { messageFor } from '../errors.mjs';
import { $, $$ } from '../ui.mjs';

const SITE_ROOT = new URL('../../../', import.meta.url).href;

export function readConfig() {
  return resolveConfig(globalThis.CLASSTIME_ACCOUNT_CONFIG, { siteRoot: SITE_ROOT });
}

function renderModeBanner(config) {
  const banner = $('[data-mode-banner]');
  if (!banner) return;
  if (config.mode === 'mock') {
    banner.hidden = false;
    banner.innerHTML = '<strong>미리보기(Mock) 모드</strong> 실제 계정을 만들거나 메일을 보내지 않습니다. 화면과 흐름 확인용입니다.';
  } else {
    banner.hidden = true;
  }
}

function renderLinks(config) {
  for (const link of $$('[data-link="download"]')) link.href = config.downloadUrl;
  for (const link of $$('[data-link="home"]')) link.href = config.homeUrl;
}

function showPageError(message) {
  for (const view of $$('[data-view]')) view.hidden = true;
  const box = $('[data-page-error]');
  if (!box) return;
  $('[data-page-error-text]', box).textContent = message;
  box.hidden = false;
  const heading = $('h1, h2', box);
  heading?.setAttribute('tabindex', '-1');
  heading?.focus();
}

/**
 * @returns {Promise<null | { config: ReturnType<typeof resolveConfig>, auth: any }>}
 */
export async function startPage() {
  const config = readConfig();
  renderModeBanner(config);
  renderLinks(config);
  if (config.mode === 'invalid') {
    showPageError(`${messageFor('config_error')} (${config.problems.join(' ')})`);
    return null;
  }
  const created = await createAuth(config);
  if (!created.ok) {
    showPageError(messageFor(created.error.code));
    return null;
  }
  return { config, auth: created.auth };
}
