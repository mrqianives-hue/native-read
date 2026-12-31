const HOST_ID = 'native-read-overlay-host';

const GLYPHS = {
  info: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 6.2C10.2 4.7 7.9 4.2 5 4.7v11.6c2.9-.5 5.2 0 7 1.5 1.8-1.5 4.1-2 7-1.5V4.7c-2.9-.5-5.2 0-7 1.5Z"/><path d="M12 6.2v11.6"/></svg>`,
  success: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5.5 12.5 4.1 4.1 8.9-9.2"/></svg>`,
  warn: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4.2 3.8 18.6h16.4L12 4.2Z"/><path d="M12 9.5v4.2"/><path d="M12 16.3h.01"/></svg>`,
  error: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.4"/><path d="M12 7.8v4.7"/><path d="M12 15.9h.01"/></svg>`,
};

const CLOSE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg>`;
const GEAR_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.2a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.2a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.2a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1h.2a2 2 0 1 1 0 4h-.2a1.7 1.7 0 0 0-1.5 1Z"/></svg>`;

const OVERLAY_CSS = `
:host { color-scheme: dark; }
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
.nr-root[hidden] { display: none !important; }
.nr-root {
  width: min(348px, calc(100vw - 24px));
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  font-size: 14px;
  line-height: 1.45;
  color: #f6f2e8;
  animation: nr-enter .24s cubic-bezier(.2,.9,.3,1) both;
}
.nr-card {
  position: relative;
  overflow: hidden;
  padding: 14px 14px 12px;
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, .13);
  background:
    radial-gradient(120% 130% at 100% 0%, rgba(243, 199, 119, .16), transparent 46%),
    linear-gradient(160deg, #172a21 0%, #10201a 100%);
  box-shadow: 0 20px 48px rgba(6, 18, 13, .32), 0 3px 10px rgba(6, 18, 13, .22), inset 0 1px 0 rgba(255, 255, 255, .08);
}
.nr-main { display: flex; align-items: flex-start; gap: 11px; }
.nr-mark {
  flex: none;
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border-radius: 11px;
  color: #fbf8ef;
  background: linear-gradient(145deg, #328765 0%, #1b5a42 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .24), 0 4px 10px rgba(4, 18, 12, .28);
}
.nr-mark svg { width: 20px; height: 20px; display: block; }
.nr-mark[data-tone="warn"], .nr-mark[data-tone="error"] {
  color: #1c261f;
  background: linear-gradient(145deg, #f6d18d 0%, #e7a94d 100%);
}
.nr-mark[data-tone="loading"] svg { display: none; }
.nr-mark[data-tone="loading"]::after {
  content: "";
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, .28);
  border-top-color: #ffffff;
  animation: nr-spin .8s linear infinite;
}
.nr-copy { flex: 1; min-width: 0; padding-top: 1px; }
.nr-title { font-weight: 650; font-size: 14.5px; letter-spacing: .01em; color: #fbf8ef; }
.nr-detail { margin-top: 3px; font-size: 12.5px; line-height: 1.55; color: rgba(246, 242, 232, .69); overflow-wrap: anywhere; }
.nr-close {
  flex: none;
  width: 26px;
  height: 26px;
  margin: -2px -4px 0 0;
  padding: 0;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: rgba(246, 242, 232, .55);
  cursor: pointer;
}
.nr-close:hover { background: rgba(255, 255, 255, .09); color: #fff; }
.nr-close svg { width: 15px; height: 15px; }
.nr-progress { height: 4px; margin: 11px 0 0 45px; border-radius: 99px; overflow: hidden; background: rgba(255, 255, 255, .12); }
.nr-progress-bar { height: 100%; width: 0%; border-radius: inherit; background: linear-gradient(90deg, #e7b66a, #f8dda9); transition: width .35s ease; }
.nr-actions { display: flex; align-items: center; gap: 8px; margin-top: 12px; padding-left: 45px; }
.nr-actions[hidden] { display: none; }
.nr-spacer { flex: 1; }
.nr-btn {
  appearance: none;
  border: 0;
  border-radius: 9px;
  padding: 7px 12px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  white-space: nowrap;
  transition: transform .12s ease, background .12s ease, border-color .12s ease;
}
.nr-btn:active { transform: translateY(1px); }
.nr-btn-primary { color: #1a2a22; background: #f4c877; box-shadow: inset 0 1px 0 rgba(255, 255, 255, .35); }
.nr-btn-primary:hover { background: #ffd88f; }
.nr-btn-ghost { color: rgba(246, 242, 232, .9); background: transparent; border: 1px solid rgba(246, 242, 232, .2); padding: 6px 11px; }
.nr-btn-ghost:hover { background: rgba(255, 255, 255, .08); border-color: rgba(246, 242, 232, .32); }
.nr-btn:disabled { opacity: .55; cursor: default; transform: none; }
.nr-btn-ghost:disabled:hover { background: transparent; border-color: rgba(246, 242, 232, .2); }
.nr-icon-btn {
  appearance: none;
  flex: none;
  width: 30px;
  height: 30px;
  padding: 0;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: rgba(246, 242, 232, .58);
  cursor: pointer;
}
.nr-icon-btn:hover { background: rgba(255, 255, 255, .09); color: #fff; }
.nr-icon-btn svg { width: 16px; height: 16px; }
.nr-close:focus-visible, .nr-btn:focus-visible, .nr-icon-btn:focus-visible { outline: 2px solid #f4c877; outline-offset: 2px; }
@keyframes nr-spin { to { transform: rotate(360deg); } }
@keyframes nr-enter { from { opacity: 0; transform: translateY(8px) scale(.985); } to { opacity: 1; transform: translateY(0) scale(1); } }
@media (max-width: 480px) {
  .nr-root { width: calc(100vw - 24px); }
}
@media (prefers-reduced-motion: reduce) {
  .nr-root { animation: none; }
  .nr-progress-bar { transition: none; }
  .nr-mark[data-tone="loading"]::after { animation-duration: 1.8s; }
  .nr-btn { transition: none; }
}
`;

