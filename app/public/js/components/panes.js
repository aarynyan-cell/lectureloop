// 可折叠、可拖动调整大小的“窗口”，以及目录。上课页（字幕 | 笔记 / 讲解）和课时页（字幕 | 笔记…）共用。
import { html, useState, useEffect, useRef, useCallback } from '../h.js';
import { activeIndex } from '../lib/panes.js';

const reduceMotion = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

/**
 * 保存在这台浏览器里的界面偏好（窗口宽度、折叠状态）。读写失败（隐私模式等）就退回默认值，不影响使用。
 * set(patch, persist = true)：拖动过程中传 false（只更新界面），松手时再 set({}) 写入一次。
 * reset() 恢复默认。
 */
export function usePref(key, init) {
  const read = () => { try { const v = JSON.parse(localStorage.getItem(key)); return v && typeof v === 'object' ? { ...init, ...v } : init; } catch { return init; } };
  const [v, setV] = useState(read);
  const cur = useRef(v); cur.current = v;
  const write = (x) => { try { localStorage.setItem(key, JSON.stringify(x)); } catch { /* 无法保存就算了 */ } };
  const set = useCallback((patch, persist = true) => {
    const next = { ...cur.current, ...(typeof patch === 'function' ? patch(cur.current) : patch) };
    cur.current = next; setV(next);
    if (persist) write(next);
  }, [key]);
  const reset = useCallback((keys) => {
    const next = keys ? { ...cur.current, ...Object.fromEntries(keys.map((k) => [k, init[k]])) } : { ...init };
    cur.current = next; setV(next); write(next);
  }, [key]);
  return [v, set, reset];
}

/**
 * 分隔条：拖动调整两侧窗口大小（指针 / 触摸 / 键盘方向键），双击恢复默认。
 * dir：'v' 竖条（左右两个窗口）、'h' 横条（上下两个窗口）。
 * onDrag(x, y)：拖动中，给的是指针的屏幕坐标；onEnd()：松手；onNudge(d)：键盘微调（d>0 表示分隔条向右 / 向下移）；onReset()：双击。
 * a / b：可选，条上的折叠按钮（{ open, onToggle, label, dot }）；a 在左 / 上，b 在右 / 下。
 */
export function Splitter({ id, dir = 'v', label, onDrag, onEnd, onNudge, onReset, a, b, value }) {
  const down = (e) => {
    if (e.button != null && e.button !== 0) return;
    if (e.target.closest?.('.sp-btn')) return;
    e.preventDefault();
    const el = e.currentTarget;
    try { el.setPointerCapture?.(e.pointerId); } catch { /* 部分环境不支持 */ }
    el.classList.add('drag');
    document.body.classList.add('resizing', 'resizing-' + dir);
    const move = (ev) => onDrag?.(ev.clientX, ev.clientY);
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
      el.classList.remove('drag'); document.body.classList.remove('resizing', 'resizing-' + dir);
      onEnd?.();
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  };
  const key = (e) => {
    const step = e.shiftKey ? 96 : 24;
    const [dec, inc] = dir === 'v' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    if (e.key === dec) { e.preventDefault(); onNudge?.(-step); onEnd?.(); }
    else if (e.key === inc) { e.preventDefault(); onNudge?.(step); onEnd?.(); }
    else if (e.key === 'Home' || e.key === 'Enter') { e.preventDefault(); onReset?.(); }
  };
  const btn = (p, side) => p && html`<button class="sp-btn" data-side=${side} aria-expanded=${!!p.open} aria-label=${(p.open ? '收起' : '展开') + p.label} title=${(p.open ? '收起' : '展开') + p.label} onClick=${p.onToggle}>${dir === 'v' ? (side === 'a' ? (p.open ? '‹' : '›') : (p.open ? '›' : '‹')) : (side === 'a' ? (p.open ? '▴' : '▾') : (p.open ? '▾' : '▴'))}${p.dot ? html`<i class="dot"></i>` : ''}</button>`;
  return html`<div id=${id} class=${'splitter ' + dir} role="separator" aria-orientation=${dir === 'v' ? 'vertical' : 'horizontal'} aria-label=${label} aria-valuenow=${value} tabindex="0"
    title="拖动调整大小（也可用方向键），双击恢复默认" onPointerDown=${down} onKeyDown=${key} onDblClick=${(e) => { if (!e.target.closest?.('.sp-btn')) onReset?.(); }}>
    <span class="grip"></span>
    ${a || b ? html`<span class="sp-btns">${btn(a, 'a')}${btn(b, 'b')}</span>` : ''}
  </div>`;
}

