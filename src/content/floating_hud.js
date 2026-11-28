/**
 * Compact, unobtrusive floating toggle HUD + safe keyboard shortcuts (Alt+K, Alt+B).
 * Adapts automatically to GitHub's native Light/Dark color tokens.
 */

export class FloatingHud {
  constructor(callbacks) {
    this.callbacks = callbacks;
    this.root = null;
    this.statusBtn = null;
    this.bilingualBtn = null;
    this.isEnabled = true;
    this.isBilingual = false;
    this.visible = true;
    this._onKeyDown = this._handleKeyDown.bind(this);
  }

  mount() {
    if (this.root && this.root.isConnected) return;
    if (!document.body) return;

    const root = document.createElement('div');
    root.className = 'ghko-hud';
    root.setAttribute('data-ghko-ignore', 'true');
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'GitHub 한글 터보 컨트롤');

    root.innerHTML = `
      <button type="button" class="ghko-hud-main" data-action="toggle" title="한글/원문 즉시 전환 (Alt+K)">
        <span class="ghko-hud-dot"></span>
        <span class="ghko-hud-label">한글</span>
      </button>
      <button type="button" class="ghko-hud-sub" data-action="bilingual" title="본문 병기 모드 전환 (Alt+B)">병기</button>
    `;

    root.addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-action]');
      if (!btn) return;
      ev.preventDefault();
      ev.stopPropagation();
      const action = btn.getAttribute('data-action');
      if (action === 'toggle') {
        this.callbacks.onToggleEnabled?.();
      } else if (action === 'bilingual') {
        this.callbacks.onToggleBilingual?.();
      }
    });

    this.root = root;
    this.statusBtn = root.querySelector('.ghko-hud-main');
    this.bilingualBtn = root.querySelector('.ghko-hud-sub');
    document.body.appendChild(root);
    this.update({ enabled: this.isEnabled, bilingual: this.isBilingual, visible: this.visible });
    window.addEventListener('keydown', this._onKeyDown, false);
  }

  update({ enabled, bilingual, visible }) {
    if (typeof enabled === 'boolean') this.isEnabled = enabled;
    if (typeof bilingual === 'boolean') this.isBilingual = bilingual;
    if (typeof visible === 'boolean') this.visible = visible;

    if (!this.root) return;
    this.root.style.display = this.visible ? 'inline-flex' : 'none';
    this.root.classList.toggle('is-paused', !this.isEnabled);

    const label = this.root.querySelector('.ghko-hud-label');
    if (label) {
      label.textContent = this.isEnabled ? '한글' : 'EN';
    }
    if (this.bilingualBtn) {
      this.bilingualBtn.classList.toggle('is-active', this.isBilingual);
      this.bilingualBtn.style.display = this.isEnabled ? 'inline-flex' : 'none';
    }
  }

  _handleKeyDown(ev) {
    // Never hijack typing inside inputs, textareas, or contenteditable editors!
    const target = ev.target;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }

    if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
      const code = ev.code;
      if (code === 'KeyK') {
        ev.preventDefault();
        this.callbacks.onToggleEnabled?.();
      } else if (code === 'KeyB') {
        ev.preventDefault();
        this.callbacks.onToggleBilingual?.();
      }
    }
  }

  destroy() {
    window.removeEventListener('keydown', this._onKeyDown, false);
    if (this.root && this.root.isConnected) {
      this.root.remove();
    }
    this.root = null;
  }
}
