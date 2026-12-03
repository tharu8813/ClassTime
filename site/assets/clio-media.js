document.querySelectorAll('[data-clio-media]').forEach(container => {
  const video = container.querySelector('.clio-media-video');
  const fallback = container.querySelector('[data-media-fallback]');

  const showFallback = message => {
    video.hidden = true;
    fallback.hidden = false;
    if (message) fallback.querySelector('strong').textContent = message;
  };

  const showVideo = () => {
    video.hidden = false;
    fallback.hidden = true;
    const playback = video.play();
    if (playback) {
      playback.catch(() => showFallback('이 브라우저에서 자동 재생을 시작하지 못했어요'));
    }
  };

  const videoSource = container.dataset.videoSrc;
  if (videoSource && video.canPlayType('video/mp4')) {
    video.addEventListener('loadeddata', showVideo, { once: true });
    video.addEventListener('error', () => showFallback('Clio 녹화 영상을 불러오지 못했어요'), { once: true });
    video.src = videoSource;
    video.load();
  } else if (!videoSource) {
    showFallback('Clio 녹화 영상이 연결되지 않았어요');
  } else {
    showFallback('이 브라우저에서는 MP4 영상을 재생할 수 없어요');
  }
});
