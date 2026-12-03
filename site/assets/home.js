// Scroll reveal (staggered within each parent)
const reveals = document.querySelectorAll('.reveal');
if ('IntersectionObserver' in window) {
  const groups = new Map();
  reveals.forEach(el => {
    const siblings = groups.get(el.parentElement) || [];
    el.style.setProperty('--d', `${Math.min(siblings.length, 5) * 70}ms`);
    siblings.push(el);
    groups.set(el.parentElement, siblings);
  });
  const io = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('in');
      io.unobserve(entry.target);
    });
  }, { rootMargin: '0px 0px -8% 0px', threshold: .12 });
  reveals.forEach(el => io.observe(el));
} else {
  reveals.forEach(el => el.classList.add('in'));
}

// Role tabs (student / teacher)
const tabs = [...document.querySelectorAll('.role-tabs [role="tab"]')];
function selectTab(tab, focus) {
  tabs.forEach(t => {
    const selected = t === tab;
    t.setAttribute('aria-selected', String(selected));
    t.tabIndex = selected ? 0 : -1;
    document.getElementById(t.getAttribute('aria-controls')).hidden = !selected;
  });
  if (focus) tab.focus();
}
tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', event => {
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      selectTab(tabs[event.key === 'Home' ? 0 : tabs.length - 1], true);
      return;
    }
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    selectTab(tabs[(index + step + tabs.length) % tabs.length], true);
  });
});
if (tabs.length) selectTab(tabs[0]);
