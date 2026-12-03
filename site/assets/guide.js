// Guide pages: highlight the current section in the TOC and show a back-to-top button.
const links = [...document.querySelectorAll('.guide-toc a[href^="#"]')];
const sections = links.map(a => document.getElementById(a.hash.slice(1))).filter(Boolean);
const toTop = document.querySelector('.to-top');
let frame = 0;
function update() {
  frame = 0;
  const line = innerHeight * 0.28;
  let current = sections[0];
  for (const section of sections) if (section.getBoundingClientRect().top <= line) current = section;
  links.forEach(a => {
    const active = a.hash === `#${current?.id}`;
    a.classList.toggle('active', active);
    if (active) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current');
  });
  toTop?.classList.toggle('show', scrollY > 900);
}
addEventListener('scroll', () => { if (!frame) frame = requestAnimationFrame(update); }, { passive: true });
update();