/** 窗口标题条：点一下折叠 / 展开。children 是展开时显示在标题右侧的小工具 */
export function PaneHead({ id, icon, title, count, open, onToggle, dot, children }) {
  return html`<div class="ph">
    <button class="ph-btn" id=${id} aria-expanded=${!!open} aria-controls=${id + '-body'} onClick=${onToggle}>
      <span class="caret" aria-hidden="true">${open ? '▾' : '▸'}</span> <span>${icon}</span> <b>${title}</b> <span class="tiny muted">${count}</span>${dot ? html`<i class="dot" aria-label="有新内容"></i>` : ''}
    </button>
    ${open ? html`<span class="ph-tools">${children}</span>` : ''}
  </div>`;
}

/**
 * 目录。items: [{ id, label, sub, n, title }]；点一项 → onPick(id)；activeId 是当前读到的那一项（高亮）。
 * variant：'list'（一行一项，用于讲解）或 'chips'（一排小标签，用于笔记里的词）。
 */
export function Toc({ id, title = '目录', items, activeId, onPick, open, onToggle, variant = 'list' }) {
  if (!items.length) return null;
  return html`<nav class=${'toc ' + variant} id=${id} aria-label=${title}>
    <button class="toc-h" aria-expanded=${!!open} onClick=${onToggle}><span class="caret" aria-hidden="true">${open ? '▾' : '▸'}</span> ${title} <span class="tiny muted">${items.length}</span></button>
    ${open ? html`<ol class="toc-l">${items.map((it) => html`<li key=${it.id}>
      <button class=${'toc-i' + (it.id === activeId ? ' on' : '')} data-for=${it.id} aria-current=${it.id === activeId ? 'location' : undefined} title=${it.title || ''} onClick=${() => onPick(it.id)}>
        ${it.n != null ? html`<span class="toc-n">${it.n}</span>` : ''}<span class="toc-t">${it.label}</span>${it.sub ? html`<span class="toc-s mono tiny muted">${it.sub}</span>` : ''}
      </button></li>`)}</ol>` : ''}
  </nav>`;
}

/**
 * 一个按时间排列的滚动列表：
 *  - follow（上课页）：新内容出现时，只有用户本来就在底部才自动跟到最新；翻看前面时不打扰，给出“有 N 条新的”
 *  - 滚动时算出当前读到哪一项（目录高亮）
 *  - goto(id)：平滑滚到某一项并闪一下
 * 每一项带 data-id。ref 放在列表上；滚动的容器默认就是这个列表，也可以用 scroller(listEl) 指定（课时页整个右侧窗口一起滚）。
 * offset()：滚到某一项时，要在它上面留出的像素（例如粘在顶部的目录那么高）。
 */
export function useListScroll(ids, { scroller, offset = () => 6, follow = true } = {}) {
  const ref = useRef();
  const stick = useRef(follow);
  const left = useRef(0);
  const [active, setActive] = useState('');
  const [away, setAway] = useState(0);
  const key = ids.join('|');
  const idsRef = useRef(ids); idsRef.current = ids;
  const box = () => (ref.current ? (scroller ? scroller(ref.current) : ref.current) : null);
  const topIn = (el, b) => el.getBoundingClientRect().top - b.getBoundingClientRect().top + b.scrollTop;

  const spy = useCallback(() => {
    const b = box();
    if (!b) return;
    const list = idsRef.current;
    const tops = list.map((id) => { const k = ref.current?.querySelector(`[data-id="${id}"]`); return k ? topIn(k, b) : 0; });
    const overflow = b.scrollHeight > b.clientHeight + 4;
    const atBottom = b.scrollHeight - b.scrollTop - b.clientHeight < 40;
    if (follow) {
      if (atBottom && !stick.current) setAway(0);
      if (!atBottom && stick.current) left.current = list.length;
      stick.current = atBottom;
    }
    setActive(list[activeIndex(tops, b.scrollTop + offset(), { atBottom: atBottom && overflow, offset: 4 })] || '');
  }, []);

  useEffect(() => {
    const b = box();
    if (!b) return;
    b.addEventListener('scroll', spy, { passive: true });
    return () => b.removeEventListener('scroll', spy);
  }, []);
  useEffect(() => {
    const b = box();
    if (!b) return;
    if (follow) { if (stick.current) b.scrollTop = b.scrollHeight; else setAway(Math.max(0, ids.length - left.current)); }
    spy();
  }, [key]);

  const goto = useCallback((id) => {
    const b = box();
    const t = ref.current?.querySelector(`[data-id="${id}"]`);
    if (!b || !t) return;
    b.scrollTo({ top: Math.max(0, topIn(t, b) - offset()), behavior: reduceMotion() ? 'auto' : 'smooth' });
    t.classList.remove('flash'); void t.offsetWidth; t.classList.add('flash');
    setTimeout(() => t.classList.remove('flash'), 1500);
  }, []);
  const toLatest = useCallback(() => { const b = box(); if (b) { b.scrollTo({ top: b.scrollHeight, behavior: reduceMotion() ? 'auto' : 'smooth' }); stick.current = true; setAway(0); } }, []);
  return { ref, active, away, goto, toLatest };
}
