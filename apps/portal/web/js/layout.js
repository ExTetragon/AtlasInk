'use strict';

import { PORTAL_CONFIG, isExternalUrl } from './config.js';

const NAV_ITEMS = [
  { id: 'home', label: '主页', href: 'index.html' },
  { id: 'modules', label: '模块', href: 'modules.html' },
  { id: 'guide', label: '指南', href: 'guide.html' },
  { id: 'about', label: '关于', href: 'about.html' },
];

const GITHUB_SVG = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"/></svg>`;

const ARROW_UP_RIGHT_SVG = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5 11L11 5M6.5 5H11v4.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const MENU_SVG = `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M3.5 6h13M3.5 10h13M3.5 14h13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;

function renderHeader(activePage) {
  const host = document.getElementById('siteHeaderHost');
  if (!host) return;

  const jadeAttrs = isExternalUrl(PORTAL_CONFIG.jadeUrl)
    ? 'target="_blank" rel="noopener noreferrer"'
    : '';

  const navLinksHtml = NAV_ITEMS.map((item) => {
    const activeClass = item.id === activePage ? ' is-active' : '';
    const aria = item.id === activePage ? ' aria-current="page"' : '';
    return `<a class="nav-link${activeClass}" href="${item.href}"${aria}>${item.label}</a>`;
  }).join('');

  const drawerLinksHtml = NAV_ITEMS.map((item) => {
    const activeClass = item.id === activePage ? ' is-active' : '';
    const aria = item.id === activePage ? ' aria-current="page"' : '';
    return `<a class="mobile-drawer-link${activeClass}" href="${item.href}"${aria}><span>${item.label}</span><span class="mono" style="font-size:11px;color:var(--ink-3)">→</span></a>`;
  }).join('');

  host.innerHTML = `
    <header class="site-nav" id="siteNav" aria-label="主导航">
      <div class="container site-nav-inner">
        <a class="brand-link" href="index.html" aria-label="AtlasInk 首页">
          <span class="brand-dot" aria-hidden="true"></span>
          <span class="brand-name">AtlasInk</span>
          <span class="brand-divider" aria-hidden="true"></span>
          <span class="brand-tag">MAP SUITE</span>
        </a>

        <nav class="nav-links" aria-label="站点页面">${navLinksHtml}</nav>

        <div class="nav-actions">
          <a class="icon-btn" href="${PORTAL_CONFIG.repoUrl}" target="_blank" rel="noopener noreferrer" title="访问 GitHub 仓库" aria-label="GitHub 仓库">
            ${GITHUB_SVG}
          </a>
          <a class="btn btn-primary btn-sm" href="${PORTAL_CONFIG.jadeUrl}" ${jadeAttrs}>
            <span>启动 Jade</span>
            ${ARROW_UP_RIGHT_SVG}
          </a>
          <button type="button" class="icon-btn nav-menu-btn" id="navMenuBtn" aria-expanded="false" aria-controls="mobileDrawer" aria-label="展开导航菜单">
            ${MENU_SVG}
          </button>
        </div>
      </div>
    </header>
    <div class="mobile-drawer" id="mobileDrawer" aria-label="移动端导航" hidden>
      ${drawerLinksHtml}
    </div>
  `;

  const navEl = document.getElementById('siteNav');
  const menuBtn = document.getElementById('navMenuBtn');
  const drawer = document.getElementById('mobileDrawer');

  const syncScrollState = () => {
    if (!navEl) return;
    navEl.classList.toggle('is-scrolled', window.scrollY > 24);
  };
  syncScrollState();
  window.addEventListener('scroll', syncScrollState, { passive: true });

  if (menuBtn && drawer) {
    const closeDrawer = () => {
      menuBtn.setAttribute('aria-expanded', 'false');
      drawer.classList.remove('is-open');
      drawer.hidden = true;
    };
    const openDrawer = () => {
      drawer.hidden = false;
      requestAnimationFrame(() => drawer.classList.add('is-open'));
      menuBtn.setAttribute('aria-expanded', 'true');
    };

    menuBtn.addEventListener('click', () => {
      const isOpen = menuBtn.getAttribute('aria-expanded') === 'true';
      if (isOpen) closeDrawer();
      else openDrawer();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeDrawer();
    });

    window.addEventListener('resize', () => {
      if (window.innerWidth > 820) closeDrawer();
    });
  }
}

function renderFooter() {
  const host = document.getElementById('siteFooterHost');
  if (!host) return;

  const jadeAttrs = isExternalUrl(PORTAL_CONFIG.jadeUrl)
    ? 'target="_blank" rel="noopener noreferrer"'
    : '';

  host.innerHTML = `
    <footer class="site-footer">
      <div class="container footer-grid">
        <div>
          <a class="brand-link" href="index.html">
            <span class="brand-dot" aria-hidden="true"></span>
            <span class="brand-name">AtlasInk</span>
            <span class="brand-divider" aria-hidden="true"></span>
            <span class="brand-tag">GPL-3.0</span>
          </a>
          <p class="footer-brand-desc">
            面向地图创作者与历史地理爱好者的开源双引擎平台：以 Ravine 构筑精密底图，以 Jade 实时编绘与出版级渲染。
          </p>
        </div>

        <nav class="footer-nav" aria-label="页脚导航">
          <a href="index.html">主页</a>
          <a href="modules.html#jade">AtlasInk Jade</a>
          <a href="modules.html#ravine">AtlasInk Ravine</a>
          <a href="guide.html">使用指南</a>
          <a href="about.html">关于与合规</a>
          <a href="${PORTAL_CONFIG.jadeUrl}" ${jadeAttrs}>启动 Jade ↗</a>
        </nav>

        <div class="footer-right">
          <div class="footer-meta-row">
            <a class="footer-repo-link" href="${PORTAL_CONFIG.repoUrl}" target="_blank" rel="noopener noreferrer">GitHub 开源仓库</a>
            <span>·</span>
            <span class="mono">Jade v${PORTAL_CONFIG.jadeVersion}</span>
          </div>
          <div>仅提供开源制图程序，不包含原始官方 GIS 数据包与商业授权字体。</div>
        </div>
      </div>
    </footer>
  `;
}

function bindDynamicPortalLinks() {
  const jadeExternal = isExternalUrl(PORTAL_CONFIG.jadeUrl);

  document.querySelectorAll('[data-jade-link]').forEach((el) => {
    el.setAttribute('href', PORTAL_CONFIG.jadeUrl);
    if (jadeExternal) {
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    }
  });

  document.querySelectorAll('[data-repo-link]').forEach((el) => {
    el.setAttribute('href', PORTAL_CONFIG.repoUrl);
    el.setAttribute('target', '_blank');
    el.setAttribute('rel', 'noopener noreferrer');
  });

  const licenseUrl = `${PORTAL_CONFIG.repoUrl.replace(/\/+$/, '')}/blob/main/LICENSE`;
  document.querySelectorAll('[data-license-link]').forEach((el) => {
    el.setAttribute('href', licenseUrl);
    el.setAttribute('target', '_blank');
    el.setAttribute('rel', 'noopener noreferrer');
  });

  document.querySelectorAll('[data-jade-version]').forEach((el) => {
    el.textContent = `v${PORTAL_CONFIG.jadeVersion}`;
  });

  if (PORTAL_CONFIG.ravineUrl && PORTAL_CONFIG.ravineStatus === 'live') {
    document.querySelectorAll('[data-ravine-cta]').forEach((el) => {
      el.setAttribute('href', PORTAL_CONFIG.ravineUrl);
      const label = el.querySelector('[data-ravine-cta-label]');
      if (label) label.textContent = '启动 Ravine →';
    });
  }
}

function bindPipelineHover() {
  const grid = document.getElementById('pipelineGrid');
  if (!grid) return;

  const cards = grid.querySelectorAll('[data-pipe-step]');
  cards.forEach((card) => {
    const step = card.getAttribute('data-pipe-step');
    const enter = () => {
      grid.classList.remove('is-step-1', 'is-step-2', 'is-step-3');
      grid.classList.add(`is-step-${step}`);
    };
    const leave = () => {
      grid.classList.remove('is-step-1', 'is-step-2', 'is-step-3');
    };
    card.addEventListener('mouseenter', enter);
    card.addEventListener('focusin', enter);
    card.addEventListener('mouseleave', leave);
    card.addEventListener('focusout', leave);
  });
}

export function initPortalLayout(activePage = 'home') {
  renderHeader(activePage);
  renderFooter();
  bindDynamicPortalLinks();
  bindPipelineHover();
}
