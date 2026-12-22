// 서버 응답을 기다리는 목록 자리. 보이는 막대는 보조 기술에 숨기고, 문구는 화면 읽기 프로그램에만 전한다.
export function skeletonRows(count, { tag = 'li', className = '', label = '불러오는 중…' } = {}) {
  return Array.from({ length: count }, (_, index) => {
    const row = document.createElement(tag);
    row.className = className;
    row.dataset.skeleton = '';
    if (index === 0) {
      const text = document.createElement('span');
      text.className = 'sr-only';
      text.textContent = label;
      row.append(text);
    }
    for (const size of ['skel is-long', 'skel']) {
      const bar = document.createElement('span');
      bar.className = size;
      bar.setAttribute('aria-hidden', 'true');
      row.append(bar);
    }
    return row;
  });
}

/** 처음 불러올 때만 채운다. 이미 내용이 있으면 새로 고치는 동안 그대로 둔다. */
export function showSkeleton(list, count, options) {
  if (list.children.length === 0) list.replaceChildren(...skeletonRows(count, options));
}

/** 실패했을 때 남은 자리 표시를 지운다. 이전에 받은 내용은 건드리지 않는다. */
export function clearSkeleton(list) {
  if ([...list.children].some(row => 'skeleton' in row.dataset)) list.replaceChildren();
}
