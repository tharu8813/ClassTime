// ClassTime site — landing and product page animations
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const onView = (el, fn, threshold = .3) => {
    if (!('IntersectionObserver' in window)) return fn(true);
    new IntersectionObserver(([entry]) => fn(entry.isIntersecting), { threshold }).observe(el);
  };

  /* Landing hero: screenshot tilts flat while scrolling */
  const stage = document.querySelector('.hero-stage');
  if (stage && !reduce) {
    let frame = 0;
    const update = () => {
      frame = 0;
      const rect = stage.getBoundingClientRect();
      const p = Math.min(1, Math.max(0, 1 - (rect.top - innerHeight * .25) / (innerHeight * .6)));
      stage.style.setProperty('--tilt', `${18 * (1 - p)}deg`);
      stage.style.setProperty('--scale', String(.94 + .06 * p));
    };
    addEventListener('scroll', () => { if (!frame) frame = requestAnimationFrame(update); }, { passive: true });
    update();
  }

  /* Tabs ([role=tablist] with aria-controls) */
  document.querySelectorAll('[role="tablist"]').forEach(list => {
    const tabs = [...list.querySelectorAll('[role="tab"]')];
    const select = (tab, focus) => {
      tabs.forEach(t => {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        const panel = document.getElementById(t.getAttribute('aria-controls'));
        if (panel) panel.hidden = !on;
      });
      if (focus) tab.focus();
    };
    tabs.forEach((tab, i) => {
      tab.addEventListener('click', () => select(tab));
      tab.addEventListener('keydown', e => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (step === undefined) return;
        e.preventDefault();
        select(tabs[(i + step + tabs.length) % tabs.length], true);
      });
    });
    select(tabs.find(t => t.getAttribute('aria-selected') === 'true') || tabs[0]);
  });

  /* ───────── Clio Lens live demo ───────── */
  const lens = document.querySelector('[data-lens]');
  if (lens) {
    const editor = lens.querySelector('.ld-editor');
    const svg = lens.querySelector('.ld-svg');
    const cursor = lens.querySelector('.ld-cursor');
    const notes = [...lens.querySelectorAll('.ld-note')];
    const ask = lens.querySelector('.ld-msg.me');
    const card = lens.querySelector('.ld-msg.card');
    const buttons = [...document.querySelectorAll('[data-scene]')];
    const caption = document.querySelector('.lens-caption');
    const line = n => editor.querySelector(`.ld-line[data-l="${n}"]`);
    const STOP = Symbol('stop');
    let token = 0, auto = true, visible = false, running = false;

    const scenes = {
      memo: {
        ask: '<code>@하이라이트+메모</code> 7번 줄은 무슨 일을 해?',
        title: '코드 1곳에 메모를 남겼어요.', items: ['Program.cs 7줄 · 하이라이트+메모'],
        caption: '@하이라이트+메모 — 관련 코드를 칠하고, 연결선과 함께 설명 메모를 남깁니다.',
        async run(t) {
          await lit(t, 7);
          await note(t, notes[0], 7, { side: 'right' }, '콘솔에서 읽은 문자열을 정수로 바꿔 input 변수에 저장해요.');
        }
      },
      link: {
        ask: '<code>@연결</code> input 변수가 어떻게 쓰이는지 보여줘',
        title: '코드 2곳을 표시했어요.', items: ['Program.cs 7줄 · 코드 관계·흐름', 'Program.cs 8줄 · 코드 관계·흐름'],
        caption: '@연결 — 코드 사이의 개념적 관계와 흐름을 선으로 이어 보여 줍니다.',
        async run(t) {
          await lit(t, 7);
          await note(t, notes[0], 7, { side: 'right' }, '1. 이 줄에서 input 변수를 선언하고, 읽은 값을 정수로 바꿔 저장합니다.');
          await lit(t, 8);
          await connect(t, 7, 8);
          await note(t, notes[1], 8, { side: 'left' }, '2. input을 2로 나눈 나머지가 0이면 짝수, 아니면 홀수로 분기합니다.');
        }
      },
      focus: {
        ask: '<code>@집중</code> 짝수/홀수를 나누는 부분만 보고 싶어',
        title: '핵심 코드에 집중했어요.', items: ['관련 없는 줄 흐리게 · 8–15줄'],
        caption: '@집중 — 관련 없는 줄을 흐리게 해 핵심 코드만 눈에 들어오게 합니다.',
        async run(t) {
          await move(t, line(8), 0);
          editor.querySelectorAll('.ld-line').forEach(l => { const n = +l.dataset.l; l.classList.toggle('dim', n < 8 || n > 15); });
          await step(t, 700);
          await lit(t, 8);
          await note(t, notes[0], 9, { side: 'right' }, 'input % 2 의 결과가 0인지에 따라 위(짝수)와 아래(홀수) 중 한쪽만 실행돼요.');
        }
      },
      trace: {
        ask: '<code>@변수</code> 7을 입력하면 값이 어떻게 바뀌어?',
        title: '변수 변화를 3단계로 살펴봤어요.', items: ['input = 7', '7 % 2 → 1, 조건은 false', 'else 블록 → "Odd" 출력'],
        caption: '@변수 — 간단한 정수 연산 예제의 변수 변화를 단계별로 보여 줍니다(실제 디버거가 아닌 모의 계산).',
        async run(t) {
          for (const [n, text] of [[7, 'input = 7'], [8, '7 % 2 = 1 → false'], [14, '출력: Odd']]) {
            await lit(t, n);
            line(n).querySelector('.val').textContent = text;
            line(n).querySelector('.val').classList.add('on');
            await step(t, 650);
          }
        }
      }
    };
    const order = Object.keys(scenes);
    let current = order[0];

    function step(t, ms) { return wait(ms).then(() => { if (t !== token) throw STOP; }); }
    function pos(el, at = 'start') {
      const host = editor.getBoundingClientRect();
      const r = (el.querySelector?.('.c') || el).getBoundingClientRect();
      return { x: (at === 'end' ? r.right : r.left) - host.left, y: r.top - host.top + r.height * .55, h: r.height, right: r.right - host.left, top: r.top - host.top };
    }
    async function move(t, el, wait = 800, at = 'start') {
      const p = pos(el, at);
      cursor.classList.add('on');
      cursor.style.transform = `translate(${p.x}px, ${p.y}px)`;
      await step(t, wait);
    }
    async function lit(t, n) {
      const l = line(n);
      await move(t, l, 750);
      l.classList.add('lit');
      cursor.style.transition = 'transform .7s cubic-bezier(.2,.8,.2,1), opacity .4s';
      await move(t, l, 750, 'end');
      cursor.style.transition = '';
    }
    async function note(t, el, n, { side }, text) {
      const l = pos(line(n), 'end');
      const width = editor.clientWidth;
      const left = side === 'right' ? Math.min(Math.max(l.right + 40, width * .5), width - el.offsetWidth - 12) : width * .08;
      const top = side === 'right' ? l.top + l.h * 1.6 : l.top + l.h * 3.4;
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
      const p = el.querySelector('p');
      p.textContent = '';
      el.classList.remove('done');
      cursor.style.transform = `translate(${left}px, ${top}px)`;
      await step(t, 600);
      el.classList.add('on');
      // connector from highlight to the note
      const from = side === 'right' ? { x: l.right + 4, y: l.y } : { x: Math.min(l.right, left + 120), y: l.top + l.h };
      const to = { x: left + (side === 'right' ? 0 : 40), y: top + (side === 'right' ? 18 : 0) };
      const d = side === 'right'
        ? `M${from.x} ${from.y} C${from.x + 20} ${from.y}, ${to.x - 24} ${to.y}, ${to.x} ${to.y}`
        : `M${from.x} ${from.y} C${from.x} ${from.y + 20}, ${to.x} ${to.y - 20}, ${to.x} ${to.y}`;
      await draw(t, d, el.classList.contains('violet') ? '#b794ff' : '#60a5fa', 420);
      cursor.style.transform = `translate(${left + 14}px, ${top + 30}px)`;
      for (let i = 1; i <= text.length; i++) {
        p.textContent = text.slice(0, i);
        await step(t, text.charCodeAt(i - 1) > 127 ? 42 : 22);
      }
      el.classList.add('done');
      await step(t, 400);
    }
    async function connect(t, a, b) {
      const p1 = pos(line(a), 'end');
      const p2 = pos(line(b), 'end');
      const bulge = Math.max(p1.right, p2.right) + 46;
      const d = `M${p1.right + 4} ${p1.y} C${bulge} ${p1.y}, ${bulge} ${p2.y}, ${p2.right + 4} ${p2.y}`;
      cursor.style.transform = `translate(${p1.right}px, ${p1.y}px)`;
      await step(t, 500);
      await draw(t, d, '#60a5fa', 800, true);
    }
    async function draw(t, d, color, ms, dots) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      path.style.stroke = color;
      svg.append(path);
      const len = path.getTotalLength();
      path.style.strokeDasharray = len;
      path.style.strokeDashoffset = len;
      path.getBoundingClientRect();
      path.style.transition = `stroke-dashoffset ${ms}ms cubic-bezier(.2,.8,.2,1)`;
      path.style.strokeDashoffset = '0';
      if (dots) {
        const end = path.getPointAtLength(len);
        const start = path.getPointAtLength(0);
        [start, end].forEach((pt, i) => {
          const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
          c.setAttribute('cx', pt.x); c.setAttribute('cy', pt.y); c.setAttribute('r', 3.5);
          c.style.opacity = i ? 0 : 1;
          c.style.transition = `opacity .3s ${ms}ms`;
          svg.append(c);
          requestAnimationFrame(() => { c.style.opacity = 1; });
        });
        // move the Clio cursor along the curve
        const t0 = performance.now();
        await new Promise(resolve => {
          const tick = now => {
            if (t !== token) return resolve();
            const k = Math.min(1, (now - t0) / ms);
            const e = 1 - Math.pow(1 - k, 3);
            const pt = path.getPointAtLength(len * e);
            cursor.style.transition = 'none';
            cursor.style.transform = `translate(${pt.x}px, ${pt.y}px)`;
            if (k < 1) requestAnimationFrame(tick); else { cursor.style.transition = ''; resolve(); }
          };
          requestAnimationFrame(tick);
        });
      }
      await step(t, dots ? 200 : ms);
    }
    function reset() {
      svg.replaceChildren();
      notes.forEach(n => { n.classList.remove('on', 'done'); n.querySelector('p').textContent = ''; });
      editor.querySelectorAll('.ld-line').forEach(l => l.classList.remove('lit', 'dim'));
      editor.querySelectorAll('.val').forEach(v => v.classList.remove('on'));
      ask.classList.remove('on');
      card.classList.remove('on');
      cursor.classList.remove('on');
    }
    function setScene(name) {
      current = name;
      buttons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.scene === name)));
      const s = scenes[name];
      ask.innerHTML = s.ask;
      card.innerHTML = `<b>${s.title}</b><ul>${s.items.map(i => `<li>${i}</li>`).join('')}</ul>`;
      if (caption) caption.textContent = s.caption;
    }
    async function play(name) {
      const t = ++token;
      reset();
      setScene(name);
      running = true;
      try {
        await step(t, 300);
        ask.classList.add('on');
        await step(t, 900);
        await scenes[name].run(t);
        card.classList.add('on');
        cursor.classList.remove('on');
        await step(t, 3600);
        if (auto && visible) play(order[(order.indexOf(name) + 1) % order.length]);
        else running = false;
      } catch (e) {
        if (e !== STOP) throw e;
      }
    }
    function renderStatic(name) {
      reset();
      setScene(name);
      ask.classList.add('on');
      card.classList.add('on');
      const s = scenes[name];
      if (name === 'focus') editor.querySelectorAll('.ld-line').forEach(l => { const n = +l.dataset.l; l.classList.toggle('dim', n < 8 || n > 15); });
      const lines = { memo: [7], link: [7, 8], focus: [8], trace: [7, 8, 14] }[name];
      lines.forEach(n => line(n).classList.add('lit'));
      if (name === 'trace') ['input = 7', '7 % 2 = 1 → false', '출력: Odd'].forEach((v, i) => { const el = line([7, 8, 14][i]).querySelector('.val'); el.textContent = v; el.classList.add('on'); });
      if (name !== 'trace') {
        const texts = { memo: ['콘솔에서 읽은 문자열을 정수로 바꿔 input 변수에 저장해요.'], link: ['1. 이 줄에서 input 변수를 선언하고, 읽은 값을 정수로 바꿔 저장합니다.', '2. input을 2로 나눈 나머지가 0이면 짝수, 아니면 홀수로 분기합니다.'], focus: ['input % 2 의 결과가 0인지에 따라 위(짝수)와 아래(홀수) 중 한쪽만 실행돼요.'] }[name];
        texts.forEach((txt, i) => {
          const el = notes[i];
          const l = pos(line(name === 'focus' ? 9 : lines[i]), 'end');
          el.style.left = i ? `${editor.clientWidth * .08}px` : `${Math.min(Math.max(l.right + 40, editor.clientWidth * .5), editor.clientWidth - el.offsetWidth - 12)}px`;
          el.style.top = `${i ? l.top + l.h * 3.4 : l.top + l.h * 1.6}px`;
          el.querySelector('p').textContent = txt;
          el.classList.add('on', 'done');
        });
      }
    }
    buttons.forEach(b => b.addEventListener('click', () => {
      auto = true;
      if (reduce) renderStatic(b.dataset.scene); else play(b.dataset.scene);
    }));
    if (reduce) renderStatic(current);
    else onView(lens, v => {
      visible = v;
      if (v && !running) play(current);
    }, .4);
    addEventListener('resize', () => { if (reduce) renderStatic(current); else if (visible) play(current); });
  }

  /* ───────── Integrity: verification simulator ───────── */
  const verify = document.querySelector('[data-verify]');
  if (verify) {
    const steps = [...verify.querySelectorAll('.v-step')];
    const result = verify.querySelector('.verify-result');
    const modes = [...verify.querySelectorAll('[data-mode]')];
    const plans = {
      ok: { states: [['ok', '가져옴'], ['ok', '서명 유효'], ['ok', '같은 학생 키'], ['ok', '검증 완료 · 10점']], result: ['ok', '✓', '공식 성적에 반영됩니다.', '서명이 확인된 제출을 교사 원본 테스트로 다시 채점해 공식 점수를 확정했습니다.'] },
      tamper: { states: [['ok', '가져옴'], ['bad', '서명 무효'], ['skip', ''], ['skip', '']], result: ['bad', '✕', '가져오기를 거부합니다.', '제출 내용이 서명과 맞지 않으면 ClassTime이 해당 파일을 받지 않습니다.'] },
      rekey: { states: [['ok', '가져옴'], ['ok', '서명 유효'], ['warn', '다른 학생 키'], ['ok', '재채점 완료']], result: ['warn', '!', '별도 상태로 표시합니다.', '학생이 학습 파일을 새로 만들었다면, 교사가 학생과 제출을 확인한 뒤 서명 키 재등록을 결정합니다.'] }
    };
    let run = 0;
    async function simulate(mode) {
      const id = ++run;
      modes.forEach(m => m.setAttribute('aria-pressed', String(m.dataset.mode === mode)));
      verify.dataset.result = '';
      verify.style.setProperty('--p', 0);
      steps.forEach(s => { s.className = 'v-step'; s.querySelector('.v-state').textContent = ''; });
      result.querySelector('.big').textContent = '…';
      result.querySelector('p').innerHTML = '제출 파일을 확인하는 중…';
      const plan = plans[mode];
      for (let i = 0; i < steps.length; i++) {
        const [state, label] = plan.states[i];
        if (state === 'skip') { steps[i].classList.add('skip'); continue; }
        steps[i].classList.add('active');
        if (!reduce) await wait(750);
        if (id !== run) return;
        steps[i].classList.remove('active');
        steps[i].classList.add(state);
        steps[i].querySelector('.v-state').textContent = label;
        verify.style.setProperty('--p', i / (steps.length - 1));
        if (state === 'bad') break;
      }
      const [kind, icon, title, desc] = plan.result;
      verify.dataset.result = kind;
      result.querySelector('.big').textContent = icon;
      result.querySelector('p').innerHTML = `${title}<small>${desc}</small>`;
    }
    modes.forEach(m => m.addEventListener('click', () => simulate(m.dataset.mode)));
    let started = false;
    onView(verify, v => { if (v && !started) { started = true; simulate('ok'); } }, .35);
  }

  /* ───────── Offline: checklist completes while the network stays off ───────── */
  const check = document.querySelector('[data-offline-check]');
  if (check) {
    const items = [...check.querySelectorAll('.item')];
    let playing = false;
    const loop = async () => {
      if (playing) return;
      playing = true;
      while (true) {
        items.forEach(i => i.classList.remove('done'));
        for (const item of items) { await wait(reduce ? 0 : 700); item.classList.add('done'); }
        if (reduce) break;
        await wait(2600);
      }
    };
    onView(check, v => { if (v) loop(); }, .4);
  }
})();
