// 상단 계정 메뉴: ClassTime 웹사이트의 모든 페이지(홈페이지와 계정 페이지) 머리글에 붙는다.
// 로그아웃 상태: [로그인] [회원가입]. 로그인 상태: 이름 버튼 → 마우스를 올리거나 누르면
// 간단한 계정 정보(이름·이메일·역할)와 계정 관리, 고객지원, 로그아웃 메뉴가 열린다.
// 토큰은 auth-client 어댑터 안에만 있고 이 모듈은 이메일·이름·역할만 다룬다.
import { resolveConfig } from './config.mjs';
import { createAuth } from './auth-client.mjs';
import { createAccountApi } from './account-api.mjs';
import { maskEmail } from './validate.mjs';

/** 계정 페이지 루트(/account/). 이 파일 위치에서 계산하므로 어느 페이지에서 불러도 같다. */
export const ACCOUNT_ROOT = new URL('../../', import.meta.url).href;
const ROLE_LABELS = Object.freeze({ admin: '운영자', teacher: '교사', student: '학생' });

/** 가장 높은 역할 하나의 표시 이름. 역할이 없으면 빈 문자열. */
export function roleLabel(roles) {
  const list = Array.isArray(roles) ? roles : [];
  for (const role of ['admin', 'teacher', 'student']) if (list.includes(role)) return ROLE_LABELS[role];
  return '';
}

/** 메뉴에 쓸 이름: 프로필 표시 이름, 없으면 이메일 앞부분. */
export function displayNameFor(me, email) {
  const name = typeof me?.displayName === 'string' ? me.displayName.trim() : '';
  if (name) return name;
  return String(email || '').split('@')[0] || '내 계정';
}

function node(doc, tag, cls, text) {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

function link(doc, href, cls, text) {
  const a = node(doc, 'a', cls, text);
  a.href = href;
  return a;
}

/** 로그인 상태를 읽는 동안: 자리만 잡아 둔다(로그인·회원가입 버튼이 잠깐 보였다 사라지는 깜빡임 방지). */
export function renderPending(slot, doc) {
  slot.dataset.state = 'pending';
  slot.setAttribute('aria-busy', 'true');
  const placeholder = node(doc, 'span', 'sa-pending');
  placeholder.setAttribute('aria-hidden', 'true');
  slot.replaceChildren(placeholder);
}

function renderSignedOut(slot, doc) {
  slot.dataset.state = 'signed-out';
  slot.removeAttribute('aria-busy');
  slot.replaceChildren(
    link(doc, `${ACCOUNT_ROOT}login/`, 'sa-link', '로그인'),
    link(doc, `${ACCOUNT_ROOT}signup/`, 'sa-btn', '회원가입'),
  );
}

function renderSignedIn(slot, doc, { name, email, role, onSignOut }) {
  slot.dataset.state = 'signed-in';
  slot.removeAttribute('aria-busy');
  const wrap = node(doc, 'div', 'sa-account');
  const chip = node(doc, 'button', 'sa-chip');
  chip.type = 'button';
  chip.setAttribute('aria-haspopup', 'true');
  chip.setAttribute('aria-expanded', 'false');
  const menuId = `sa-menu-${Math.random().toString(36).slice(2, 8)}`;
  chip.setAttribute('aria-controls', menuId);
  chip.append(node(doc, 'span', 'sa-avatar', name.slice(0, 1).toUpperCase()), node(doc, 'span', 'sa-name', name));
  chip.title = '계정 메뉴';

  const menu = node(doc, 'div', 'sa-menu');
  menu.id = menuId;
  const info = node(doc, 'div', 'sa-info');
  info.append(node(doc, 'strong', 'sa-info-name', name), node(doc, 'span', 'sa-info-email', maskEmail(email)));
  if (role) info.append(node(doc, 'span', 'sa-role', role));
  const signOut = node(doc, 'button', 'sa-item sa-signout', '로그아웃');
  signOut.type = 'button';
  signOut.addEventListener('click', async () => {
    signOut.disabled = true;
    await onSignOut();
  });
  menu.append(
    info,
    link(doc, `${ACCOUNT_ROOT}profile/`, 'sa-item', '계정 관리'),
    link(doc, `${ACCOUNT_ROOT}support/`, 'sa-item', '고객지원'),
    signOut,
  );

  const setOpen = open => {
    wrap.classList.toggle('open', open);
    chip.setAttribute('aria-expanded', String(open));
  };
  chip.addEventListener('click', () => setOpen(!wrap.classList.contains('open')));
  wrap.addEventListener('mouseenter', () => setOpen(true));
  wrap.addEventListener('mouseleave', () => setOpen(false));
  wrap.addEventListener('keydown', event => {
    if (event.key === 'Escape') { setOpen(false); chip.focus(); }
  });
  wrap.addEventListener('focusout', event => { if (!wrap.contains(event.relatedTarget)) setOpen(false); });
  wrap.append(chip, menu);
  slot.replaceChildren(wrap);
}

/** 상단 메뉴를 다시 그려야 하는지 가르는 값: 로그인 여부와 이메일. */
export function sessionKey(info) {
  return info?.signedIn ? `in:${String(info.email || '').toLowerCase()}` : 'out';
}

/**
 * 머리글의 [data-site-account] 자리에 계정 메뉴를 그린다.
 * @param {Element} slot
 */
export async function mountSiteAccount(slot, { doc = globalThis.document, raw = globalThis.CLASSTIME_ACCOUNT_CONFIG, auth: given = null, config: givenConfig = null } = {}) {
  if (!slot) return null;
  renderPending(slot, doc);
  // 계정 페이지는 이미 만든 인증 어댑터를 넘긴다(한 페이지에 클라이언트를 둘 만들지 않음).
  const config = givenConfig || resolveConfig(raw, { siteRoot: ACCOUNT_ROOT });
  if (config.mode === 'invalid') { renderSignedOut(slot, doc); return null; }
  let auth = given;
  if (!auth) {
    const created = await createAuth(config);
    if (!created.ok) { renderSignedOut(slot, doc); return null; }
    auth = created.auth;
  }
  const api = createAccountApi({ auth, config });

  const paint = async info => {
    if (!info?.signedIn) { renderSignedOut(slot, doc); return; }
    const me = await api.getMe().catch(() => null);
    const data = me?.ok ? me.data : null;
    renderSignedIn(slot, doc, {
      name: displayNameFor(data, info.email),
      email: info.email,
      role: roleLabel(data?.roles),
      onSignOut: async () => {
        await auth.signOut();
        renderSignedOut(slot, doc);
        // 계정 페이지에 있었다면 로그인 화면으로 돌아가게 새로 고친다.
        if (globalThis.location?.href?.startsWith(ACCOUNT_ROOT)) globalThis.location.reload();
      },
    });
  };
  // 같은 계정의 토큰 갱신(TOKEN_REFRESHED)·첫 세션 알림(INITIAL_SESSION)마다 다시 그리면 열린 메뉴가 닫히고
  // /v1/me를 또 부른다. 로그인 여부나 이메일이 바뀔 때만 다시 그린다.
  const first = await auth.getSessionInfo();
  let shown = sessionKey(first);
  await paint(first);
  auth.onSessionChange?.(info => {
    const key = sessionKey(info);
    if (key === shown) return;
    shown = key;
    void paint(info);
  });
  return auth;
}
