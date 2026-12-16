'use strict';

// AtlasInk Jade — 统一暗玻璃灵动 UI 控件库 (Blackmagic × Spline × Linear × Stringers)
// 1. JadeSelect: 彻底替换浏览器丑陋原生白色下拉框，提供暗玻璃浮层、智能翻转、磁吸液态悬停滑块与弹性动效
// 2. JadeColorPicker: 彻底替换浏览器惨白原生 <input type="color"> 弹窗，提供暗玻璃专业 HSV 取色器、吸管、HEX/RGB 精密数字框与地图学快捷色豆
// 3. JadeTooltip: 全局接管所有原生 title="..."，彻底消灭 Windows 白色硬框气泡，统一为暗玻璃弹簧微动效气泡

let activeDropdown = null;
let activeColorPicker = null;
const enhancedSet = new WeakSet();
const refreshers = new WeakMap();
const enhancedColorSet = new WeakSet();

const VALUE_DESC = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
const INDEX_DESC = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
const INPUT_VALUE_DESC = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

function closeActiveDropdown({ restoreFocus = false } = {}) {
  if (!activeDropdown) return;
  const ctx = activeDropdown;
  activeDropdown = null;
  ctx.trigger.classList.remove('open');
  ctx.trigger.setAttribute('aria-expanded', 'false');
  ctx.menu.classList.remove('open');
  ctx.menu.classList.add('closing');
  const menuEl = ctx.menu;
  setTimeout(() => {
    if (menuEl.parentNode) menuEl.parentNode.removeChild(menuEl);
  }, 160);
  if (restoreFocus) ctx.trigger.focus({ preventScroll: true });
}

