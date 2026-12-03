const items = [...document.querySelectorAll('.clio-reveal')];

if ('IntersectionObserver' in window) {
  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('is-visible');
      observer.unobserve(entry.target);
    });
  }, { rootMargin: '0px 0px -8% 0px', threshold: .12 });
  items.forEach(item => observer.observe(item));
} else {
  items.forEach(item => item.classList.add('is-visible'));
}