function mountOverlay() {
  // Reuse would risk stacking listeners from an earlier content-script
  // context (for example after an extension reload), so always start fresh.
  for (const existing of document.querySelectorAll(`[data-native-read-overlay="${HOST_ID}"]`)) {
    existing.remove();
  }

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.setAttribute('data-native-read-overlay', HOST_ID);
  host.style.cssText = [
    'all: initial',
    'position: fixed',
    'right: 20px',
    'bottom: 20px',
    'z-index: 2147483647',
    'display: block',
    'pointer-events: auto',
  ].join(' !important; ');
  host.style.setProperty('position', 'fixed', 'important');

  const shadow = host.attachShadow({ mode: 'open' });
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(OVERLAY_CSS);
    shadow.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = OVERLAY_CSS;
    shadow.appendChild(style);
  }
  const content = document.createElement('div');
  content.innerHTML = `
    <div class="nr-root" hidden>
      <div class="nr-card">
        <div class="nr-main">
          <div class="nr-mark" data-tone="info" aria-hidden="true"><span class="nr-glyph">${GLYPHS.info}</span></div>
          <div class="nr-copy">
            <div class="nr-title"></div>
            <div class="nr-detail"></div>
          </div>
          <button type="button" class="nr-close" data-role="close" aria-label="关闭提示" title="关闭">${CLOSE_ICON}</button>
        </div>
        <div class="nr-progress" data-role="progress" hidden><div class="nr-progress-bar"></div></div>
        <div class="nr-actions" data-role="actions">
          <button type="button" class="nr-btn nr-btn-primary" data-role="primary" hidden></button>
          <button type="button" class="nr-btn nr-btn-ghost" data-role="secondary" hidden></button>
          <button type="button" class="nr-btn nr-btn-ghost" data-role="archive" hidden></button>
          <span class="nr-spacer"></span>
          <button type="button" class="nr-icon-btn" data-role="settings" aria-label="打开设置" title="打开设置" hidden>${GEAR_ICON}</button>
        </div>
      </div>
    </div>`;
  shadow.appendChild(content.firstElementChild);

  const target = document.body || document.documentElement;
  target.appendChild(host);
  return host;
}

