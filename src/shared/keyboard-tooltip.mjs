// Native title still provides the pointer tooltip. This visual-only complement
// exposes the same label on keyboard focus without duplicating its accessible name.
export function tooltipPosition(anchor, tip, width, height, gap = 6, gutter = 8) {
  const clamp = (value, max) => Math.max(gutter, Math.min(value, Math.max(gutter, max)));
  const below = anchor.bottom + gap;
  const above = anchor.top - tip.height - gap;
  return {
    left: clamp((anchor.left + anchor.right - tip.width) / 2, width - tip.width - gutter),
    top: clamp(below + tip.height <= height - gutter ? below : above, height - tip.height - gutter)
  };
}

export function bindKeyboardTooltip(button) {
  let visible = null;
  function hide() {
    const state = visible;
    if (!state) return false;
    visible = null;
    state.observer?.disconnect();
    state.doc.removeEventListener('scroll', hide, true);
    state.win.removeEventListener('resize', hide);
    state.win.removeEventListener('blur', hide);
    if (state.tip.matches(':popover-open')) state.tip.hidePopover();
    state.tip.remove();
    return true;
  }
  function show() {
    hide();
    if (!button.isConnected || button.disabled || button.matches?.(':disabled') || button.getAttribute('aria-disabled') === 'true' ||
        !button.matches?.(':focus-visible')) return;
    const label = button.title?.trim() || button.getAttribute('aria-label');
    const doc = button.ownerDocument, win = doc?.defaultView;
    if (!label || !win) return;
    const tip = doc.createElement('span');
    if (typeof tip.showPopover !== 'function') return;
    tip.className = 'ct-keyboard-tooltip';
    tip.setAttribute('popover', 'manual');
    tip.setAttribute('aria-hidden', 'true');
    tip.textContent = label;
    // Keep visual text out of the button's contents (copy, layout, accessible name).
    // A modal's tooltip still belongs to that modal's top layer.
    const host = button.closest('dialog[open]') || doc.body;
    host.append(tip);
    try {
      tip.showPopover();
      const anchor = button.getBoundingClientRect();
      const bounds = tip.getBoundingClientRect();
      const { left, top } = tooltipPosition(anchor, bounds, win.innerWidth, win.innerHeight);
      tip.style.left = left + 'px'; tip.style.top = top + 'px';
      visible = {tip, doc, win};
      doc.addEventListener('scroll', hide, true);
      win.addEventListener('resize', hide);
      win.addEventListener('blur', hide);
      // A rerender can remove the focused button without dispatching blur.
      // Observe only while a tooltip is visible and disconnect on every exit.
      if (win.MutationObserver) {
        visible.observer = new win.MutationObserver(() => {
          if (!button.isConnected || !tip.isConnected || doc.activeElement !== button ||
              button.closest('[hidden], [inert], [aria-hidden="true"]') || !button.getClientRects().length ||
              win.getComputedStyle(button).visibility !== 'visible' || button.matches(':disabled') ||
              button.getAttribute('aria-disabled') === 'true' ||
              (button.title?.trim() || button.getAttribute('aria-label')) !== label) hide();
        });
        // Observe DOM removal globally, but attribute changes only along the
        // button's ancestry. Editor/console style churn is not relevant.
        visible.observer.observe(doc.documentElement, {childList:true,subtree:true});
        for (let node = button; node; node = node.parentElement) {
          visible.observer.observe(node, {
            childList: true, subtree: node === doc.documentElement,
            attributes: true, attributeFilter:['hidden','inert','disabled','aria-disabled','aria-hidden','class','style','title','aria-label']
          });
        }
      }
    } catch {
      if (visible) hide();
      else tip.remove();
    }
  }
  button.addEventListener('focus', show);
  button.addEventListener('blur', hide);
  button.addEventListener('pointerenter', hide);
  button.addEventListener('pointerdown', hide);
  button.addEventListener('click', hide);
  button.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && hide()) {
      event.preventDefault(); event.stopPropagation();
    } else if (event.key !== 'Shift' && event.key !== 'Control' && event.key !== 'Alt' && event.key !== 'Meta') hide();
  });
}