function positionMenu(trigger, menu) {
  const rect = trigger.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const gap = 6;
  const minW = Math.max(rect.width, 136);
  const maxW = Math.min(320, vw - 20);
  menu.style.minWidth = `${Math.round(minW)}px`;
  menu.style.maxWidth = `${Math.round(maxW)}px`;

  // 先以不可见方式量出真实高度
  const mh = Math.min(menu.scrollHeight || 220, 300);
  const spaceBelow = vh - rect.bottom - 12;
  const spaceAbove = rect.top - 12;
  const flipUp = spaceBelow < mh && spaceAbove > spaceBelow;

  menu.classList.toggle('flip-up', flipUp);
  const availH = Math.max(110, Math.min(300, flipUp ? spaceAbove - gap : spaceBelow - gap));
  const listEl = menu.querySelector('.jsel-list');
  if (listEl) listEl.style.maxHeight = `${Math.floor(availH - 10)}px`;

  const finalH = Math.min(mh, availH);
  const mw = Math.min(maxW, Math.max(minW, menu.offsetWidth || minW));
  let left = rect.left;
  if (left + mw > vw - 10) left = Math.max(10, rect.right - mw);
  const top = flipUp ? Math.max(10, rect.top - gap - finalH) : Math.min(vh - 10 - finalH, rect.bottom + gap);

  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

export function enhanceSelect(sel) {
  if (!sel || sel.tagName !== 'SELECT') return null;
  if (enhancedSet.has(sel)) {
    refreshers.get(sel)?.();
    return sel;
  }
  // 跳过明确隐藏的兼容旧节点（如 display:none 的 themeSelect / presetSelect）
  if (sel.style.display === 'none' || sel.dataset.nativeSelect === 'true') return null;

  enhancedSet.add(sel);
  const isGhost = sel.classList.contains('ghost-select');
  const isCompact = sel.classList.contains('compact-sel');

  // 创建统一视觉外壳，原生 select 保留在 DOM 中仅视觉隐藏，100% 保留原有 id/value/change 事件
  const host = sel.closest('.select-wrap') || sel.parentElement;
  if (sel.parentElement?.classList.contains('select-wrap')) {
    sel.parentElement.classList.add('jsel-enhanced-wrap');
  }

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'jsel-trigger' + (isGhost ? ' is-ghost' : '') + (isCompact ? ' is-compact' : '');
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.innerHTML =
    '<span class="jsel-label"></span>' +
    '<svg class="jsel-chev" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
    '<path d="M4.5 6.5L8 10l3.5-3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
    '</svg>';

  // 将原 select 设为无侵入隐藏态并插入触发按钮
  sel.classList.add('jsel-native-hidden');
  sel.tabIndex = -1;
  sel.setAttribute('aria-hidden', 'true');
  sel.insertAdjacentElement('afterend', trigger);

  // 如果原 wrapper 带有旧静态箭头 .chev，隐藏之避免双箭头
  if (host && host.classList.contains('select-wrap')) {
    host.querySelectorAll(':scope > svg.chev').forEach((s) => { s.style.display = 'none'; });
  }

  const labelEl = trigger.querySelector('.jsel-label');
  const syncLabel = () => {
    const opt = sel.options[sel.selectedIndex] || sel.options[0];
    const txt = opt ? opt.textContent : '—';
    labelEl.textContent = txt;
    trigger.disabled = Boolean(sel.disabled);
    // 继承或同步气泡提示（供全局暗玻璃 Tooltip 读取）
    if (sel.title) {
      trigger.setAttribute('data-jtip', sel.title);
      sel.removeAttribute('title');
    }
  };
  refreshers.set(sel, syncLabel);

  // 劫持该实例的 .value / .selectedIndex setter，确保外部 JS 编程修改值时界面 0ms 自动同步
  if (VALUE_DESC && VALUE_DESC.set) {
    Object.defineProperty(sel, 'value', {
      configurable: true,
      get() { return VALUE_DESC.get.call(this); },
      set(v) {
        VALUE_DESC.set.call(this, v);
        syncLabel();
      },
    });
  }
  if (INDEX_DESC && INDEX_DESC.set) {
    Object.defineProperty(sel, 'selectedIndex', {
      configurable: true,
      get() { return INDEX_DESC.get.call(this); },
      set(v) {
        INDEX_DESC.set.call(this, v);
        syncLabel();
      },
    });
  }

  // 监听 <option> 列表动态增删改（如底图包列表加载、自定义图幅预设增删）
  const mo = new MutationObserver(() => syncLabel());
  mo.observe(sel, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled'] });
  sel.addEventListener('change', syncLabel);
  syncLabel();

  const openMenu = () => {
    if (trigger.disabled) return;
    if (activeDropdown && activeDropdown.sel === sel) {
      closeActiveDropdown();
      return;
    }
    closeActiveDropdown();
    closeActiveColorPicker();

    const menu = document.createElement('div');
    menu.className = 'jsel-portal';
    menu.setAttribute('role', 'listbox');

    const list = document.createElement('div');
    list.className = 'jsel-list';

    // Stringers 磁吸液态悬停高亮滑块
    const hoverPill = document.createElement('div');
    hoverPill.className = 'jsel-hover-pill';
    list.appendChild(hoverPill);

    const optItems = [];
    let focusIdx = Math.max(0, sel.selectedIndex);

    const movePillTo = (el) => {
      if (!el) {
        hoverPill.style.opacity = '0';
        return;
      }
      hoverPill.style.opacity = '1';
      hoverPill.style.transform = `translateY(${el.offsetTop}px)`;
      hoverPill.style.height = `${el.offsetHeight}px`;
    };

    const selectIdx = (idx) => {
      const opt = sel.options[idx];
      if (!opt || opt.disabled) return;
      const changed = sel.selectedIndex !== idx;
      if (INDEX_DESC && INDEX_DESC.set) INDEX_DESC.set.call(sel, idx);
      else sel.selectedIndex = idx;
      syncLabel();
      closeActiveDropdown({ restoreFocus: true });
      if (changed) {
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    };

    for (let i = 0; i < sel.options.length; i++) {
      const opt = sel.options[i];
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'jsel-opt' + (i === sel.selectedIndex ? ' selected' : '') + (opt.disabled ? ' disabled' : '');
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', i === sel.selectedIndex ? 'true' : 'false');
      item.disabled = opt.disabled;
      item.innerHTML =
        `<span class="jsel-opt-dot" aria-hidden="true"></span>` +
        `<span class="jsel-opt-text"></span>` +
        `<svg class="jsel-opt-check" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 8.5L6.5 11.5L12.5 4.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      item.querySelector('.jsel-opt-text').textContent = opt.textContent;

      item.addEventListener('pointerenter', () => {
        focusIdx = i;
        movePillTo(item);
      });
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        selectIdx(i);
      });
      list.appendChild(item);
      optItems.push(item);
    }

    list.addEventListener('pointerleave', () => {
      movePillTo(optItems[sel.selectedIndex] || null);
    });

    menu.appendChild(list);
    document.body.appendChild(menu);
    positionMenu(trigger, menu);

    // 下一帧激活展开弹性过渡与初始选中态滑块位置
    requestAnimationFrame(() => {
      menu.classList.add('open');
      const curItem = optItems[focusIdx];
      if (curItem) {
        curItem.scrollIntoView({ block: 'nearest' });
        movePillTo(curItem);
      }
    });

    trigger.classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');

    activeDropdown = {
      sel,
      trigger,
      menu,
      optItems,
      movePillTo,
      selectIdx,
      getFocusIdx: () => focusIdx,
      setFocusIdx: (next) => {
        if (!optItems.length) return;
        focusIdx = ((next % optItems.length) + optItems.length) % optItems.length;
        const el = optItems[focusIdx];
        if (el) {
          el.scrollIntoView({ block: 'nearest' });
          movePillTo(el);
        }
      },
    };
  };

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    openMenu();
  });

  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!activeDropdown || activeDropdown.sel !== sel) {
        openMenu();
      } else if (e.key === 'ArrowDown') {
        activeDropdown.setFocusIdx(activeDropdown.getFocusIdx() + 1);
      } else if (e.key === 'ArrowUp') {
        activeDropdown.setFocusIdx(activeDropdown.getFocusIdx() - 1);
      } else if (e.key === 'Enter' || e.key === ' ') {
        activeDropdown.selectIdx(activeDropdown.getFocusIdx());
      }
    }
  });

  return trigger;
}

export function enhanceAllSelects(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  root.querySelectorAll('select').forEach((sel) => enhanceSelect(sel));
}

// 全局点击/键盘/滚动关闭下拉层
let selectGlobalsBound = false;
function bindSelectGlobals() {
  if (selectGlobalsBound) return;
  selectGlobalsBound = true;

  document.addEventListener('pointerdown', (e) => {
    if (!activeDropdown) return;
    if (activeDropdown.menu.contains(e.target) || activeDropdown.trigger.contains(e.target)) return;
    closeActiveDropdown();
  }, true);

  window.addEventListener('keydown', (e) => {
    if (!activeDropdown) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeActiveDropdown({ restoreFocus: true });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeDropdown.setFocusIdx(activeDropdown.getFocusIdx() + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeDropdown.setFocusIdx(activeDropdown.getFocusIdx() - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      activeDropdown.selectIdx(activeDropdown.getFocusIdx());
    }
  }, true);

  window.addEventListener('resize', () => closeActiveDropdown());
  window.addEventListener('scroll', (e) => {
    if (!activeDropdown) return;
    if (activeDropdown.menu.contains(e.target)) return;
    closeActiveDropdown();
  }, true);
}

// ================= 全局暗玻璃灵动 Tooltip（彻底替换所有原生白色 title="..." 气泡） =================
let tooltipInitialized = false;

export function initGlobalTooltip() {
  bindSelectGlobals();
  if (tooltipInitialized) return;
  tooltipInitialized = true;

  const tip = document.createElement('div');
  tip.id = 'jadeTooltip';
  tip.className = 'jade-tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.innerHTML = '<div class="jade-tooltip-body"></div>';
  document.body.appendChild(tip);
  const bodyEl = tip.querySelector('.jade-tooltip-body');

  let currentAnchor = null;
  let showTimer = 0;
  let hideTimer = 0;

  // 将元素及其祖先的原生 title 即时转换为 data-jtip，彻底杜绝浏览器白色原生气泡闪现
  const claimTipTarget = (startEl) => {
    let el = startEl;
    while (el && el !== document.body && el !== document.documentElement) {
      // 已经有专属悬停提示卡的图标按钮（.icon-btn / .rail-btn 带 data-tip）跳过，防双气泡重叠
      if (el.hasAttribute && el.hasAttribute('data-tip')) return null;
      if (el.getAttribute) {
        const nativeT = el.getAttribute('title');
        if (nativeT && nativeT.trim()) {
          el.setAttribute('data-jtip', nativeT.trim());
          el.removeAttribute('title');
          return el;
        }
        const jtip = el.getAttribute('data-jtip');
        if (jtip && jtip.trim()) {
          return el;
        }
      }
      el = el.parentElement;
    }
    return null;
  };

  const positionTooltip = (anchor) => {
    const r = anchor.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 8;
    const tw = tip.offsetWidth || 160;
    const th = tip.offsetHeight || 30;

    let placeBottom = false;
    let top = r.top - gap - th;
    if (top < 10) {
      top = r.bottom + gap;
      placeBottom = true;
    }
    if (top + th > vh - 10) {
      top = Math.max(10, vh - 10 - th);
    }

    let left = r.left + r.width * 0.5 - tw * 0.5;
    left = Math.max(10, Math.min(vw - 10 - tw, left));

    tip.classList.toggle('is-bottom', placeBottom);
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  };

  const hideNow = () => {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    currentAnchor = null;
    tip.classList.remove('show');
  };

  const showFor = (anchor) => {
    const text = anchor?.getAttribute('data-jtip');
    if (!text || activeDropdown || activeColorPicker) { hideNow(); return; }

    bodyEl.textContent = text;
    // 判断是否为纯代码/元数据等宽串（例如路径、投影参数、版本标识），自动施加清晰等宽易读样式
    const isCodeLike = /^[A-Za-z0-9_+\-=. /(),:<>]+$/.test(text) && text.length >= 10;
    tip.classList.toggle('is-mono', isCodeLike);

    // 先定位再展示
    tip.style.visibility = 'hidden';
    tip.style.display = 'block';
    positionTooltip(anchor);
    tip.style.visibility = '';
    requestAnimationFrame(() => {
      if (currentAnchor === anchor) {
        tip.classList.add('show');
      }
    });
  };

  document.addEventListener('mouseover', (e) => {
    const anchor = claimTipTarget(e.target);
    if (!anchor) {
      if (currentAnchor) {
        clearTimeout(showTimer);
        hideTimer = setTimeout(hideNow, 90);
      }
      return;
    }
    if (anchor === currentAnchor) {
      clearTimeout(hideTimer);
      return;
    }
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    const wasVisible = tip.classList.contains('show');
    currentAnchor = anchor;
    // 若气泡已展开，切换相邻条目时近乎零延迟丝滑跟随；首次悬停给克制 220ms 缓冲避免晃眼
    showTimer = setTimeout(() => showFor(anchor), wasVisible ? 55 : 220);
  }, true);

  document.addEventListener('mouseout', (e) => {
    if (!currentAnchor) return;
    if (e.relatedTarget && currentAnchor.contains(e.relatedTarget)) return;
    clearTimeout(showTimer);
    hideTimer = setTimeout(hideNow, 90);
  }, true);

  document.addEventListener('pointerdown', hideNow, true);
  window.addEventListener('scroll', hideNow, true);
  window.addEventListener('blur', hideNow);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideNow();
  }, true);
}

// ================= 全站暗玻璃专业取色器 JadeColorPicker（彻底消灭系统原生白色取色弹窗） =================
const MAP_QUICK_SWATCHES = [
  ['#4e90c2', '百科河蓝'],
  ['#94bede', '清爽浅海'],
  ['#467084', '石印青墨'],
  ['#9ebab8', '古图青灰'],
  ['#d6c7a9', '羊皮古卷'],
  ['#b88d5c', '暖赭褐山'],
  ['#b94a48', '朱砂国色'],
  ['#4d8263', '黛青松绿'],
  ['#c69745', '舆图琥珀'],
  ['#4a3a30', '古墨深褐'],
  ['#223146', '深空暗海'],
  ['#ebe6da', '暖象牙白'],
];

function clampNum(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function normHex6(str) {
  if (typeof str !== 'string') return '#4e90c2';
  let s = str.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(s)) {
    s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  }
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
  return `#${s.toLowerCase()}`;
}

function hexToRgb(hex) {
  const n = normHex6(hex) || '#4e90c2';
  const v = parseInt(n.slice(1), 16);
  return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 };
}

function rgbToHex(r, g, b) {
  const c = (n) => clampNum(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const mx = Math.max(rn, gn, bn);
  const mn = Math.min(rn, gn, bn);
  const d = mx - mn;
  let h = 0;
  if (d > 1e-6) {
    if (mx === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (mx === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;
  }
  const s = mx > 1e-6 ? d / mx : 0;
  const v = mx;
  return { h: (h % 360 + 360) % 360, s, v };
}

function hsvToRgb(h, s, v) {
  const hh = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = v - c;
  let r1 = 0, g1 = 0, b1 = 0;
  if (hh < 60) { r1 = c; g1 = x; }
  else if (hh < 120) { r1 = x; g1 = c; }
  else if (hh < 180) { g1 = c; b1 = x; }
  else if (hh < 240) { g1 = x; b1 = c; }
  else if (hh < 300) { r1 = x; b1 = c; }
  else { r1 = c; b1 = x; }
  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  };
}

function closeActiveColorPicker({ commitChange = true } = {}) {
  if (!activeColorPicker) return;
  const ctx = activeColorPicker;
  activeColorPicker = null;
  if (ctx.anchorEl) ctx.anchorEl.classList.remove('jcp-open');
  if (ctx.triggerBtn) ctx.triggerBtn.setAttribute('aria-expanded', 'false');
  if (commitChange && ctx.dirty) {
    ctx.input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const pop = ctx.pop;
  pop.classList.remove('open');
  pop.classList.add('closing');
  setTimeout(() => {
    if (pop.parentNode) pop.parentNode.removeChild(pop);
  }, 160);
}

function positionColorPopover(anchorEl, pop) {
  const r = anchorEl.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const pw = pop.offsetWidth || 256;
  const ph = pop.offsetHeight || 338;
  const gap = 10;

  // 优先紧贴右侧检查器抽屉的左侧弹出，不挡住其它配色项；若左侧空间不足再智能落位下方/上方
  let left;
  let top;
  let side = 'left';
  if (r.left - gap - pw >= 12) {
    left = r.left - gap - pw;
    top = clampNum(r.top - 24, 12, vh - ph - 12);
    side = 'left';
  } else if (r.right + gap + pw <= vw - 12) {
    left = r.right + gap;
    top = clampNum(r.top - 24, 12, vh - ph - 12);
    side = 'right';
  } else {
    left = clampNum(r.left + r.width * 0.5 - pw * 0.5, 12, vw - pw - 12);
    if (r.bottom + gap + ph <= vh - 12) {
      top = r.bottom + gap;
      side = 'bottom';
    } else {
      top = Math.max(12, r.top - gap - ph);
      side = 'top';
    }
  }
  pop.dataset.side = side;
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

let colorGlobalsBound = false;
function bindColorGlobals() {
  if (colorGlobalsBound) return;
  colorGlobalsBound = true;

  document.addEventListener('pointerdown', (e) => {
    if (!activeColorPicker) return;
    if (activeColorPicker.pop.contains(e.target)) return;
    if (activeColorPicker.anchorEl && activeColorPicker.anchorEl.contains(e.target)) return;
    closeActiveColorPicker({ commitChange: true });
  }, true);

  window.addEventListener('keydown', (e) => {
    if (!activeColorPicker) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeActiveColorPicker({ commitChange: true });
    }
  }, true);

  window.addEventListener('resize', () => {
    if (activeColorPicker) positionColorPopover(activeColorPicker.anchorEl, activeColorPicker.pop);
  });
}

function openColorPickerFor(input, anchorEl, titleLabel = '', triggerBtn = null) {
  try {
  bindColorGlobals();
  if (activeColorPicker && activeColorPicker.input === input) {
    closeActiveColorPicker({ commitChange: true });
    return;
  }
  closeActiveDropdown();
  closeActiveColorPicker({ commitChange: true });

  // 派发 focus 让势力颜色等监听器有机会记录打开前快照（兼容 Ctrl+Z 撤销合并）
  input.dispatchEvent(new Event('focus', { bubbles: false }));

  const rowHex = anchorEl?.closest('.color-prop-row')?.querySelector('.hex-input')?.value || '';
  const initialHex = normHex6(input.value) || normHex6(rowHex) || '#4e90c2';
  const initRgb = hexToRgb(initialHex);
  const state = {
    ...rgbToHsv(initRgb.r, initRgb.g, initRgb.b),
    hex: initialHex,
  };

  const pop = document.createElement('div');
  pop.className = 'jcp-portal';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', titleLabel ? `选择${titleLabel}` : '专业取色器');

  const hasEyeDropper = typeof window.EyeDropper === 'function';
  const swatchesHtml = MAP_QUICK_SWATCHES.map(
    ([hex, tip]) => `<button type="button" class="jcp-swatch" data-hex="${hex}" data-jtip="${tip} ${hex.toUpperCase()}" style="--sw:${hex};"></button>`
  ).join('');

  pop.innerHTML =
    `<div class="jcp-head">` +
      `<span class="jcp-title"></span>` +
      `<div class="jcp-head-right">` +
        `<div class="jcp-compare-pill" data-jtip="左为原色（点击秒复原），右为当前新色">` +
          `<button type="button" class="jcp-cmp-old" aria-label="恢复打开前颜色"></button>` +
          `<span class="jcp-cmp-new"></span>` +
        `</div>` +
        `<button type="button" class="jcp-close" aria-label="关闭">✕</button>` +
      `</div>` +
    `</div>` +
    `<div class="jcp-sv-board" tabindex="0">` +
      `<div class="jcp-sv-white"></div>` +
      `<div class="jcp-sv-black"></div>` +
      `<div class="jcp-sv-cursor"><span class="jcp-sv-dot"></span></div>` +
    `</div>` +
    `<div class="jcp-hue-row">` +
      (hasEyeDropper
        ? `<button type="button" class="jcp-eyedropper" data-jtip="从屏幕吸取颜色" aria-label="屏幕吸管">` +
            `<svg viewBox="0 0 18 18" fill="none"><path d="M13.6 2.8a1.9 1.9 0 0 1 2.7 2.7l-1.9 1.9.7.7-1.1 1.1-.8-.8-5.1 5.1a2.6 2.6 0 0 1-1.3.7l-2.3.5-.8.8-.9-.9.8-.8.5-2.3a2.6 2.6 0 0 1 .7-1.3l5.1-5.1-.8-.8 1.1-1.1.7.7 1.9-1.9Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/></svg>` +
          `</button>`
        : '') +
      `<div class="jcp-hue-track"><div class="jcp-hue-thumb"></div></div>` +
    `</div>` +
    `<div class="jcp-fields">` +
      `<label class="jcp-field jcp-field-hex"><span>HEX</span><input type="text" class="jcp-hex-inp" maxlength="7" spellcheck="false" /></label>` +
      `<label class="jcp-field"><span>R</span><input type="number" class="jcp-rgb-inp" data-ch="r" min="0" max="255" /></label>` +
      `<label class="jcp-field"><span>G</span><input type="number" class="jcp-rgb-inp" data-ch="g" min="0" max="255" /></label>` +
      `<label class="jcp-field"><span>B</span><input type="number" class="jcp-rgb-inp" data-ch="b" min="0" max="255" /></label>` +
    `</div>` +
    `<div class="jcp-swatches">${swatchesHtml}</div>`;

  pop.querySelector('.jcp-title').textContent = titleLabel || '颜色拾取';
  const oldBtn = pop.querySelector('.jcp-cmp-old');
  const newEl = pop.querySelector('.jcp-cmp-new');
  const closeBtn = pop.querySelector('.jcp-close');
  const svBoard = pop.querySelector('.jcp-sv-board');
  const svCursor = pop.querySelector('.jcp-sv-cursor');
  const svDot = pop.querySelector('.jcp-sv-dot');
  const hueTrack = pop.querySelector('.jcp-hue-track');
  const hueThumb = pop.querySelector('.jcp-hue-thumb');
  const hexInp = pop.querySelector('.jcp-hex-inp');
  const rgbInps = {
    r: pop.querySelector('[data-ch="r"]'),
    g: pop.querySelector('[data-ch="g"]'),
    b: pop.querySelector('[data-ch="b"]'),
  };
  const eyeBtn = pop.querySelector('.jcp-eyedropper');

  oldBtn.style.background = initialHex;

  const ctx = {
    input,
    anchorEl,
    triggerBtn,
    pop,
    dirty: false,
  };

  const syncVisuals = ({ emitInput = false, emitChange = false, skipField = null } = {}) => {
    const rgb = hsvToRgb(state.h, state.s, state.v);
    const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
    state.hex = hex;

    svBoard.style.backgroundColor = `hsl(${state.h.toFixed(1)}, 100%, 50%)`;
    svCursor.style.left = `${(state.s * 100).toFixed(2)}%`;
    svCursor.style.top = `${((1 - state.v) * 100).toFixed(2)}%`;
    svDot.style.backgroundColor = hex;

    const huePct = (state.h / 360) * 100;
    hueThumb.style.left = `${huePct.toFixed(2)}%`;
    hueThumb.style.backgroundColor = `hsl(${state.h.toFixed(1)}, 100%, 50%)`;

    newEl.style.background = hex;
    if (skipField !== 'hex' && document.activeElement !== hexInp) {
      hexInp.value = hex.toUpperCase();
      hexInp.classList.remove('invalid');
    }
    if (skipField !== 'r' && document.activeElement !== rgbInps.r) rgbInps.r.value = String(rgb.r);
    if (skipField !== 'g' && document.activeElement !== rgbInps.g) rgbInps.g.value = String(rgb.g);
    if (skipField !== 'b' && document.activeElement !== rgbInps.b) rgbInps.b.value = String(rgb.b);

    pop.querySelectorAll('.jcp-swatch').forEach((sw) => {
      sw.classList.toggle('active', sw.dataset.hex === hex);
    });

    if (emitInput) {
      ctx.dirty = true;
      if (INPUT_VALUE_DESC && INPUT_VALUE_DESC.set) {
        INPUT_VALUE_DESC.set.call(input, hex);
      } else {
        input.value = hex;
      }
      // 同步相邻预览色块（例如 #editColorPreview / .mini-swatch-fill）
      const previewEl = anchorEl?.querySelector('.mini-swatch-fill, .color-well-swatch');
      if (previewEl) previewEl.style.background = hex;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (emitChange && ctx.dirty) {
      ctx.dirty = false;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };

  // 2D 饱和度-明度画布拖拽（支持拖出边界平滑跟踪）
  const applySvPoint = (clientX, clientY, commit = false) => {
    const rect = svBoard.getBoundingClientRect();
    state.s = clampNum((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    state.v = clampNum(1 - (clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    syncVisuals({ emitInput: true, emitChange: commit });
  };
  let svDragging = false;
  svBoard.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    svDragging = true;
    svBoard.classList.add('dragging');
    svBoard.setPointerCapture?.(e.pointerId);
    applySvPoint(e.clientX, e.clientY, false);
  });
  svBoard.addEventListener('pointermove', (e) => {
    if (!svDragging) return;
    applySvPoint(e.clientX, e.clientY, false);
  });
  const endSvDrag = (e) => {
    if (!svDragging) return;
    svDragging = false;
    svBoard.classList.remove('dragging');
    try { svBoard.releasePointerCapture?.(e.pointerId); } catch {}
    syncVisuals({ emitInput: false, emitChange: true });
  };
  svBoard.addEventListener('pointerup', endSvDrag);
  svBoard.addEventListener('pointercancel', endSvDrag);

  // 彩虹色相条拖拽
  const applyHuePoint = (clientX, commit = false) => {
    const rect = hueTrack.getBoundingClientRect();
    const frac = clampNum((clientX - rect.left) / Math.max(1, rect.width), 0, 0.9999);
    state.h = frac * 360;
    syncVisuals({ emitInput: true, emitChange: commit });
  };
  let hueDragging = false;
  hueTrack.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    hueDragging = true;
    hueTrack.classList.add('dragging');
    hueTrack.setPointerCapture?.(e.pointerId);
    applyHuePoint(e.clientX, false);
  });
  hueTrack.addEventListener('pointermove', (e) => {
    if (!hueDragging) return;
    applyHuePoint(e.clientX, false);
  });
  const endHueDrag = (e) => {
    if (!hueDragging) return;
    hueDragging = false;
    hueTrack.classList.remove('dragging');
    try { hueTrack.releasePointerCapture?.(e.pointerId); } catch {}
    syncVisuals({ emitInput: false, emitChange: true });
  };
  hueTrack.addEventListener('pointerup', endHueDrag);
  hueTrack.addEventListener('pointercancel', endHueDrag);

  // HEX 输入实时同步
  const applyHexStr = (raw, commit = false) => {
    const h = normHex6(raw);
    if (!h) {
      if (commit) hexInp.classList.add('invalid');
      return;
    }
    hexInp.classList.remove('invalid');
    const rgb = hexToRgb(h);
    const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
    state.h = hsv.s > 1e-4 ? hsv.h : state.h;
    state.s = hsv.s;
    state.v = hsv.v;
    syncVisuals({ emitInput: true, emitChange: commit, skipField: commit ? null : 'hex' });
  };
  hexInp.addEventListener('input', () => applyHexStr(hexInp.value, false));
  hexInp.addEventListener('change', () => applyHexStr(hexInp.value, true));
  hexInp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { applyHexStr(hexInp.value, true); hexInp.blur(); }
  });

  // RGB 精密数字输入
  for (const ch of ['r', 'g', 'b']) {
    const inp = rgbInps[ch];
    const applyRgbField = (commit = false) => {
      const r = clampNum(parseInt(rgbInps.r.value, 10) || 0, 0, 255);
      const g = clampNum(parseInt(rgbInps.g.value, 10) || 0, 0, 255);
      const b = clampNum(parseInt(rgbInps.b.value, 10) || 0, 0, 255);
      const hsv = rgbToHsv(r, g, b);
      state.h = hsv.s > 1e-4 ? hsv.h : state.h;
      state.s = hsv.s;
      state.v = hsv.v;
      syncVisuals({ emitInput: true, emitChange: commit, skipField: commit ? null : ch });
    };
    inp.addEventListener('input', () => applyRgbField(false));
    inp.addEventListener('change', () => applyRgbField(true));
  }

  // 点击旧色还原初始颜色
  oldBtn.addEventListener('click', () => {
    const rgb = hexToRgb(initialHex);
    const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
    state.h = hsv.h;
    state.s = hsv.s;
    state.v = hsv.v;
    syncVisuals({ emitInput: true, emitChange: true });
  });

  // 点击快捷地图学色豆
  pop.querySelectorAll('.jcp-swatch').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rgb = hexToRgb(btn.dataset.hex);
      const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
      state.h = hsv.h;
      state.s = hsv.s;
      state.v = hsv.v;
      syncVisuals({ emitInput: true, emitChange: true });
    });
  });

  // 屏幕吸管（Edge/Chrome 原生 EyeDropper API）
  if (eyeBtn && hasEyeDropper) {
    eyeBtn.addEventListener('click', async () => {
      try {
        const dropper = new window.EyeDropper();
        const res = await dropper.open();
        if (res && res.sRGBHex) {
          applyHexStr(res.sRGBHex, true);
        }
      } catch {
        // 用户按 Esc 取消吸管，静默忽略
      }
    });
  }

  closeBtn.addEventListener('click', () => closeActiveColorPicker({ commitChange: true }));

  document.body.appendChild(pop);
  syncVisuals({ emitInput: false, emitChange: false });
  positionColorPopover(anchorEl, pop);
  anchorEl?.classList.add('jcp-open');
  triggerBtn?.setAttribute('aria-expanded', 'true');
  activeColorPicker = ctx;

  requestAnimationFrame(() => {
    pop.classList.add('open');
  });
  } catch (err) {
    console.error('[JadeColorPicker] openColorPickerFor failed:', err);
  }
}

export function enhanceColorInput(inp, { label = '' } = {}) {
  if (!inp || inp.tagName !== 'INPUT' || inp.type !== 'color') return null;
  if (enhancedColorSet.has(inp)) return inp;
  enhancedColorSet.add(inp);
  bindColorGlobals();

  const hostWrap = inp.closest('.mini-swatch-wrap, .color-well') || inp.parentElement;
  const resolveTitle = () => {
    if (label) return label;
    if (inp.id === 'editColor') return '当前势力填色';
    const rowLbl = inp.closest('.color-prop-row')?.querySelector('.c-label span:last-child');
    return rowLbl ? rowLbl.textContent.trim() : '颜色拾取';
  };

  // 将原生 <input type="color"> 彻底退居不可交互的数据镜像，绝不再弹出系统白色弹窗
  inp.classList.add('jcp-native-hidden');
  inp.tabIndex = -1;
  inp.setAttribute('aria-hidden', 'true');

  // 挂载唯一、独立的 <button type="button"> 铺满色块容器（外层已全面使用 <div> 而非 <label>，零浏览器隐式劫持）
  const anchorEl = hostWrap || inp.parentElement;
  let triggerBtn = anchorEl?.querySelector(':scope > button.jcp-trigger');
  if (!triggerBtn && anchorEl) {
    anchorEl.classList.add('jcp-anchor');
    triggerBtn = document.createElement('button');
    triggerBtn.type = 'button';
    triggerBtn.className = 'jcp-trigger';
    triggerBtn.setAttribute('aria-haspopup', 'dialog');
    triggerBtn.setAttribute('aria-expanded', 'false');
    triggerBtn.setAttribute('aria-label', `选择${resolveTitle()}`);
    if (anchorEl.title) {
      triggerBtn.setAttribute('data-jtip', anchorEl.title);
      anchorEl.removeAttribute('title');
    }
    anchorEl.appendChild(triggerBtn);
  }

  if (triggerBtn) {
    triggerBtn.addEventListener('click', (e) => {
      if (triggerBtn.disabled || inp.disabled) return;
      e.preventDefault();
      e.stopPropagation();
      openColorPickerFor(inp, anchorEl, resolveTitle(), triggerBtn);
    });
  }

  return inp;
}

export function enhanceAllColorPickers(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  root.querySelectorAll('input[type="color"]').forEach((inp) => enhanceColorInput(inp));
}
