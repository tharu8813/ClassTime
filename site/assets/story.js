const story = document.querySelector('.story');
const stage = story.querySelector('.story-stage');
const chapters = [...story.querySelectorAll('.chapter')];
const images = [...stage.querySelectorAll('.stage-image')];
const number = stage.querySelector('[data-stage-number]');
const filename = stage.querySelector('[data-stage-file]');
const media = matchMedia('(min-width: 861px) and (min-height: 620px) and (prefers-reduced-motion: no-preference)');
const clamp = value => Math.max(0, Math.min(value, 1));
let frame = 0;
let activeChapter = -1;

function updateStage() {
  frame = 0;
  const viewportCenter = innerHeight * 0.52;
  const centers = chapters.map(chapter => {
    const rect = chapter.getBoundingClientRect();
    return rect.top + rect.height / 2;
  });
  const last = centers.length - 1;
  const progress = clamp((viewportCenter - centers[0]) / (centers[last] - centers[0]));
  const closest = centers.reduce((index, center, candidate) =>
    Math.abs(center - viewportCenter) < Math.abs(centers[index] - viewportCenter) ? candidate : index, 0);

  stage.style.setProperty('--progress', progress);
  if (closest === activeChapter) return;
  activeChapter = closest;
  images.forEach((image, index) => image.classList.toggle('current', index === closest));
  stage.dataset.chapter = String(closest);
  number.textContent = `0${closest + 1} / 0${chapters.length}`;
  filename.textContent = chapters[closest].dataset.file;
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(updateStage);
}

function syncMotion() {
  story.classList.toggle('has-motion', media.matches);
  if (media.matches) {
    addEventListener('scroll', schedule, { passive: true });
    addEventListener('resize', schedule);
    updateStage();
  } else {
    removeEventListener('scroll', schedule);
    removeEventListener('resize', schedule);
    cancelAnimationFrame(frame);
    frame = 0;
  }
}

media.addEventListener('change', syncMotion);
syncMotion();