export function createOverlay() {
  let host = null;
  let shadow = null;
  let handlers = {};
  let visible = false;

  function ensureHost() {
    if (!host || !host.isConnected) {
      host = mountOverlay();
      shadow = host.shadowRoot;
      bind();
    }
  }

  function qs(role) {
    return shadow.querySelector(`[data-role="${role}"]`);
  }

  function bind() {
    qs('primary').addEventListener('click', () => handlers.primary?.());
    qs('secondary').addEventListener('click', () => handlers.secondary?.());
    qs('archive').addEventListener('click', () => handlers.archive?.());
    qs('settings').addEventListener('click', () => handlers.settings?.());
    qs('close').addEventListener('click', () => {
      if (handlers.close) handlers.close();
      else api.hide();
    });
  }

  function show(config) {
    ensureHost();
    handlers = {
      primary: config.primary?.onClick || null,
      secondary: config.secondary?.onClick || null,
      archive: config.archive?.onClick || null,
      settings: config.settings?.onClick || null,
      close: config.close?.onClick || null,
    };

    const root = shadow.querySelector('.nr-root');
    const mark = shadow.querySelector('.nr-mark');
    const glyph = shadow.querySelector('.nr-glyph');
    const title = shadow.querySelector('.nr-title');
    const detail = shadow.querySelector('.nr-detail');
    const progress = qs('progress');
    const bar = progress.querySelector('.nr-progress-bar');
    const primary = qs('primary');
    const secondary = qs('secondary');
    const archive = qs('archive');
    const settings = qs('settings');
    const close = qs('close');
    const actions = qs('actions');

    const tone = config.tone || 'info';
    mark.setAttribute('data-tone', tone);
    glyph.innerHTML = GLYPHS[tone] || GLYPHS.info;
    title.textContent = config.title || '';
    detail.textContent = config.detail || '';
    root.setAttribute('role', tone === 'error' || tone === 'warn' ? 'alert' : 'status');
    root.setAttribute('aria-live', tone === 'error' || tone === 'warn' ? 'assertive' : 'polite');

    if (config.progress) {
      progress.hidden = false;
      const total = Math.max(1, config.progress.total || 1);
      const pct = Math.max(4, Math.min(100, Math.round((config.progress.done / total) * 100)));
      bar.style.width = `${pct}%`;
    } else {
      progress.hidden = true;
      bar.style.width = '0%';
    }

    const setupButton = (button, action) => {
      if (!action || !action.label) {
        button.hidden = true;
        button.textContent = '';
        return;
      }
      button.hidden = false;
      button.textContent = action.label;
    };

    setupButton(primary, config.primary);
    setupButton(secondary, config.secondary);
    setupButton(archive, config.archive);
    archive.disabled = Boolean(config.archive?.disabled);
    settings.hidden = !config.settings;
    if (config.settings) {
      settings.setAttribute('aria-label', config.settings.label || '打开设置');
      settings.title = config.settings.label || '打开设置';
    }
    close.hidden = !config.close;
    actions.hidden = primary.hidden && secondary.hidden && archive.hidden && settings.hidden;

    root.hidden = false;
    if (!visible) {
      root.style.animation = 'none';
      // Restart the entrance animation when the overlay comes back.
      void root.offsetWidth;
      root.style.animation = '';
    }
    visible = true;
  }

  const api = {
    showLoadingWithCancel({ languageLabel, onCancel }) {
      show({
        tone: 'loading',
        title: `正在改写为${languageLabel}`,
        detail: '正在读取页面正文…',
        progress: { done: 0, total: 1 },
        secondary: { label: '取消', onClick: onCancel },
      });
    },
    updateProgress({ done, total }) {
      if (!visible || !shadow) return;
      const progress = qs('progress');
      const bar = progress.querySelector('.nr-progress-bar');
      const detail = shadow.querySelector('.nr-detail');
      progress.hidden = false;
      const safeTotal = Math.max(1, total || 1);
      const clampedDone = Math.max(0, Math.min(done, safeTotal));
      bar.style.width = `${Math.max(4, Math.round((clampedDone / safeTotal) * 100))}%`;
      detail.textContent = `正在改写页面正文 · ${clampedDone} / ${safeTotal} 组`;
    },
    showTranslated({
      languageLabel,
      units,
      partial = false,
      failed = 0,
      fromArchive = false,
      archived = false,
      missed = 0,
      archiveError = '',
      onRestore,
      onRetry,
      onSettings,
      onArchive,
    }) {
      let title;
      let detail;
      if (fromArchive) {
        title = missed > 0 ? '已从本地归档还原大部分' : '已从本地归档还原';
        detail = missed > 0
          ? `已还原 ${units} 处正文；还有 ${missed} 处页面内容与归档不一致，已保留原文。`
          : `已还原 ${units} 处正文，没有调用翻译服务。`;
      } else {
        title = partial ? `大部分已译为${languageLabel}` : `已译为${languageLabel}`;
        detail = partial
          ? `已改写 ${units} 处；还有 ${failed} 组没有成功，失败的部分保留原文。`
          : `已改写 ${units} 处正文，代码、链接和排版保持原样。`;
        if (archived) detail += '已保存到本地归档，下次打开会自动还原。';
        if (archiveError) detail += `归档保存失败：${archiveError}`;
      }

      let archive = null;
      if (!fromArchive) {
        if (archived) archive = { label: '已归档', disabled: true };
        else if (onArchive) archive = { label: '保存归档', onClick: onArchive };
      }

      show({
        tone: fromArchive ? (missed > 0 ? 'warn' : 'success') : (partial ? 'warn' : 'success'),
        title,
        detail,
        primary: { label: '还原原文', onClick: onRestore },
        secondary: fromArchive ? { label: '重新翻译', onClick: onRetry } : (partial ? { label: '重试', onClick: onRetry } : null),
        archive,
        settings: onSettings ? { label: '打开设置', onClick: onSettings } : null,
      });
    },
    showError({ title, detail, tone = 'error', primary, secondary, onSettings }) {
      show({
        tone,
        title,
        detail,
        primary,
        secondary,
        settings: onSettings ? { label: '打开设置', onClick: onSettings } : null,
        close: { onClick: () => api.hide() },
      });
    },
    showNotice({ title, detail, onClose }) {
      show({
        tone: 'info',
        title,
        detail,
        primary: { label: '知道了', onClick: onClose || (() => api.hide()) },
      });
    },
    hide() {
      if (shadow) {
        const root = shadow.querySelector('.nr-root');
        if (root) root.hidden = true;
      }
      if (host?.isConnected) host.remove();
      host = null;
      shadow = null;
      visible = false;
      handlers = {};
    },
    isVisible() {
      return visible;
    },
  };

  return api;
}
