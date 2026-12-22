// ClassTime site — 상단 로그인·회원가입·계정 메뉴.
// 홈페이지와 계정 페이지를 합친 ClassTime 웹사이트(scripts/build-web-site.cjs)에서는 같은 사이트의
// /account/ 계정 모듈을 불러 로그인 상태를 보여 준다. 계정 페이지가 없는 곳(GitHub Pages 사본,
// 로컬 미리보기)에서는 ClassTime 웹사이트의 로그인·회원가입 링크만 보인다.
const WEBSITE = 'https://account-dev.class-time.app/';
const slot = document.querySelector('[data-site-account]');

function links(root) {
  const login = document.createElement('a');
  login.className = 'sa-link';
  login.href = `${root}login/`;
  login.textContent = '로그인';
  const signup = document.createElement('a');
  signup.className = 'sa-btn';
  signup.href = `${root}signup/`;
  signup.textContent = '회원가입';
  slot.replaceChildren(login, signup);
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
}

async function mount() {
  const sameSite = location.protocol.startsWith('http') && !location.hostname.endsWith('github.io');
  const root = sameSite ? new URL('/account/', location.href).href : `${WEBSITE}account/`;
  if (!sameSite) { links(root); return; }
  // Same site: hold an empty spot until the session is read, so signed-in visitors never see
  // the sign-in buttons flash first. The account module paints the final state.
  const pending = document.createElement('span');
  pending.className = 'sa-pending';
  pending.setAttribute('aria-hidden', 'true');
  slot.replaceChildren(pending);
  let css = null;
  try {
    // config.js first: a host without the account pages (the GitHub Pages copy on its custom domain, a local
    // preview) fails here, before a stylesheet that would only 404 is added to the page.
    await loadScript(`${root}assets/config.js`);
    css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = `${root}assets/site-account.css`;
    document.head.append(css);
    const { mountSiteAccount } = await import(`${root}assets/js/site-account.mjs`);
    await mountSiteAccount(slot);
  } catch {
    // No account pages here: keep the plain links to the ClassTime website.
    css?.remove();
    links(`${WEBSITE}account/`);
  }
}

if (slot) void mount();
