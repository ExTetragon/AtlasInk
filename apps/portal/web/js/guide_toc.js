'use strict';

// AtlasInk Portal — 指南页目录滚动高亮与代码块一键复制（guide_toc.js）

async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  document.body.removeChild(ta);
}

function initCodeCopyButtons() {
  document.querySelectorAll('[data-copy-btn]').forEach((btn) => {
    const block = btn.closest('.code-block');
    const codeEl = block ? block.querySelector('pre code') : null;
    if (!codeEl) return;

    let resetTimer = 0;
    btn.addEventListener('click', async () => {
      try {
        await copyText(codeEl.textContent || '');
        btn.textContent = '已复制 ✓';
        btn.classList.add('is-copied');
        clearTimeout(resetTimer);
        resetTimer = window.setTimeout(() => {
          btn.textContent = '复制';
          btn.classList.remove('is-copied');
        }, 1800);
      } catch {
        btn.textContent = '复制失败';
        clearTimeout(resetTimer);
        resetTimer = window.setTimeout(() => {
          btn.textContent = '复制';
        }, 1800);
      }
    });
  });
}

function initTocHighlight() {
  const tocLinks = Array.from(document.querySelectorAll('.guide-toc-link[href^="#"]'));
  const sections = tocLinks
    .map((link) => {
      const id = link.getAttribute('href').slice(1);
      return document.getElementById(id);
    })
    .filter(Boolean);

  if (!tocLinks.length || !sections.length) return;

  const setActive = (id) => {
    tocLinks.forEach((link) => {
      const hit = link.getAttribute('href') === `#${id}`;
      link.classList.toggle('is-active', hit);
      if (hit) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  };

  // URL 带初始 hash 时优先高亮对应章节
  const initialHash = window.location.hash ? window.location.hash.slice(1) : '';
  if (initialHash && sections.some((s) => s.id === initialHash)) {
    setActive(initialHash);
  } else {
    setActive(sections[0].id);
  }

  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length) {
          setActive(visible[0].target.id);
        }
      },
      {
        rootMargin: '-92px 0px -58% 0px',
        threshold: 0.05,
      }
    );
    sections.forEach((sec) => observer.observe(sec));
  }

  tocLinks.forEach((link) => {
    link.addEventListener('click', () => {
      const id = link.getAttribute('href').slice(1);
      setActive(id);
    });
  });
}

export function initGuidePage() {
  initCodeCopyButtons();
  initTocHighlight();
}
