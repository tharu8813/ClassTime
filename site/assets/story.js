const story = document.querySelector('.story');
if (story) {
  const stage = story.querySelector('.story-stage');
  const chapters = [...story.querySelectorAll('.chapter')];
  const images = [...story.querySelectorAll('.stage-image')];
  const number = stage.querySelector('[data-stage-number]');
  const filename = stage.querySelector('[data-stage-file]');
  const media = matchMedia('(min-width: 861px) and (min-height: 620px) and (prefers-reduced-motion: no-preference)');
  let observer;
  let activeChapter = -1;

  function setActiveChapter(index) {
    if (index === activeChapter) return;
    activeChapter = index;
    images.forEach((image, imageIndex) => image.classList.toggle('current', imageIndex === index));
    stage.dataset.chapter = String(index);
    stage.style.setProperty('--progress', chapters.length > 1 ? index / (chapters.length - 1) : 1);
    number.textContent = `0${index + 1} / 0${chapters.length}`;
    filename.textContent = chapters[index].dataset.file;
  }

  function syncMotion() {
    story.classList.toggle('has-motion', media.matches);
    if (observer) observer.disconnect();
    observer = undefined;
    if (!media.matches) return;

    observer = new IntersectionObserver(entries => {
      const visible = entries
        .filter(entry => entry.isIntersecting)
        .sort((a, b) => {
          const center = innerHeight * 0.52;
          const aCenter = a.boundingClientRect.top + a.boundingClientRect.height / 2;
          const bCenter = b.boundingClientRect.top + b.boundingClientRect.height / 2;
          return Math.abs(aCenter - center) - Math.abs(bCenter - center);
        });
      if (visible.length) setActiveChapter(chapters.indexOf(visible[0].target));
    }, { rootMargin: '-42% 0px -42% 0px', threshold: [0, 0.5, 1] });

    chapters.forEach(chapter => observer.observe(chapter));
  }

  media.addEventListener('change', syncMotion);
  syncMotion();
}
