/* Assets chargés à la demande ------------------------------------------- */

/** Version des assets embarqués, lue sur l'URL de ce script. */
function hwAssetVersion() {
  if (hwAssetVersion._v !== undefined) return hwAssetVersion._v;
  let v = '';
  try {
    const src = (document.currentScript && document.currentScript.src) || '';
    v = new URL(src, location.href).searchParams.get('v') || '';
  } catch (_) {}
  if (!v) {
    const el = document.querySelector('script[src*="/static/app.js"]');
    if (el) {
      try {
        v = new URL(el.src, location.href).searchParams.get('v') || '';
      } catch (_) {}
    }
  }
  hwAssetVersion._v = v;
  return v;
}

const hwPendingAssets = {};

function hwLoadAsset(url, kind) {
  if (hwPendingAssets[url]) return hwPendingAssets[url];
  hwPendingAssets[url] = new Promise((resolve, reject) => {
    const el =
      kind === 'css'
        ? Object.assign(document.createElement('link'), { rel: 'stylesheet', href: url })
        : Object.assign(document.createElement('script'), { src: url });
    el.addEventListener('load', () => resolve());
    el.addEventListener('error', () => reject(new Error(`asset: ${url}`)));
    document.head.appendChild(el);
  });
  return hwPendingAssets[url];
}

/**
 * Quill ne sert qu'à la rédaction HTML : 230 Ko hors du chemin critique,
 * chargés à la première ouverture d'un éditeur.
 */
function ensureQuill() {
  if (typeof Quill !== 'undefined') return Promise.resolve();
  const v = hwAssetVersion();
  const q = v ? `?v=${encodeURIComponent(v)}` : '';
  return Promise.all([
    hwLoadAsset(`/static/vendor/quill.snow.css${q}`, 'css'),
    hwLoadAsset(`/static/vendor/quill.js${q}`, 'js'),
  ]);
}

/* Icônes Lucide : rendu scopé et idempotent ------------------------------ */

/**
 * `lucide.createIcons()` rescanne tout le document ET reconstruit les icônes
 * déjà rendues (le `<svg>` produit conserve `data-lucide`). Sur une liste de
 * 50 messages — plus de 300 icônes — chaque appel recrée donc tout le DOM des
 * icônes, plusieurs fois par action à cause des appels empilés.
 *
 * On marque les icônes traitées et on sait se limiter à un sous-arbre, en
 * réutilisant `lucide.icons` et `lucide.createElement` (API publiques).
 */
const HW_ICON_DONE = 'data-hw-icon';

function hwIconPascal(name) {
  return name.replace(/(\w)(\w*)(_|-|\s*)/g, (_m, head, tail) => head.toUpperCase() + tail.toLowerCase());
}

function hwRenderIcons(root) {
  const lu = window.lucide;
  if (!lu || !lu.icons || typeof lu.createElement !== 'function') return 0;

  const scope = root && typeof root.querySelectorAll === 'function' ? root : document;
  const sel = `[data-lucide]:not([${HW_ICON_DONE}])`;
  const targets = [];
  if (scope.matches && scope.matches(sel)) targets.push(scope);
  scope.querySelectorAll(sel).forEach((el) => targets.push(el));

  let done = 0;
  targets.forEach((el) => {
    const name = el.getAttribute('data-lucide');
    if (!name) return;
    const node = lu.icons[hwIconPascal(name)];
    if (!node) return;
    const [tag, baseAttrs, children] = node;
    const attrs = { ...baseAttrs };
    for (const a of el.attributes) attrs[a.name] = a.value;
    attrs['data-lucide'] = name;
    attrs[HW_ICON_DONE] = '1';
    attrs.class = `lucide lucide-${name} ${el.getAttribute('class') || ''}`
      .trim()
      .split(/\s+/)
      .filter((c, i, all) => c && all.indexOf(c) === i)
      .join(' ');
    const svg = lu.createElement([tag, attrs, children]);
    if (el.parentNode) {
      el.parentNode.replaceChild(svg, el);
      done += 1;
    }
  });
  return done;
}

/** Remplace le contenu d’un conteneur par une seule icône Lucide (aperçu fiable). */
function hwPaintLucide(container, name) {
  if (!container) return;
  const n = String(name || '').trim() || 'circle-user';
  container.replaceChildren();
  const i = document.createElement('i');
  i.setAttribute('data-lucide', n);
  i.setAttribute('aria-hidden', 'true');
  container.appendChild(i);
  hwRenderIcons(container);
}

/**
 * Les appels `lucide.createIcons()` sont dispersés dans les templates et les
 * expressions Alpine. Plutôt que de les réécrire un par un, on redirige
 * l'entrée publique vers la version scopée ; la signature d'origine reste
 * disponible pour un appel explicitement paramétré.
 */
(function hwInstallIconShim() {
  const lu = window.lucide;
  if (!lu || lu.__hwScoped) return;
  if (!lu.icons || typeof lu.createElement !== 'function') return;
  const original = lu.createIcons;
  lu.__hwScoped = true;
  lu.createIcons = function hwCreateIcons(arg) {
    if (arg && arg.nodeType === 1) return hwRenderIcons(arg);
    const configured = arg && typeof arg === 'object' && (arg.icons || arg.nameAttr || arg.attrs);
    if (configured) return original.call(lu, arg);
    return hwRenderIcons(document);
  };
})();

/* Barre de progression globale ------------------------------------------ */

/**
 * Indicateur unique pour toute requête en vol, HTMX comme `fetch`.
 *
 * Un délai de grâce évite le clignotement sur les réponses immédiates
 * (fragments servis depuis le cache), et la progression tend vers 92 % sans
 * jamais l'atteindre : on ne connaît pas la durée réelle d'un appel CLI.
 */
const HWProgress = (() => {
  const GRACE_MS = 120;
  const TICK_MS = 180;
  const CEILING = 92;

  let el = null;
  let active = 0;
  let pct = 0;
  let graceTimer = null;
  let tickTimer = null;
  let hideTimer = null;

  function bar() {
    if (el && el.isConnected) return el;
    el = document.createElement('div');
    el.className = 'hw-progress';
    el.setAttribute('aria-hidden', 'true');
    document.body.appendChild(el);
    return el;
  }

  function paint() {
    bar().style.width = `${pct}%`;
  }

  function show() {
    pct = 8;
    bar().classList.add('is-active');
    paint();
    clearInterval(tickTimer);
    tickTimer = setInterval(() => {
      pct += (CEILING - pct) * 0.14;
      paint();
    }, TICK_MS);
  }

  function finish() {
    clearTimeout(graceTimer);
    graceTimer = null;
    clearInterval(tickTimer);
    tickTimer = null;
    // Jamais affichée : la requête a répondu dans le délai de grâce.
    if (!el || !el.classList.contains('is-active')) {
      if (el) el.style.width = '0';
      pct = 0;
      return;
    }
    pct = 100;
    paint();
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (active > 0) return;
      const b = bar();
      b.classList.remove('is-active');
      setTimeout(() => {
        if (active === 0) {
          pct = 0;
          b.style.width = '0';
        }
      }, 280);
    }, 180);
  }

  return {
    begin() {
      active += 1;
      if (active !== 1) return;
      clearTimeout(hideTimer);
      hideTimer = null;
      clearTimeout(graceTimer);
      graceTimer = setTimeout(() => {
        graceTimer = null;
        if (active > 0) show();
      }, GRACE_MS);
    },
    end() {
      active = Math.max(0, active - 1);
      if (active === 0) finish();
    },
    /** Encadre une promesse par begin/end, quoi qu'il arrive. */
    async track(promise) {
      this.begin();
      try {
        return await promise;
      } finally {
        this.end();
      }
    },
  };
})();

window.HWProgress = HWProgress;

/* Requêtes HTMX en vol : un seul compteur, dédupliqué par XHR. */
const hwTrackedXhr = new WeakMap();

document.addEventListener('htmx:beforeRequest', (ev) => {
  const xhr = ev.detail && ev.detail.xhr;
  if (xhr) {
    if (hwTrackedXhr.has(xhr)) return;
    hwTrackedXhr.set(xhr, true);
  }
  HWProgress.begin();
});

/** Propage le filtre « non lus » sur toutes les requêtes liste enveloppes. */
document.addEventListener('htmx:configRequest', (ev) => {
  const target = ev.detail && ev.detail.target;
  if (!target || target.id !== 'envelope-list') return;
  const hid = document.getElementById('mail-unread-only');
  if (!hid) return;
  if (hid.value === '1') {
    ev.detail.parameters.unread_only = '1';
  } else if (ev.detail.parameters && 'unread_only' in ev.detail.parameters) {
    delete ev.detail.parameters.unread_only;
  }
});

function hwRequestSettled(ev) {
  const xhr = ev.detail && ev.detail.xhr;
  if (xhr) {
    if (!hwTrackedXhr.has(xhr)) return;
    hwTrackedXhr.delete(xhr);
  }
  HWProgress.end();
}

['htmx:afterRequest', 'htmx:sendError', 'htmx:timeout', 'htmx:abort'].forEach((name) =>
  document.addEventListener(name, hwRequestSettled),
);

/* Filet de sécurité : une requête en échec ne produit aucun swap, les zones
   marquées occupées resteraient figées sur leur squelette. */
['htmx:responseError', 'htmx:sendError', 'htmx:timeout', 'htmx:abort'].forEach((name) =>
  document.addEventListener(name, () => {
    ['message-pane', 'envelope-list'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el || !el.hasAttribute('aria-busy')) return;
      el.removeAttribute('aria-busy');
      if (el.querySelector('.hw-skeleton')) {
        el.innerHTML =
          '<div class="empty-list"><p class="muted">Échec du chargement</p></div>';
      }
    });
    document
      .querySelectorAll('.envelope.is-opening, .envelope.is-pending')
      .forEach((el) => el.classList.remove('is-opening', 'is-pending'));
  }),
);

function contactsPage() {
  const emptyForm = () => ({
    id: '',
    book: '',
    name: '',
    nickname: '',
    email: '',
    tel: '',
    org: '',
    title: '',
    street: '',
    city: '',
    region: '',
    postal: '',
    country: '',
    url: '',
    note: '',
  });
  return {
    openForm: false,
    editMode: false,
    selected: null,
    detail: null,
    detailBusy: false,
    qLive: '',
    resolveBusy: false,
    resolveError: '',
    photoPreview: '',
    clearPhoto: false,
    form: emptyForm(),
    get visibleCount() {
      const q = this.qLive;
      const list = this.$refs && this.$refs.list;
      if (!list) return 0;
      let n = 0;
      list.querySelectorAll('.contact-row').forEach((el) => {
        if (this.rowVisible(el)) n += 1;
      });
      void q;
      return n;
    },
    rowVisible(el) {
      const q = (this.qLive || '').trim().toLowerCase();
      if (!q || !el || !el.dataset) return true;
      const hay = [
        el.dataset.name || '',
        el.dataset.email || '',
        el.dataset.tel || '',
        el.dataset.book || '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    },
    selectFromEl(el) {
      if (!el || !el.dataset) return;
      this.resolveError = '';
      this.detail = null;
      this.selected = {
        id: el.dataset.id || '',
        name: el.dataset.name || '',
        email: el.dataset.email || '',
        tel: el.dataset.tel || '',
        book: el.dataset.book || '',
        book_ref: el.dataset.bookRef || '',
        initial: el.dataset.initial || '?',
      };
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
      });
      this.loadDetail();
    },
    isSelected(el) {
      if (!this.selected || !el || !el.dataset) return false;
      return (
        this.selected.email === (el.dataset.email || '') &&
        this.selected.id === (el.dataset.id || '')
      );
    },
    async loadDetail() {
      if (!this.selected) return;
      await this.ensureRemoteIds();
      if (!this.selected.id || !this.selected.book_ref) {
        // Fallback minimal depuis la liste (card list = FN/EMAIL/TEL)
        this.detail = {
          name: this.selected.name,
          email: this.selected.email,
          emails: this.selected.email ? [this.selected.email] : [],
          tel: this.selected.tel,
          tels: this.selected.tel ? [this.selected.tel] : [],
          avatar_url: '',
        };
        return;
      }
      this.detailBusy = true;
      this.resolveError = '';
      try {
        const qs =
          'book=' +
          encodeURIComponent(this.selected.book_ref) +
          '&id=' +
          encodeURIComponent(this.selected.id) +
          '&email=' +
          encodeURIComponent(this.selected.email || '');
        const res = await fetch('/api/contacts/detail?' + qs);
        const data = await res.json();
        if (data.error) {
          this.resolveError = data.error;
          this.detail = {
            name: this.selected.name,
            email: this.selected.email,
            emails: this.selected.email ? [this.selected.email] : [],
            tel: this.selected.tel,
            tels: this.selected.tel ? [this.selected.tel] : [],
            avatar_url: '',
          };
          return;
        }
        this.detail = data;
        if (data.name) this.selected.name = data.name;
        if (data.email) this.selected.email = data.email;
        if (data.tel) this.selected.tel = data.tel;
        if (data.name || data.email) {
          this.selected.initial = (
            (data.name || data.email || '?').charAt(0) || '?'
          ).toUpperCase();
        }
      } catch (e) {
        this.resolveError = e.message || String(e);
      } finally {
        this.detailBusy = false;
      }
    },
    openCreateModal() {
      this.editMode = false;
      this.form = emptyForm();
      this.photoPreview = '';
      this.clearPhoto = false;
      this.openForm = true;
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
      });
    },
    onPhotoPick(ev) {
      const file = ev && ev.target && ev.target.files && ev.target.files[0];
      if (!file) return;
      this.clearPhoto = false;
      const url = URL.createObjectURL(file);
      if (this.photoPreview && this.photoPreview.startsWith('blob:')) {
        try { URL.revokeObjectURL(this.photoPreview); } catch (_) {}
      }
      this.photoPreview = url;
    },
    async ensureRemoteIds() {
      if (!this.selected) return false;
      if (this.selected.id && this.selected.book_ref) return true;
      const email = (this.selected.email || '').trim();
      if (!email) {
        this.resolveError = 'Email manquant';
        return false;
      }
      this.resolveBusy = true;
      this.resolveError = '';
      try {
        const res = await fetch(
          '/api/contacts/resolve?email=' + encodeURIComponent(email)
        );
        const data = await res.json();
        if (data.error || !data.id || !data.book) {
          this.resolveError =
            data.error || 'Contact distant introuvable — rafraîchissez les contacts';
          return false;
        }
        this.selected.id = data.id;
        this.selected.book_ref = data.book;
        if (data.name) this.selected.name = data.name;
        if (data.tel) this.selected.tel = data.tel;
        const row = document.querySelector(
          '.contact-row[data-email="' + CSS.escape(email) + '"]'
        );
        if (row) {
          row.dataset.id = data.id;
          row.dataset.bookRef = data.book;
          if (data.tel) row.dataset.tel = data.tel;
        }
        return true;
      } catch (e) {
        this.resolveError = e.message || String(e);
        return false;
      } finally {
        this.resolveBusy = false;
      }
    },
    formFromDetail() {
      const d = this.detail || {};
      const s = this.selected || {};
      return {
        id: s.id || '',
        book: s.book_ref || '',
        name: d.name || s.name || '',
        nickname: d.nickname || '',
        email: d.email || s.email || '',
        tel: d.tel || s.tel || '',
        org: d.org || '',
        title: d.title || '',
        street: d.street || '',
        city: d.city || '',
        region: d.region || '',
        postal: d.postal || '',
        country: d.country || '',
        url: d.url || '',
        note: d.note || '',
      };
    },
    async openEditModal() {
      if (!this.selected) return;
      const ok = await this.ensureRemoteIds();
      if (!ok) return;
      if (!this.detail) await this.loadDetail();
      this.editMode = true;
      this.form = this.formFromDetail();
      this.clearPhoto = false;
      if (this.photoPreview && this.photoPreview.startsWith('blob:')) {
        try { URL.revokeObjectURL(this.photoPreview); } catch (_) {}
      }
      this.photoPreview = (this.detail && this.detail.avatar_url) || '';
      this.openForm = true;
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
      });
    },
    closeForm() {
      this.openForm = false;
      this.editMode = false;
      this.clearPhoto = false;
      if (this.photoPreview && this.photoPreview.startsWith('blob:')) {
        try { URL.revokeObjectURL(this.photoPreview); } catch (_) {}
      }
      this.photoPreview = '';
    },
  };
}

function aiSettings(opts) {
  opts = opts || {};
  return {
    provider: opts.provider || 'ollama',
    model: opts.model || 'gemini-2.5-flash',
    models: opts.models || [],
    scanning: false,
    scanError: '',
    async scanModels() {
      this.scanning = true;
      this.scanError = '';
      try {
        const typed = (this.$refs.apiKey && this.$refs.apiKey.value) || '';
        const res = await fetch('/settings/ai/models', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ api_key: typed }),
        });
        const data = await res.json();
        if (data.error) throw new Error(data.error);
        this.models = data.models || [];
        if (this.models.length && !this.models.includes(this.model)) {
          this.model = this.models[0];
        }
        if (!this.models.length) this.scanError = 'Aucun modèle generateContent trouvé.';
      } catch (e) {
        this.scanError = e.message || String(e);
      } finally {
        this.scanning = false;
      }
    },
  };
}

function composeForm() {
  return {
    cardamum: false,
    ai: false,
    aiOpen: false,
    kind: 'compose',
    showCc: false,
    showBcc: false,
    showReplyTo: false,
    toolbarMode: 'icon-text',
    widthNormal: 52,
    widthDocked: 36,
    to: '',
    cc: '',
    bcc: '',
    replyTo: '',
    subject: '',
    body: '',
    bodyHtml: '',
    bodyMode: 'plain',
    previousQuote: '',
    quoteExpanded: false,
    account: '',
    accounts: [],
    fromOpen: false,
    aiPrompt: '',
    aiBusy: false,
    aiError: '',
    draftBusy: false,
    sendBusy: false,
    sendDone: false,
    editDraft: false,
    attachNames: [],
    attachFiles: [],
    windowMode: 'normal',
    baseTitle: (window.HimaWeb && window.HimaWeb.t('mail.new_message')) || 'Nouveau message',
    quill: null,
    suggestions: { to: [], cc: [], bcc: [] },
    get selectedAccount() {
      return this.accounts.find((a) => a.name === this.account) || this.accounts[0] || null;
    },
    get displayTitle() {
      const s = (this.subject || '').trim();
      return s || this.baseTitle;
    },
    get panelStyle() {
      const n = Math.min(96, Math.max(28, Number(this.widthNormal) || 52));
      const d = Math.min(64, Math.max(24, Number(this.widthDocked) || 36));
      const w = this.windowMode === 'docked' ? d : n;
      return `--compose-w: ${w}rem`;
    },
    get displayQuoteText() {
      return (this.previousQuote || '')
        .split('\n')
        .map((line) => line.replace(/^(?:>\s?)+/, ''))
        .join('\n');
    },
    /** Signature hors Quill : aperçu + concat à l’envoi (évite l’expurgation des tableaux). */
    looksLikeHtml(s) {
      const t = (s || '').trim();
      return /<\s*(table|div|p|br|img|a|span|h[1-6])\b/i.test(t);
    },
    accountSignatureHtml(acct) {
      if (!acct) return '';
      const html = (acct.signatureHtml || '').trim();
      if (html) return html;
      // HTML collé par erreur dans le champ texte
      const plain = (acct.signature || '').trim();
      if (this.looksLikeHtml(plain)) return plain;
      return '';
    },
    get hasHtmlSignature() {
      return !!this.accountSignatureHtml(this.selectedAccount);
    },
    get hasSignature() {
      const a = this.selectedAccount;
      if (!a) return false;
      return !!(
        (a.signature && String(a.signature).trim()) ||
        (a.signatureHtml && String(a.signatureHtml).trim())
      );
    },
    get signaturePreviewPlain() {
      const a = this.selectedAccount;
      if (!a || this.hasHtmlSignature) return '';
      const text = (a.signature || '').replace(/\s+$/, '');
      if (!text) return '';
      return '-- \n' + text;
    },
    get signaturePreviewHtml() {
      return this.htmlSignatureBlock(this.selectedAccount);
    },
    preferHtmlForSignature() {
      // Signature HTML ⇒ composer en HTML pour l’envoi + l’aperçu rendu.
      if (this.hasHtmlSignature && this.bodyMode !== 'html') {
        this.setBodyMode('html');
      }
    },
    boot() {
      try {
        const saved = sessionStorage.getItem('himaweb-compose-window');
        if (saved === 'docked' || saved === 'minimized' || saved === 'normal') {
          this.windowMode = saved;
        }
      } catch (_) {}
      try {
        const mode = sessionStorage.getItem('himaweb-compose-body-mode');
        if (mode === 'html' || mode === 'plain') this.bodyMode = mode;
      } catch (_) {}
      try {
        const el = document.getElementById('compose-boot');
        if (el) {
          const opts = JSON.parse(el.textContent || '{}');
          this.cardamum = !!opts.cardamum;
          this.ai = !!opts.ai;
          this.kind = opts.kind || 'compose';
          this.editDraft = !!opts.editDraft || this.kind === 'edit';
          this.baseTitle =
            opts.title ||
            (window.HimaWeb && window.HimaWeb.t('mail.new_message')) ||
            'Nouveau message';
          this.toolbarMode =
            opts.toolbarMode === 'icon' || opts.toolbarMode === 'text' || opts.toolbarMode === 'icon-text'
              ? opts.toolbarMode
              : 'icon-text';
          if (opts.widthNormal != null) this.widthNormal = Number(opts.widthNormal) || 52;
          if (opts.widthDocked != null) this.widthDocked = Number(opts.widthDocked) || 36;
          const scrub = (s) => {
            const t = (s || '').trim();
            if (!t || /^empty$/i.test(t) || /^\(empty\)$/i.test(t)) return '';
            return s || '';
          };
          this.to = scrub(opts.to);
          this.cc = scrub(opts.cc);
          this.bcc = scrub(opts.bcc);
          this.replyTo = opts.replyTo || '';
          this.subject = scrub(opts.subject);
          this.accounts = opts.accounts || [];
          this.account = opts.account || (this.accounts[0] && this.accounts[0].name) || '';
          this.showCc = !!this.cc;
          this.showBcc = !!this.bcc;
          this.showReplyTo = !!this.replyTo;
          if (opts.bodyHtml) this.bodyHtml = opts.bodyHtml;
          this._forwardAttachments = Array.isArray(opts.forwardAttachments)
            ? opts.forwardAttachments
            : [];
        }
      } catch (_) {}
      const seed = document.getElementById('compose-body-seed');
      const full = seed ? seed.value || '' : '';
      if (this.editDraft || this.kind === 'edit') {
        this.body = full;
        this.previousQuote = '';
        this.quoteExpanded = false;
        if ((this.bodyHtml || '').trim()) this.bodyMode = 'html';
      } else {
        const { draftBody, previous } = this.splitTextDraftAndPrevious(full);
        this.body = draftBody;
        this.previousQuote = previous;
        this.quoteExpanded = false;
      }
      // Compte avec signature HTML : forcer le mode HTML (sinon aperçu texte illisible).
      if (this.hasHtmlSignature) this.bodyMode = 'html';
      if (this.bodyMode === 'html') {
        if (!(this.bodyHtml || '').trim()) this.syncHtmlFromPlain();
      }
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
        if (this.bodyMode === 'html') this.initQuill();
      });
      if (this._forwardAttachments && this._forwardAttachments.length) {
        this.loadForwardAttachments(this._forwardAttachments);
      }
    },
    async loadForwardAttachments(list) {
      for (const att of list || []) {
        if (!att || !att.url) continue;
        try {
          const res = await fetch(att.url);
          if (!res.ok) continue;
          const blob = await res.blob();
          const name = att.filename || 'attachment';
          const mime = att.mime || blob.type || 'application/octet-stream';
          const file = new File([blob], name, { type: mime });
          const exists = this.attachFiles.some(
            (f) => f.name === file.name && f.size === file.size
          );
          if (!exists) this.attachFiles.push(file);
        } catch (_) {}
      }
      this.attachNames = this.attachFiles.map((f) => f.name);
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
      });
    },
    pickAccount(a) {
      if (!a) return;
      this.account = a.name;
      this.fromOpen = false;
      this.preferHtmlForSignature();
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
      });
    },
    setBodyMode(mode) {
      if (mode === this.bodyMode) return;
      if (mode === 'html') {
        this.syncHtmlFromPlain();
        this.bodyMode = 'html';
        this.$nextTick(() => {
          this.destroyQuill();
          this.initQuill();
          if (window.lucide) lucide.createIcons();
        });
      } else {
        this.syncPlainFromQuill();
        this.bodyMode = 'plain';
        this.destroyQuill();
        this.$nextTick(() => {
          if (window.lucide) lucide.createIcons();
        });
      }
      try {
        sessionStorage.setItem('himaweb-compose-body-mode', this.bodyMode);
      } catch (_) {}
    },
    stripHtmlToText(html) {
      const tmp = document.createElement('div');
      tmp.innerHTML = html || '';
      return ((tmp.innerText || tmp.textContent || '') + '').replace(/\n$/, '');
    },
    plainSignatureBlock(acct) {
      if (!acct) return '';
      // Si la signature est du HTML, alternative texte compacte (pas le dump d’espaces du tableau).
      const html = this.accountSignatureHtml(acct);
      if (html) {
        const compact = this.stripHtmlToText(html)
          .replace(/[ \t]+\n/g, '\n')
          .replace(/\n{3,}/g, '\n\n')
          .trim();
        if (!compact) return '';
        return '\n\n-- \n' + compact;
      }
      const text = (acct.signature || '').replace(/\s+$/, '');
      if (!text) return '';
      return '\n\n-- \n' + text;
    },
    htmlSignatureBlock(acct) {
      if (!acct) return '';
      // HTML brut — ne jamais passer par Quill (tables / styles détruits).
      let html = this.accountSignatureHtml(acct);
      if (!html) {
        const plain = (acct.signature || '').replace(/\s+$/, '');
        if (!plain) return '';
        html = plain
          .split('\n')
          .map((line) => {
            const esc = line
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;');
            return '<p>' + (esc || '<br>') + '</p>';
          })
          .join('');
      }
      return '<div class="himaweb-sig"><br><div>--</div>' + html + '</div>';
    },
    currentBodyText() {
      if (this.bodyMode === 'html') {
        if (this.quill) {
          return (this.quill.getText() || '').replace(/\n$/, '').trim();
        }
        const tmp = document.createElement('div');
        tmp.innerHTML = this.bodyHtml || '';
        return ((tmp.innerText || tmp.textContent || '') + '').trim();
      }
      return (this.body || '').trim();
    },
    draftContext() {
      const lines = [];
      if (this.to) lines.push('À: ' + this.to);
      if (this.cc) lines.push('Cc: ' + this.cc);
      if (this.bcc) lines.push('Cci: ' + this.bcc);
      if (this.replyTo) lines.push('Reply-To: ' + this.replyTo);
      if (this.subject) lines.push('Sujet: ' + this.subject);
      const draftBody = this.currentBodyText();
      if (draftBody) lines.push('Corps:\n' + draftBody);
      return {
        context: lines.join('\n\n') || '(brouillon vide)',
        previous: this.previousQuote || '',
      };
    },
    splitDraftAndPrevious() {
      return this.splitTextDraftAndPrevious(this.currentBodyText());
    },
    splitTextDraftAndPrevious(full) {
      if (!full) return { draftBody: '', previous: '' };
      // Sépare le brouillon du message cité (reply / forward).
      // Himalaya (body vide) produit souvent un corps qui commence directement
      // par le headline ou par `> …` — il faut couper dès la 1re ligne citée,
      // pas seulement après un `\n>`.
      const headerRes = [
        /(?:^|\n)On .+ wrote:\s*\n/i,
        /(?:^|\n)Le .+ a écrit\s*:\s*\n/i,
        /(?:^|\n)-{2,}\s*Original Message\s*-{2,}\s*\n/i,
        /(?:^|\n)-{2,}\s*Message original\s*-{2,}\s*\n/i,
        /(?:^|\n)-{2,}\s*Message transféré\s*-{2,}\s*\n/i,
        /(?:^|\n)_{2,}\s*\nFrom:\s/i,
      ];
      let cut = -1;
      for (const re of headerRes) {
        const m = full.search(re);
        if (m < 0) continue;
        // Si le match commence par \n, inclure le header dans previous (pas le \n)
        const at = full[m] === '\n' ? m + 1 : m;
        if (cut < 0 || at < cut) cut = at;
      }
      // Première ligne préfixée par `>` (y compris en tête du corps)
      {
        let pos = 0;
        const parts = full.split('\n');
        for (let i = 0; i < parts.length; i++) {
          if (/^>/.test(parts[i])) {
            if (cut < 0 || pos < cut) cut = pos;
            break;
          }
          pos += parts[i].length + (i < parts.length - 1 ? 1 : 0);
        }
      }
      if (cut < 0) return { draftBody: full, previous: '' };
      return {
        draftBody: full.slice(0, cut).trim(),
        previous: full.slice(cut).replace(/^\n+/, '').trim(),
      };
    },
    fullBodyText() {
      const draft = this.currentBodyText();
      const quote = (this.previousQuote || '').trim();
      if (!quote) return draft;
      if (!draft) return quote;
      return draft + '\n\n' + quote;
    },
    mergeQuoteIntoBody() {
      // Compat : assemblage complet (brouillon + signature + citation)
      this.assembleBodyForSend();
    },
    assembleBodyForSend() {
      const acct = this.selectedAccount;
      const quote = (this.previousQuote || '').trim();
      const sigPlain = this.plainSignatureBlock(acct);
      const sigHtml = this.htmlSignatureBlock(acct);

      if (this.bodyMode === 'html') {
        let draftHtml =
          (this.quill ? this.quill.root.innerHTML : this.bodyHtml) || '';
        let draftPlain =
          this.quill
            ? (this.quill.getText() || '').replace(/\n$/, '')
            : (this.body || '').replace(/\n$/, '');
        let html = draftHtml;
        if (sigHtml) html += sigHtml;
        if (quote) {
          const esc = quote
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/\n/g, '<br>');
          html += (html.trim() ? '<p><br></p>' : '') + '<pre>' + esc + '</pre>';
        }
        this.bodyHtml = html;
        let plain = draftPlain.replace(/\n+$/, '');
        if (sigPlain) plain = plain + sigPlain;
        if (quote) plain = plain ? plain + '\n\n' + quote : quote;
        this.body = plain;
      } else {
        let plain = (this.body || '').replace(/\n+$/, '');
        if (sigPlain) plain = plain + sigPlain;
        if (quote) plain = plain ? plain + '\n\n' + quote : quote;
        this.body = plain;
      }
      // Sync immédiat des champs formulaire (évite une course avec le scheduler Alpine)
      const ta = document.querySelector('textarea.compose-plain[name="body"]');
      if (ta) ta.value = this.body;
      const htmlInput = document.querySelector('input[name="body_html"]');
      if (htmlInput) htmlInput.value = this.bodyHtml || '';
    },
    toggleQuote() {
      this.quoteExpanded = !this.quoteExpanded;
    },
    localNowLabel() {
      try {
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        return (
          d.getFullYear() +
          '-' +
          pad(d.getMonth() + 1) +
          '-' +
          pad(d.getDate()) +
          ' ' +
          pad(d.getHours()) +
          ':' +
          pad(d.getMinutes()) +
          (tz ? ' (' + tz + ')' : '')
        );
      } catch (_) {
        return new Date().toISOString();
      }
    },
    syncHtmlFromPlain() {
      const plain = this.body || '';
      if (!plain) {
        this.bodyHtml = '';
        return;
      }
      this.bodyHtml = plain
        .split('\n')
        .map((line) => {
          const esc = line
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
          return '<p>' + (esc || '<br>') + '</p>';
        })
        .join('');
    },
    syncPlainFromQuill() {
      if (this.quill) {
        this.bodyHtml = this.quill.root.innerHTML || '';
        this.body = this.quill.getText().replace(/\n$/, '');
      } else if (this.bodyHtml) {
        const tmp = document.createElement('div');
        tmp.innerHTML = this.bodyHtml;
        this.body = (tmp.innerText || tmp.textContent || '').replace(/\n$/, '');
      }
    },
    initQuill() {
      if (this.quill || this._quillIniting) return;
      this._quillIniting = true;
      const tryInit = (attempt) => {
        if (typeof Quill === 'undefined') {
          if (attempt < 40) {
            setTimeout(() => tryInit(attempt + 1), 50);
          } else {
            this._quillIniting = false;
          }
          return;
        }
        const wrap = document.querySelector('.compose-quill-wrap');
        if (!wrap) {
          this._quillIniting = false;
          return;
        }
        // Remet une coque propre (évite toolbars empilées)
        wrap.innerHTML = '<div id="compose-quill" class="compose-quill"></div>';
        const host = document.getElementById('compose-quill');
        if (!host) {
          this._quillIniting = false;
          return;
        }
        this.quill = new Quill(host, {
          theme: 'snow',
          modules: {
            toolbar: [
              ['bold', 'italic', 'underline'],
              [{ list: 'ordered' }, { list: 'bullet' }],
              ['link'],
              ['clean'],
            ],
          },
        });
        if (!this.bodyHtml && this.body) this.syncHtmlFromPlain();
        if (this.bodyHtml) {
          this.quill.clipboard.dangerouslyPasteHTML(this.bodyHtml);
        }
        this.quill.on('text-change', () => {
          this.bodyHtml = this.quill.root.innerHTML || '';
          this.body = this.quill.getText().replace(/\n$/, '');
        });
        this._quillIniting = false;
      };
      ensureQuill().then(
        () => tryInit(0),
        () => {
          this._quillIniting = false;
        },
      );
    },
    destroyQuill() {
      this._quillIniting = false;
      this.quill = null;
      const wrap = document.querySelector('.compose-quill-wrap');
      if (wrap) {
        wrap.innerHTML = '<div id="compose-quill" class="compose-quill"></div>';
      }
    },
    hasDraftContent() {
      const text = (this.body || '').trim();
      const html = (this.bodyHtml || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .trim();
      return !!(
        (this.to || '').trim() ||
        (this.cc || '').trim() ||
        (this.bcc || '').trim() ||
        (this.subject || '').trim() ||
        text ||
        html ||
        (this.attachFiles && this.attachFiles.length) ||
        this.editDraft
      );
    },
    buildComposeFormData() {
      const root = this.$el || document.getElementById('compose-layer');
      const form =
        (root && root.querySelector && root.querySelector('form.compose-form')) ||
        document.querySelector('#compose-layer form.compose-form');
      if (!form) return null;
      const fd = new FormData(form);
      fd.delete('attachments');
      for (const f of this.attachFiles || []) {
        fd.append('attachments', f, f.name);
      }
      fd.set('account', this.account || '');
      fd.set('html', this.bodyMode === 'html' ? '1' : '0');
      fd.set('body_html', this.bodyHtml || '');
      fd.set('body', this.body || '');
      fd.set('to', this.to || '');
      fd.set('cc', this.cc || '');
      fd.set('bcc', this.bcc || '');
      fd.set('reply_to', this.replyTo || '');
      fd.set('subject', this.subject || '');
      if (this.editDraft) fd.set('edit_draft', '1');
      return fd;
    },
    syncComposeBodies() {
      if (this.bodyMode === 'html' && this.quill) {
        this.bodyHtml = this.quill.root.innerHTML || '';
        this.body = this.quill.getText().replace(/\n$/, '');
      }
      this.assembleBodyForSend();
    },
    closeComposeUi(opts = {}) {
      const { toast, refresh } = opts;
      const closed =
        window.HimaWeb && HimaWeb.closeComposeOverlay
          ? HimaWeb.closeComposeOverlay()
          : false;
      if (closed) {
        if (toast && window.HimaWeb.showAppToast) {
          HimaWeb.showAppToast(toast, { variant: 'success' });
        }
        if (refresh && window.HimaWeb.scheduleMailRefresh) {
          HimaWeb.scheduleMailRefresh({
            envelopes: true,
            sidebar: true,
            unread: true,
          });
        }
        return true;
      }
      if (toast) {
        try {
          sessionStorage.setItem(
            'himaweb-flash',
            JSON.stringify({ type: 'success', message: toast }),
          );
        } catch (_) {}
      }
      if (window.history.length > 1) window.history.back();
      else window.location.href = '/';
      return false;
    },
    async saveDraft({ close = true, silent = false } = {}) {
      if (this._composeSubmitting || this.sendDone || this.draftBusy) return false;
      this.syncComposeBodies();
      const fd = this.buildComposeFormData();
      if (!fd) return false;
      this.draftBusy = true;
      this._composeSubmitting = true;
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
      });
      let keepLocked = false;
      try {
        const res = await fetch('/compose/draft', {
          method: 'POST',
          body: fd,
          redirect: 'manual',
          headers: { Accept: 'application/json' },
        });
        if (
          res.type === 'opaqueredirect' ||
          (res.status >= 300 && res.status < 400)
        ) {
          keepLocked = true;
          this.sendDone = true;
          const msg =
            (window.HimaWeb && HimaWeb.t && HimaWeb.t('compose.draft_saved')) ||
            'Brouillon enregistré';
          if (close) {
            const closed = this.closeComposeUi({
              toast: silent ? null : msg,
              refresh: true,
            });
            if (!closed) {
              window.location.href = res.headers.get('Location') || '/';
            }
          } else if (!silent && window.HimaWeb && HimaWeb.showAppToast) {
            HimaWeb.showAppToast(msg, { variant: 'success' });
          }
          return true;
        }
        let msg =
          (window.HimaWeb && HimaWeb.t && HimaWeb.t('common.error')) || 'Erreur';
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('application/json')) {
          const data = await res.json().catch(() => ({}));
          if (data && data.error) msg = data.error;
        } else {
          const text = await res.text();
          const m = text.match(/class="error"[^>]*>([^<]+)/i);
          if (m) msg = m[1].trim();
          else if (text.trim()) msg = text.trim().slice(0, 400);
        }
        if (window.HimaWeb && HimaWeb.alertDialog) {
          await HimaWeb.alertDialog(msg);
        }
        return false;
      } catch (e) {
        const msg = (e && e.message) || String(e);
        if (window.HimaWeb && HimaWeb.alertDialog) {
          await HimaWeb.alertDialog(msg);
        }
        return false;
      } finally {
        if (!keepLocked) {
          this._composeSubmitting = false;
          this.draftBusy = false;
        }
      }
    },
    async onSubmit(ev) {
      ev.preventDefault();
      const submitter = ev.submitter;
      const isDraft = !!(submitter && submitter.name === 'save_draft');
      if (isDraft) {
        await this.saveDraft({ close: true, silent: false });
        return;
      }
      if (this._composeSubmitting || this.sendDone || this.sendBusy) return;
      this.sendBusy = true;
      this._composeSubmitting = true;
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
      });
      let keepLocked = false;
      try {
        this.syncComposeBodies();

        if (!(this.to || '').trim()) {
          await (window.HimaWeb && HimaWeb.alertDialog
            ? HimaWeb.alertDialog(
                (window.HimaWeb.t && HimaWeb.t('compose.need_to')) ||
                  'Indiquez au moins un destinataire (name@domaine).',
              )
            : Promise.resolve());
          return;
        }

        const form = ev.target;
        const fd = this.buildComposeFormData();
        if (!fd) return;

        const action =
          (submitter && submitter.getAttribute('formaction')) ||
          form.getAttribute('action') ||
          '/compose/send';
        const res = await fetch(action, {
          method: 'POST',
          body: fd,
          redirect: 'manual',
          headers: { Accept: 'application/json' },
        });

        // Succès = redirection (302/303) vers la boîte
        if (
          res.type === 'opaqueredirect' ||
          (res.status >= 300 && res.status < 400)
        ) {
          const loc = res.headers.get('Location') || '/';
          this.sendDone = true;
          this.sendBusy = true;
          keepLocked = true;
          this.$nextTick(() => {
            if (window.lucide) lucide.createIcons();
          });

          const msg =
            (window.HimaWeb && HimaWeb.t && HimaWeb.t('compose.sent_ok')) ||
            'Message bien envoyé';
          const closed = this.closeComposeUi({ toast: msg, refresh: true });
          if (!closed) {
            window.location.href = loc;
          }
          return;
        }

        let msg =
          (window.HimaWeb && HimaWeb.t && HimaWeb.t('common.error')) || 'Erreur';
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('application/json')) {
          const data = await res.json().catch(() => ({}));
          if (data && data.error) msg = data.error;
        } else {
          const text = await res.text();
          const m = text.match(/class="error"[^>]*>([^<]+)/i);
          if (m) msg = m[1].trim();
          else if (text.trim()) msg = text.trim().slice(0, 400);
        }
        if (window.HimaWeb && HimaWeb.alertDialog) {
          await HimaWeb.alertDialog(msg);
        }
      } catch (e) {
        const msg = (e && e.message) || String(e);
        if (window.HimaWeb && HimaWeb.alertDialog) {
          await HimaWeb.alertDialog(msg);
        }
      } finally {
        if (!keepLocked) {
          this._composeSubmitting = false;
          this.sendBusy = false;
        }
      }
    },
    onFilesChange(ev) {
      const incoming = [...((ev.target && ev.target.files) || [])];
      for (const f of incoming) {
        const key = `${f.name}\0${f.size}\0${f.lastModified}`;
        const exists = this.attachFiles.some(
          (x) => `${x.name}\0${x.size}\0${x.lastModified}` === key
        );
        if (!exists) this.attachFiles.push(f);
      }
      this.syncAttachInput();
    },
    removeAttach(idx) {
      if (idx < 0 || idx >= this.attachFiles.length) return;
      this.attachFiles.splice(idx, 1);
      this.syncAttachInput();
    },
    syncAttachInput() {
      this.attachNames = this.attachFiles.map((f) => f.name);
      const input = this.$refs.attachInput;
      if (input) {
        const dt = new DataTransfer();
        this.attachFiles.forEach((f) => dt.items.add(f));
        input.files = dt.files;
      }
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
      });
    },
    setWindow(mode) {
      this.windowMode = mode;
      try {
        sessionStorage.setItem('himaweb-compose-window', mode);
      } catch (_) {}
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
        if (this.bodyMode === 'html' && !this.quill) this.initQuill();
      });
    },
    toggleMinimize() {
      this.setWindow(this.windowMode === 'minimized' ? 'docked' : 'minimized');
    },
    onEscape() {
      if (this.fromOpen) {
        this.fromOpen = false;
        return;
      }
      if (this.windowMode === 'normal') this.goBack();
      else this.setWindow('normal');
    },
    discardCompose() {
      if (this._composeSubmitting || this.sendDone || this.draftBusy || this.sendBusy) {
        return;
      }
      // Annuler = fermer sans enregistrer (évite doublons / erreur To vide)
      this.closeComposeUi();
    },
    async goBack() {
      if (this._composeSubmitting || this.sendDone || this.draftBusy || this.sendBusy) {
        return;
      }
      if (this.hasDraftContent()) {
        await this.saveDraft({ close: true, silent: false });
        return;
      }
      this.closeComposeUi();
    },
    async suggest(field) {
      const q = (this[field] || '').trim();
      if (q.length < 2) {
        this.suggestions[field] = [];
        return;
      }
      try {
        const res = await fetch('/api/contacts/suggest?q=' + encodeURIComponent(q));
        const data = await res.json();
        this.suggestions[field] = data.items || [];
      } catch (_) {
        this.suggestions[field] = [];
      }
    },
    pick(field, item) {
      const email = (item.email || '').trim();
      const label = (item.label || item.name || '').trim();
      if (email && label && !label.includes('@')) {
        this[field] = `${label} <${email}>`;
      } else {
        this[field] = email || label || '';
      }
      this.suggestions[field] = [];
    },
    async fillAi() {
      if (!this.ai || this.aiBusy) return;
      const prompt = (this.aiPrompt || '').trim();
      if (!prompt) {
        this.aiError = 'Saisissez un prompt…';
        return;
      }
      this.aiBusy = true;
      this.aiError = '';
      try {
        const ctx = this.draftContext();
        const res = await fetch('/ai/api/mail', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            kind: this.kind,
            account: this.account || '',
            now: this.localNowLabel(),
            context: ctx.context,
            previous: ctx.previous,
          }),
        });
        const data = await res.json();
        if (data.error) throw new Error(data.error);
        if (data.to) this.to = data.to;
        if (data.subject) this.subject = data.subject;
        if (data.body) {
          // Ne jamais écraser previousQuote : l’IA ne doit toucher que le brouillon
          let draft = data.body;
          const split = this.splitTextDraftAndPrevious(draft);
          if (split.previous) draft = split.draftBody;
          this.body = draft;
          if (this.bodyMode === 'html') {
            this.syncHtmlFromPlain();
            if (this.quill) this.quill.root.innerHTML = this.bodyHtml;
          }
        }
      } catch (e) {
        this.aiError = e.message || String(e);
      } finally {
        this.aiBusy = false;
      }
    },
  };
}

function mapsDirectionsUrl(provider, home, destination) {
  const dest = (destination || '').trim();
  if (!dest) return '';
  const enc = encodeURIComponent(dest);
  const from = (home || '').trim();
  const fromEnc = from ? encodeURIComponent(from) : '';
  switch ((provider || 'google').toLowerCase()) {
    case 'osm':
      return fromEnc
        ? `https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${fromEnc}%3B${enc}`
        : `https://www.openstreetmap.org/search?query=${enc}`;
    case 'apple':
      return fromEnc
        ? `https://maps.apple.com/?saddr=${fromEnc}&daddr=${enc}&dirflg=d`
        : `https://maps.apple.com/?q=${enc}`;
    case 'google':
    default:
      return fromEnc
        ? `https://www.google.com/maps/dir/?api=1&origin=${fromEnc}&destination=${enc}`
        : `https://www.google.com/maps/search/?api=1&query=${enc}`;
  }
}

function eventModal(opts) {
  opts = opts || {};
  const firstCal = opts.defaultCalendar && opts.defaultCalendar !== '__all__'
    ? opts.defaultCalendar
    : '';
  return {
    // Éviter les noms open/close (collision window.open / window.close sous Alpine).
    modalOpen: false,
    _suppressBackdrop: false,
    mode: 'create',
    stay: !!opts.stay,
    busy: false,
    ai: !!opts.ai,
    aiOpen: false,
    aiPrompt: '',
    aiBusy: false,
    aiError: '',
    homeAddress: opts.homeAddress || '',
    mapsProvider: opts.mapsProvider || 'google',
    year: opts.year,
    month: opts.month,
    day: opts.day,
    view: opts.view || 'month',
    focusDay: opts.focusDay || '',
    monthEvents: Array.isArray(opts.monthEvents) ? opts.monthEvents : [],
    filterCalendar: opts.filterCalendar || '__all__',
    id: '',
    calendar: firstCal,
    summary: '',
    startDate: opts.defaultDate || '',
    startTime: '10:00',
    endDate: opts.defaultDate || '',
    endTime: '11:00',
    /** Sélection multi-jours (vue mois) — ISO YYYY-MM-DD */
    pickedDays: [],
    location: '',
    description: '',
    /** Lien mail optionnel { account, mailbox, mailId, messageId, subject } */
    mailLink: null,
    pendingMailLink: null,
    rrule: 'none',
    rruleFrequency: 'monthly',
    rruleInterval: '',
    rruleCount: '',
    rruleUntil: '',
    rruleDays: [],
    rruleOrdinals: [],
    recurScope: 'all',
    occurrenceStart: '',
    occN: 0,
    _seriesRecurring: false,
    _submitArmed: false,
    get rruleBydayCsv() {
      const days = Array.isArray(this.rruleDays) ? this.rruleDays : [];
      const ords = (Array.isArray(this.rruleOrdinals) ? this.rruleOrdinals : [])
        .map((n) => String(n))
        .filter((n) => n !== '' && !Number.isNaN(Number(n)));
      if (!days.length) return '';
      if (!ords.length) return days.join(',');
      const out = [];
      for (const o of ords) {
        for (const d of days) out.push(o + d);
      }
      return out.join(',');
    },
    get displayTitle() {
      const s = (this.summary || '').trim();
      if (s) return s;
      if (window.HimaWeb && HimaWeb.t) {
        return this.mode === 'edit'
          ? HimaWeb.t('cal.edit_event')
          : HimaWeb.t('cal.new_event');
      }
      return this.mode === 'edit' ? 'Modifier l’événement' : 'Nouvel événement';
    },
    mapsLink() {
      return mapsDirectionsUrl(this.mapsProvider, this.homeAddress, this.location);
    },
    resetRruleExtras() {
      this.rruleFrequency = 'monthly';
      this.rruleInterval = '';
      this.rruleCount = '';
      this.rruleUntil = '';
      this.rruleDays = [];
      this.rruleOrdinals = [];
    },
    onRruleModeChange() {
      if (this.rrule === 'custom' && !this.rruleFrequency) {
        this.rruleFrequency = 'monthly';
      }
      this.clampRecurringEndUi();
      this.$nextTick(() => {
        if (window.HimaWeb && HimaWeb.applyI18n && this.$el) {
          HimaWeb.applyI18n(this.$el);
        }
      });
    },
    applyRruleExtras(obj) {
      this.rruleFrequency = obj.rruleFrequency || obj.frequency || 'monthly';
      const iv = obj.rruleInterval != null ? obj.rruleInterval : obj.interval;
      this.rruleInterval = iv != null && iv !== '' ? String(iv) : '';
      const ct = obj.rruleCount != null ? obj.rruleCount : obj.count;
      this.rruleCount = ct != null && ct !== '' ? String(ct) : '';
      this.rruleUntil = obj.rruleUntil || obj.until || '';
      const raw = obj.rruleByday || obj.byday || '';
      const list = Array.isArray(raw)
        ? raw
        : String(raw)
            .split(/[,\s;]+/)
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean);
      const days = [];
      const ords = [];
      const daySet = new Set();
      const ordSet = new Set();
      for (const token of list) {
        const m = token.match(/^(-?\d+)?(mo|tu|we|th|fr|sa|su)$/);
        if (!m) continue;
        if (!daySet.has(m[2])) {
          daySet.add(m[2]);
          days.push(m[2]);
        }
        if (m[1]) {
          const n = String(Number(m[1])); // normalise "-1", "2"
          if (!ordSet.has(n)) {
            ordSet.add(n);
            ords.push(n);
          }
        }
      }
      this.rruleDays = days;
      this.rruleOrdinals = ords;
    },
    openCreate(presetDate, presetEndDate) {
      this.mode = 'create';
      this.id = '';
      this.summary = '';
      // @click peut passer l'Event si mal appelé — n'accepter que les strings date
      const d =
        typeof presetDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(presetDate)
          ? presetDate
          : opts.defaultDate || '';
      const end =
        typeof presetEndDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(presetEndDate)
          ? presetEndDate
          : d;
      this.startDate = d;
      this.endDate = end;
      this.startTime = '10:00';
      this.endTime = '11:00';
      this.location = '';
      this.description = '';
      this.mailLink = this.pendingMailLink || null;
      this.rrule = 'none';
      this.resetRruleExtras();
      this.recurScope = 'all';
      this.occurrenceStart = '';
      this.occN = 0;
      this._seriesRecurring = false;
      this._submitArmed = false;
      this.aiPrompt = '';
      this.aiError = '';
      if (firstCal) this.calendar = firstCal;
      this._openModal();
    },
    setPendingMailLink(link) {
      this.pendingMailLink = link || null;
      this.mailLink = link || null;
    },
    clearMailLink() {
      this.mailLink = null;
      this.pendingMailLink = null;
    },
    async detachMailLink() {
      if (!this.id || !this.calendar) {
        this.clearMailLink();
        return;
      }
      try {
        await fetch('/calendar/mail-link', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ calendar_id: this.calendar, event_id: this.id }),
        });
      } catch (e) {
        console.warn('detach mail link', e);
      }
      this.clearMailLink();
    },
    openLinkedMail() {
      const l = this.mailLink;
      if (!l || !l.mailbox || !l.mailId) return;
      if (window.HimaWeb && HimaWeb.openMailMessage) {
        HimaWeb.openMailMessage(l.mailbox, l.mailId, l.account || '');
      }
    },
    isDayPicked(iso) {
      return Array.isArray(this.pickedDays) && this.pickedDays.includes(iso);
    },
    focusDayEvents() {
      const d = this.focusDay || '';
      if (!d) return [];
      return (this.monthEvents || []).filter((e) => (e.date || '') === d);
    },
    focusDayLabel() {
      const d = this.focusDay || '';
      const m = d.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!m) return d;
      const months = [
        '',
        'janvier',
        'février',
        'mars',
        'avril',
        'mai',
        'juin',
        'juillet',
        'août',
        'septembre',
        'octobre',
        'novembre',
        'décembre',
      ];
      const mo = months[Number(m[2])] || m[2];
      return Number(m[3]) + ' ' + mo + ' ' + m[1];
    },
    padIsoParts(iso) {
      const m = String(iso || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      if (!m) return '';
      return (
        m[1] +
        '-' +
        String(m[2]).padStart(2, '0') +
        '-' +
        String(m[3]).padStart(2, '0')
      );
    },
    onMonthGridClick(ev) {
      const cell = ev.target.closest('.cal-day[data-date]');
      if (!cell || ev.target.closest('.cal-ev-click')) return;
      const iso = this.padIsoParts(cell.getAttribute('data-date') || '');
      if (!iso) return;
      this.focusDay = iso;
      if (ev.shiftKey && this.pickedDays.length) {
        const anchor = this.pickedDays[this.pickedDays.length - 1];
        const a = new Date(anchor + 'T12:00:00');
        const b = new Date(iso + 'T12:00:00');
        if (!Number.isNaN(a.getTime()) && !Number.isNaN(b.getTime())) {
          const lo = a < b ? a : b;
          const hi = a < b ? b : a;
          const range = [];
          for (let d = new Date(lo); d <= hi; d.setDate(d.getDate() + 1)) {
            const y = d.getFullYear();
            const mo = String(d.getMonth() + 1).padStart(2, '0');
            const day = String(d.getDate()).padStart(2, '0');
            range.push(y + '-' + mo + '-' + day);
          }
          this.pickedDays = range;
          return;
        }
      }
      if (ev.ctrlKey || ev.metaKey) {
        if (this.pickedDays.includes(iso)) {
          this.pickedDays = this.pickedDays.filter((x) => x !== iso);
        } else {
          this.pickedDays = this.pickedDays.concat([iso]);
        }
      } else {
        this.pickedDays = this.pickedDays.length === 1 && this.pickedDays[0] === iso ? [] : [iso];
      }
    },
    onMonthGridContextMenu(ev) {
      const cell = ev.target.closest('.cal-day[data-date]');
      if (!cell || ev.target.closest('.cal-ev-click')) return;
      const iso = this.padIsoParts(cell.getAttribute('data-date') || '');
      if (!iso) return;
      this.focusDay = iso;
      if (!this.pickedDays.includes(iso)) {
        this.pickedDays = [iso];
      }
      const sorted = this.pickedDays.slice().sort();
      const start = sorted[0];
      const end = sorted[sorted.length - 1] || start;
      const t = (k, fb) => (window.HimaWeb && HimaWeb.t && HimaWeb.t(k)) || fb;
      const label = t('cal.create_event_here', 'Créer un événement');
      let menu = document.getElementById('ctx-menu');
      if (!menu) {
        menu = document.createElement('div');
        menu.id = 'ctx-menu';
        menu.className = 'ctx-menu';
        document.body.appendChild(menu);
      }
      const hide = () => menu.classList.remove('open');
      menu.innerHTML = `<button type="button" data-cal-create="1"><i data-lucide="plus"></i> ${label}</button>`;
      menu.classList.add('open');
      const rect = menu.getBoundingClientRect();
      let left = ev.clientX;
      let top = ev.clientY;
      if (left + rect.width > window.innerWidth - 8) left = window.innerWidth - rect.width - 8;
      if (top + rect.height > window.innerHeight - 8) top = window.innerHeight - rect.height - 8;
      menu.style.left = Math.max(8, left) + 'px';
      menu.style.top = Math.max(8, top) + 'px';
      if (window.lucide) lucide.createIcons();
      const btn = menu.querySelector('[data-cal-create]');
      const self = this;
      const onCreate = (e) => {
        e.preventDefault();
        hide();
        self.openCreate(start, end);
      };
      btn.addEventListener('click', onCreate, { once: true });
      const onDoc = () => {
        hide();
        document.removeEventListener('click', onDoc, true);
      };
      setTimeout(() => document.addEventListener('click', onDoc, true), 0);
    },
    openEdit(ds) {
      if (!ds) return;
      this.openEditObj({
        id: ds.id,
        calendar: ds.calendar,
        summary: ds.summary,
        date: ds.date,
        endDate: ds.endDate,
        startTime: ds.startTime,
        endTime: ds.endTime,
        location: ds.location,
        description: ds.description,
        rrule: ds.rrule,
        rruleFrequency: ds.rruleFrequency,
        rruleInterval: ds.rruleInterval,
        rruleCount: ds.rruleCount,
        rruleUntil: ds.rruleUntil,
        rruleByday: ds.rruleByday,
      });
    },
    openEditJson(raw) {
      if (!raw) return;
      try {
        const obj = JSON.parse(raw);
        this.openEditObj(obj);
      } catch (e) {
        console.warn('event json', e);
      }
    },
    openEditObj(obj) {
      if (!obj) return;
      this.mode = 'edit';
      this.id = obj.id || '';
      this.calendar = obj.calendar || firstCal;
      const rawSummary = obj.summary || '';
      const occFromTitle = (() => {
        const m = String(rawSummary).match(/^#(\d+)\s*[·•\-–—]\s*/);
        return m ? Number(m[1]) : 0;
      })();
      this.occN = Number(obj.occN || obj.occ_n || occFromTitle || 0) || 0;
      this.summary = rawSummary.replace(/^#\d+\s*[·•\-–—]\s*/, '');
      this.startDate = obj.date || opts.defaultDate || '';
      this.endDate = obj.endDate || obj.date || opts.defaultDate || '';
      this.startTime = obj.startTime || '10:00';
      this.endTime = obj.endTime || '11:00';
      this.location = obj.location || '';
      this.description = obj.description || '';
      this.mailLink = obj.mailLink || null;
      this.pendingMailLink = null;
      this.rrule = obj.rrule || 'none';
      this.applyRruleExtras(obj);
      this.clampRecurringEndUi();
      this.recurScope = 'all';
      this._submitArmed = false;
      this.occurrenceStart =
        (this.startDate || '') +
        (this.startTime ? ' ' + this.startTime : '');
      this._seriesRecurring = this.isRecurringSeries();
      this.aiPrompt = '';
      this.aiError = '';
      this._openModal();
      // Le cache mois n’a pas la RRULE : recharger via tcal pour l’édition.
      if (this.id && this.calendar) {
        this.loadEventRecurrence();
      }
    },
    isRecurringSeries() {
      const r = (this.rrule || 'none').toLowerCase();
      if (r && r !== 'none') return true;
      if ((this.rruleBydayCsv || '').trim()) return true;
      if ((this.rruleUntil || '').trim()) return true;
      if (this.rruleCount) return true;
      return false;
    },
    async askRecurScope(actionLabel) {
      const t = (k, fb) =>
        (window.HimaWeb && HimaWeb.t && HimaWeb.t(k)) || fb;
      const choice = await HimaWeb.choiceDialog(
        t(
          'cal.recur_scope_msg',
          'Cet événement se répète. Appliquer à…'
        ),
        {
          title: actionLabel,
          choices: [
            {
              id: 'this',
              label: t('cal.recur_this', 'Cette occurrence'),
            },
            {
              id: 'all',
              label: t('cal.recur_all', 'Toute la série'),
              danger: true,
            },
          ],
          cancelLabel: t('common.cancel', 'Annuler'),
        }
      );
      return choice;
    },
    async onEventSubmit(ev) {
      if (this.mode !== 'edit' || !this._seriesRecurring) return;
      if (this._submitArmed) {
        this._submitArmed = false;
        return;
      }
      ev.preventDefault();
      const t = (k, fb) =>
        (window.HimaWeb && HimaWeb.t && HimaWeb.t(k)) || fb;
      const scope = await this.askRecurScope(
        t('common.save', 'Enregistrer')
      );
      if (!scope) return;
      this.recurScope = scope;
      this._submitArmed = true;
      const form = ev.target;
      // Forcer les hidden avant submit : Alpine peut ne pas avoir flushé :value.
      const scopeInput = form.querySelector('[name="recur_scope"]');
      if (scopeInput) scopeInput.value = scope;
      const occInput = form.querySelector('[name="occurrence_start"]');
      if (occInput && this.occurrenceStart) {
        occInput.value = this.occurrenceStart;
      }
      const occNInput = form.querySelector('[name="occ_n"]');
      if (occNInput && this.occN) {
        occNInput.value = String(this.occN);
      }
      await this.$nextTick();
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.submit();
    },
    clampRecurringEndUi() {
      if (!this.rrule || this.rrule === 'none') return;
      const s = this.startDate || '';
      const e = this.endDate || '';
      if (!s || !e || e <= s) return;
      const sd = new Date(s + 'T00:00:00');
      const ed = new Date(e + 'T00:00:00');
      if (Number.isNaN(sd.getTime()) || Number.isNaN(ed.getTime())) return;
      const days = (ed - sd) / 86400000;
      if (days > 1) {
        this.endDate = s;
      }
    },
    /** Préremplit la fin = même jour que le début (modifiable ensuite). */
    onStartDateChange() {
      if (!this.startDate) return;
      this.endDate = this.startDate;
      this.clampRecurringEndUi();
    },
    /** Préremplit la fin = début + 1 h (modifiable ensuite). */
    onStartTimeChange() {
      const raw = (this.startTime || '').trim();
      const m = raw.match(/^(\d{1,2}):(\d{2})/);
      if (!m) return;
      let h = Number(m[1]);
      let min = Number(m[2]);
      if (Number.isNaN(h) || Number.isNaN(min)) return;
      h += 1;
      let bumpDay = false;
      if (h >= 24) {
        h -= 24;
        bumpDay = true;
      }
      this.endTime =
        String(h).padStart(2, '0') + ':' + String(min).padStart(2, '0');
      if (this.startDate) {
        if (bumpDay) {
          const d = new Date(this.startDate + 'T12:00:00');
          if (!Number.isNaN(d.getTime())) {
            d.setDate(d.getDate() + 1);
            const y = d.getFullYear();
            const mo = String(d.getMonth() + 1).padStart(2, '0');
            const day = String(d.getDate()).padStart(2, '0');
            this.endDate = y + '-' + mo + '-' + day;
          }
        } else if (!this.endDate || this.endDate < this.startDate) {
          this.endDate = this.startDate;
        }
      }
      this.clampRecurringEndUi();
    },
    async loadEventRecurrence() {
      const cal = this.calendar;
      const id = this.id;
      if (!cal || !id) return;
      try {
        const res = await fetch(
          '/calendar/event.json?calendar=' +
            encodeURIComponent(cal) +
            '&id=' +
            encodeURIComponent(id)
        );
        const data = await res.json();
        if (data.error) return;
        // Garder la date de l’occurrence cliquée ; ne prendre que métadonnées + RRULE.
        if (data.summary) this.summary = data.summary;
        if (data.location != null) this.location = data.location;
        if (data.description != null) this.description = data.description;
        if (data.rrule) this.rrule = data.rrule;
        if (data.mailLink) this.mailLink = data.mailLink;
        this.applyRruleExtras(data);
        this.clampRecurringEndUi();
        this._seriesRecurring = this.isRecurringSeries();
        this.onRruleModeChange();
      } catch (e) {
        console.warn('event.json', e);
      }
    },
    _openModal() {
      this._suppressBackdrop = true;
      this.modalOpen = true;
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
        if (window.HimaWeb && HimaWeb.applyI18n && this.$el) {
          HimaWeb.applyI18n(this.$el);
        }
        setTimeout(() => {
          this._suppressBackdrop = false;
        }, 200);
      });
    },
    closeModal() {
      this.modalOpen = false;
      this.busy = false;
      this._suppressBackdrop = false;
    },
    onBackdropClick() {
      if (this._suppressBackdrop || !this.modalOpen) return;
      this.closeModal();
    },
    async confirmDelete() {
      if (!this.id) return;
      if (!window.HimaWeb || !HimaWeb.confirmDialog) return;
      const t = (k, fb) =>
        (window.HimaWeb && HimaWeb.t && HimaWeb.t(k)) || fb;
      this._seriesRecurring = this.isRecurringSeries();
      if (this._seriesRecurring) {
        const scope = await this.askRecurScope(t('common.delete', 'Supprimer'));
        if (!scope) return;
        this.recurScope = scope;
        this.$nextTick(() => {
          this.submitDelForm();
        });
        return;
      }
      const msg = t('cal.delete_event', 'Supprimer cet événement ?');
      const ok = await HimaWeb.confirmDialog(msg, {
        danger: true,
        confirmLabel: t('common.delete', 'Supprimer'),
      });
      if (!ok) return;
      this.recurScope = 'all';
      this.submitDelForm();
    },
    submitDelForm() {
      const form = this.$refs.delForm;
      if (!form) return;
      // requestSubmit respecte hx-post (stay widget) ; submit() navigue en plein page.
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.submit();
    },
    async fillAi() {
      if (!this.ai || this.aiBusy) return;
      const prompt = (this.aiPrompt || '').trim();
      if (!prompt) {
        this.aiError = 'Décrivez l’événement souhaité.';
        return;
      }
      this.aiBusy = true;
      this.aiError = '';
      try {
        const now = (() => {
          try {
            const d = new Date();
            const pad = (n) => String(n).padStart(2, '0');
            const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
            return (
              d.getFullYear() +
              '-' +
              pad(d.getMonth() + 1) +
              '-' +
              pad(d.getDate()) +
              ' ' +
              pad(d.getHours()) +
              ':' +
              pad(d.getMinutes()) +
              (tz ? ' (' + tz + ')' : '')
            );
          } catch (_) {
            return new Date().toISOString();
          }
        })();
        const selected =
          (this.startDate || '') +
          (this.startTime ? ' ' + this.startTime : '') +
          (this.endDate || this.endTime
            ? ' → ' + (this.endDate || this.startDate || '') + (this.endTime ? ' ' + this.endTime : '')
            : '');
        const res = await fetch('/ai/api/event', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            now,
            selected_date: selected.trim(),
          }),
        });
        const data = await res.json();
        if (data.error) throw new Error(data.error);
        const ev = data.event || {};
        if (ev.summary) this.summary = ev.summary;
        if (ev.date) this.startDate = ev.date;
        if (ev.end_date) this.endDate = ev.end_date;
        else if (ev.date) this.endDate = ev.date;
        if (ev.start_time) this.startTime = ev.start_time;
        if (ev.end_time) this.endTime = ev.end_time;
        if (ev.location) this.location = ev.location;
        if (ev.description) this.description = ev.description;
        if (ev.rrule) this.rrule = ev.rrule;
      } catch (e) {
        this.aiError = e.message || String(e);
      } finally {
        this.aiBusy = false;
      }
    },
  };
}

const LUCIDE_FALLBACK = [
  'circle-user', 'mail', 'briefcase', 'home', 'building-2', 'graduation-cap',
  'laptop', 'smartphone', 'globe', 'heart', 'star', 'zap', 'coffee', 'bookmark',
  'shield', 'users', 'inbox', 'send', 'at-sign', 'key', 'lock', 'cloud',
  'calendar', 'calendar-days', 'calendar-check', 'calendar-clock', 'calendar-heart',
  'calendar-range', 'calendar-plus', 'party-popper', 'cake', 'map-pin', 'plane',
  'car', 'train', 'dumbbell', 'music', 'book-open', 'baby', 'dog', 'cat', 'sun',
  'moon', 'gift', 'shopping-bag', 'utensils', 'wine', 'camera', 'video', 'palmtree',
  'trees', 'mountain', 'bike', 'gamepad-2', 'headphones', 'stethoscope', 'pill',
  'school', 'church', 'landmark', 'briefcase-business', 'handshake', 'bell',
];

/** Icônes mises en avant pour l’apparence agendas (si présentes dans Lucide). */
const LUCIDE_CAL_PRESET = [
  'calendar', 'calendar-days', 'calendar-check', 'calendar-clock', 'calendar-heart',
  'calendar-range', 'calendar-plus', 'calendar-off', 'calendar-search', 'calendar-x',
  'party-popper', 'cake', 'gift', 'heart', 'star', 'home', 'briefcase', 'briefcase-business',
  'users', 'user', 'baby', 'dog', 'cat', 'map-pin', 'plane', 'car', 'train', 'bike',
  'dumbbell', 'music', 'headphones', 'book-open', 'school', 'graduation-cap',
  'utensils', 'coffee', 'wine', 'shopping-bag', 'camera', 'video', 'gamepad-2',
  'sun', 'moon', 'cloud', 'trees', 'mountain', 'palmtree', 'stethoscope', 'pill',
  'church', 'landmark', 'handshake', 'bell', 'zap', 'sparkles',
];

window.__lucideIconNames = null;

function lucideIconExists(name) {
  const lu = window.lucide;
  if (!lu || !lu.icons || !name) return true;
  return !!lu.icons[hwIconPascal(name)];
}

async function loadLucideIconNames() {
  if (window.__lucideIconNames) return window.__lucideIconNames;
  try {
    const v = hwAssetVersion();
    const res = await fetch(
      `/static/vendor/lucide-tags.json${v ? `?v=${encodeURIComponent(v)}` : ''}`,
    );
    if (!res.ok) throw new Error('tags');
    const tags = await res.json();
    let names = Object.keys(tags).sort();
    // Ne garder que les icônes réellement présentes dans le bundle Lucide chargé
    // (évite des cases vides dans la grille).
    names = names.filter((n) => lucideIconExists(n));
    window.__lucideIconNames = names.length ? names : LUCIDE_FALLBACK.filter(lucideIconExists);
  } catch (_) {
    window.__lucideIconNames = LUCIDE_FALLBACK.filter(lucideIconExists);
  }
  return window.__lucideIconNames;
}

function accountOrderList(boot) {
  const data = boot && typeof boot === 'object' ? boot : {};
  return {
    items: Array.isArray(data.items) ? data.items.slice() : [],
    selected: data.selected ?? '__all__',
    ntfyMerged: !!data.ntfyMerged,
    ntfySources: Array.isArray(data.ntfySources) ? data.ntfySources : [],
    ntfyMergedItem: data.ntfyMergedItem || {
      id: '__ntfy__',
      label: 'Ntfy',
      icon: 'bell',
      color: '#0ea5e9',
      kind: 'ntfy',
    },
    dragFrom: null,
    get orderValue() {
      return this.items.map((i) => i.id).join(', ');
    },
    syncHidden() {},
    rebuildNtfySlots() {
      const mail = this.items.filter((i) => i.kind !== 'ntfy');
      const ntfy = this.ntfyMerged
        ? this.ntfySources.length
          ? [this.ntfyMergedItem]
          : []
        : this.ntfySources.slice();
      // Conserve la position relative : ntfy à la fin sauf s’ils étaient déjà intercalés —
      // on réinjecte après le premier bloc mail pour rester simple et prévisible.
      this.items = mail.concat(ntfy);
      if (this.selected && String(this.selected).startsWith('__ntfy__')) {
        if (this.ntfyMerged) this.selected = '__ntfy__';
        else if (!this.items.some((i) => i.id === this.selected)) {
          this.selected = this.items.find((i) => i.kind === 'ntfy')?.id || '__all__';
        }
      }
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
      });
    },
    onDragStart(ev, idx) {
      this.dragFrom = idx;
      ev.dataTransfer.effectAllowed = 'move';
      try {
        ev.dataTransfer.setData('text/plain', String(idx));
      } catch (_) {}
      ev.currentTarget.classList.add('is-dragging');
    },
    onDragOver(idx) {
      if (this.dragFrom === null || this.dragFrom === idx) return;
      const next = this.items.slice();
      const [moved] = next.splice(this.dragFrom, 1);
      next.splice(idx, 0, moved);
      this.items = next;
      this.dragFrom = idx;
    },
    onDrop(idx) {
      this.dragFrom = null;
      document.querySelectorAll('.acct-order-item.is-dragging').forEach((el) => {
        el.classList.remove('is-dragging');
      });
    },
    onDragEnd() {
      this.dragFrom = null;
      document.querySelectorAll('.acct-order-item.is-dragging').forEach((el) => {
        el.classList.remove('is-dragging');
      });
    },
    init() {
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
      });
    },
  };
}

function signatureEditor() {
  return {
    mode: 'plain',
    plain: '',
    html: '',
    draft: '',
    looksLikeHtml(s) {
      return /<\s*(table|div|p|br|img|a|span|h[1-6])\b/i.test((s || '').trim());
    },
    boot() {
      const p = this.$refs.plainSeed;
      const h = this.$refs.htmlSeed;
      this.plain = p ? p.value || '' : '';
      this.html = h ? h.value || '' : '';
      // HTML collé dans le champ texte → basculer en HTML
      if (!this.html.trim() && this.looksLikeHtml(this.plain)) {
        this.html = this.plain;
        this.plain = '';
      }
      if (this.html.trim()) {
        this.mode = 'html';
        this.draft = this.html;
      } else {
        this.mode = 'plain';
        this.draft = this.plain;
      }
    },
    setMode(m) {
      if (m !== 'plain' && m !== 'html') return;
      if (m === this.mode) return;
      this.syncDraft();
      this.mode = m;
      this.draft = m === 'html' ? this.html : this.plain;
    },
    syncDraft() {
      if (this.mode === 'html') this.html = this.draft;
      else this.plain = this.draft;
    },
  };
}

function accountAppearance(opts) {
  opts = opts || {};
  return {
    color: opts.color || '#2563eb',
    icon: opts.icon || 'circle-user',
    preset: opts.preset || '',
    open: false,
    q: '',
    loading: false,
    all: [],
    shown: [],
    matchCount: 0,
    init() {
      this.$nextTick(() => this.paintTrigger());
    },
    paintTrigger() {
      hwPaintLucide(this.$refs.trigger, this.icon);
    },
    paintGrid() {
      // Laisser Alpine monter les <i data-lucide> de la grille avant Lucide.
      this.$nextTick(() => {
        this.$nextTick(() => {
          const grid = this.$refs.grid;
          if (grid) hwRenderIcons(grid);
        });
      });
    },
    async toggle() {
      this.open = !this.open;
      if (this.open) {
        if (!this.all.length) await this.load();
        else this.filter();
      }
    },
    async load() {
      this.loading = true;
      this.all = await loadLucideIconNames();
      this.loading = false;
      this.filter();
    },
    filter() {
      const q = (this.q || '').trim().toLowerCase();
      let matched = q
        ? this.all.filter((n) => n.includes(q) || n.replace(/-/g, ' ').includes(q))
        : this.all.slice();
      if (!q && this.preset === 'calendar') {
        const pref = LUCIDE_CAL_PRESET.filter((n) => matched.includes(n));
        const rest = matched.filter((n) => !pref.includes(n));
        matched = pref.concat(rest);
      }
      this.matchCount = matched.length;
      this.shown = matched.slice(0, 320);
      this.paintGrid();
    },
    pick(name) {
      this.icon = name;
      this.open = false;
      this.$nextTick(() => this.paintTrigger());
    },
    statusLabel() {
      if (this.loading) return 'Chargement des icônes Lucide…';
      if (!this.all.length) return '';
      if (this.matchCount > this.shown.length) {
        return `${this.shown.length} / ${this.matchCount} — affinez la recherche`;
      }
      return `${this.matchCount} icône${this.matchCount > 1 ? 's' : ''}`;
    },
  };
}

function quickEventModal() {
  return {
    visible: false,
    busy: false,
    openModal() {
      this.visible = true;
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
      });
    },
    closeModal() {
      this.visible = false;
      this.busy = false;
    },
  };
}

function tbImportForm() {
  return {
    profile: '',
    accounts: [],
    selected: [],
    loading: false,
    error: '',
    init() {
      const sel = this.$el.querySelector('select[name="profile"]');
      if (sel) {
        this.profile = sel.value || '';
        if (this.profile) this.loadAccounts();
      }
    },
    async loadAccounts() {
      if (!this.profile) return;
      this.loading = true;
      this.error = '';
      this.accounts = [];
      this.selected = [];
      try {
        const res = await fetch(
          '/settings/thunderbird/accounts?profile=' + encodeURIComponent(this.profile)
        );
        const data = await res.json();
        if (data.error) throw new Error(data.error);
        this.accounts = data.accounts || [];
        this.selected = this.accounts.map((a) => a.name);
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.loading = false;
      }
    },
  };
}

function messageView(opts) {
  const initialTone = (() => {
    try {
      return localStorage.getItem('himaweb-msg-body-tone') || 'auto';
    } catch (_) {
      return 'auto';
    }
  })();
  const hasAttachments = !!(opts && opts.hasAttachments);
  return {
    accOpen: false,
    attsOpen: hasAttachments,
    _attsAutoOpened: hasAttachments,
    remoteUnlocked: false,
    hasRemote: !!(opts && opts.hasRemote),
    hasAccessory: !!(opts && opts.hasAccessory),
    hasAttachments,
    collapsed: !!(opts && opts.collapse),
    inAddressBook: !!(opts && opts.inAddressBook),
    addToAddressBook(ev) {
      const btn =
        (ev && ev.currentTarget) ||
        (ev && ev.target && ev.target.closest && ev.target.closest('[data-add-email]'));
      const root = this.$el;
      let email = (btn && btn.dataset && btn.dataset.addEmail) || '';
      let display = (btn && btn.dataset && btn.dataset.addDisplay) || '';
      if (!email && root && root.dataset) {
        email = root.dataset.fromEmail || '';
      }
      email = String(email || '').trim();
      if (!email) {
        console.warn('addToAddressBook: email manquant');
        return;
      }
      if (!display) {
        const fromEl = root && root.querySelector('.msg-from > span:not(.msg-contact-mark)');
        display = (fromEl && fromEl.textContent) || email;
      }
      const self = this;
      if (!window.HimaWeb || typeof window.HimaWeb.openAddContactModal !== 'function') {
        console.warn('openAddContactModal indisponible');
        return;
      }
      window.HimaWeb.openAddContactModal({
        email,
        display,
        onDone() {
          self.inAddressBook = true;
          self.$nextTick(() => {
            if (window.lucide) lucide.createIcons();
          });
        },
      });
    },
    toggleCollapse(ev) {
      if (!ev) {
        this.collapsed = !this.collapsed;
        return;
      }
      const t = ev.target;
      if (
        t.closest &&
        (t.closest('a') ||
          t.closest('button') ||
          t.closest('form') ||
          t.closest('select') ||
          t.closest('input'))
      ) {
        return;
      }
      this.collapsed = !this.collapsed;
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
      });
    },
    bodyTone: initialTone,
    get bodyToneClass() {
      if (this.bodyTone === 'light') return 'tone-light';
      if (this.bodyTone === 'dark') return 'tone-dark';
      return '';
    },
    cycleBodyTone() {
      const order = ['auto', 'light', 'dark'];
      const i = order.indexOf(this.bodyTone);
      this.bodyTone = order[(i + 1) % order.length];
      try {
        localStorage.setItem('himaweb-msg-body-tone', this.bodyTone);
      } catch (_) {}
    },
    closeAccPanel() {
      this.accOpen = false;
    },
    positionAccPanel() {
      const panel = this.$refs.accPanel;
      const btn = this.$refs.accBtn;
      if (!panel || !btn) return;
      const r = btn.getBoundingClientRect();
      const width = Math.min(288, window.innerWidth - 16);
      let left = r.left;
      if (left + width > window.innerWidth - 8) {
        left = Math.max(8, window.innerWidth - width - 8);
      }
      panel.style.top = `${Math.round(r.bottom + 6)}px`;
      panel.style.left = `${Math.round(left)}px`;
      panel.style.right = 'auto';
      panel.style.width = `${width}px`;
    },
    toggleAccPanel() {
      this.accOpen = !this.accOpen;
      if (this.accOpen) {
        this.$nextTick(() => this.positionAccPanel());
      }
    },
    toggleRemote() {
      if (!this.hasRemote) {
        this.toggleAccPanel();
        return;
      }
      const body = this.$refs.body || this.$el.querySelector('.msg-body');
      if (!body) return;
      if (this.remoteUnlocked) {
        body.querySelectorAll('img[data-remote-src]').forEach((img) => {
          img.setAttribute(
            'src',
            'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
          );
          img.classList.add('remote-img');
          img.classList.remove('remote-loaded', 'remote-failed');
        });
        this.remoteUnlocked = false;
        return;
      }
      body.querySelectorAll('img[data-remote-src]').forEach((img) => {
        const url = img.getAttribute('data-remote-src');
        if (!url) return;
        img.classList.remove('remote-failed');
        img.onerror = () => {
          img.classList.add('remote-failed', 'remote-img');
          img.classList.remove('remote-loaded');
          img.setAttribute(
            'src',
            'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
          );
        };
        img.onload = () => {
          img.classList.add('remote-loaded');
          img.classList.remove('remote-img', 'remote-failed');
          img.onerror = null;
          img.onload = null;
        };
        img.setAttribute('src', url);
      });
      this.remoteUnlocked = true;
      if (window.lucide) lucide.createIcons();
    },
  };
}

function backupDataStatus(opts) {
  opts = opts || {};
  return {
    running: !!opts.running,
    message: opts.message || '',
    progress: 0,
    logs: [],
    ok: !!opts.ok,
    _timer: null,
    init() {
      this.poll();
    },
    poll() {
      if (this._timer) return;
      this._timer = setInterval(() => this.refresh(), 1500);
      this.refresh();
    },
    async refresh() {
      try {
        const res = await fetch('/settings/backup/data/status');
        const data = await res.json();
        this.running = !!data.running;
        this.message = data.message || '';
        this.progress = Math.max(0, Math.min(100, Number(data.progress) || 0));
        this.logs = Array.isArray(data.logs) ? data.logs : [];
        this.ok = !!data.ok;
        this.$nextTick(() => {
          const el = this.$refs && this.$refs.logBox;
          if (el) el.scrollTop = el.scrollHeight;
        });
        if (this.running) {
          this._idleTicks = 0;
        } else {
          this._idleTicks = (this._idleTicks || 0) + 1;
          if (this._idleTicks > 2 && this._timer) {
            clearInterval(this._timer);
            this._timer = null;
          }
        }
      } catch (_) {}
    },
  };
}

document.addEventListener('alpine:init', () => {
  if (window.Alpine) {
    Alpine.data('composeForm', composeForm);
    Alpine.data('signatureEditor', signatureEditor);
    Alpine.data('accountAppearance', accountAppearance);
    Alpine.data('accountOrderList', accountOrderList);
    Alpine.data('quickEventModal', quickEventModal);
    Alpine.data('eventModal', (opts) => eventModal(opts || {}));
    Alpine.data('tbImportForm', tbImportForm);
    Alpine.data('messageView', messageView);
    Alpine.data('inboxSummaryModal', inboxSummaryModal);
    Alpine.data('updateChecker', updateChecker);
    Alpine.data('sideRss', sideRss);
    Alpine.data('backupDataStatus', (opts) => backupDataStatus(opts || {}));
  }
});

function sideRdvFilter(opts) {
  opts = opts || {};
  const KEY = 'himaweb-side-rdv-chips';
  function loadSelected() {
    try {
      const raw = localStorage.getItem(KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter((s) => typeof s === 'string') : [];
    } catch (_) {
      return [];
    }
  }
  function saveSelected(arr) {
    try {
      localStorage.setItem(KEY, JSON.stringify(arr || []));
    } catch (_) {}
  }
  return {
    selected: loadSelected(),
    limit: opts.limit || 5,
    isAll() {
      return this.selected.length === 0;
    },
    isOn(acc) {
      return this.isAll() || this.selected.includes(acc);
    },
    toggle(acc) {
      if (this.isAll()) {
        this.selected = [acc];
      } else {
        const i = this.selected.indexOf(acc);
        if (i >= 0) this.selected.splice(i, 1);
        else this.selected.push(acc);
      }
      saveSelected(this.selected);
    },
    clear() {
      this.selected = [];
      saveSelected(this.selected);
    },
    visibleCount() {
      const rows = this.$refs.evList
        ? this.$refs.evList.querySelectorAll('[data-cal-account]')
        : [];
      let n = 0;
      for (const el of rows) {
        if (this.isOn(el.dataset.calAccount) && n < this.limit) n++;
      }
      return n;
    },
    showRow(el) {
      if (!this.isOn(el.dataset.calAccount)) return false;
      const rows = this.$refs.evList
        ? [...this.$refs.evList.querySelectorAll('[data-cal-account]')]
        : [];
      let shown = 0;
      for (const r of rows) {
        if (!this.isOn(r.dataset.calAccount)) continue;
        if (r === el) return shown < this.limit;
        shown++;
      }
      return false;
    },
  };
}

function sideContactPeek() {
  return {
    results: [],
    openModal: false,
    busy: false,
    error: '',
    selected: { name: '', email: '' },
    detail: null,
    _timer: null,
    search(q) {
      clearTimeout(this._timer);
      this._timer = setTimeout(async () => {
        const query = (q || '').trim();
        if (query.length < 2) {
          this.results = [];
          return;
        }
        try {
          const res = await fetch('/api/contacts/suggest?q=' + encodeURIComponent(query));
          const data = await res.json();
          this.results = (data.items || []).slice(0, 8).map((it) => ({
            name: it.name || '',
            email: it.email || '',
          }));
        } catch (_) {
          this.results = [];
        }
      }, 200);
    },
    async open(it) {
      this.selected = { name: it.name || '', email: it.email || '' };
      this.detail = {
        name: it.name || '',
        email: it.email || '',
        emails: it.email ? [it.email] : [],
        tels: [],
        org: '',
        title: '',
      };
      this.error = '';
      this.openModal = true;
      this.busy = true;
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
      });
      try {
        const email = (it.email || '').trim();
        if (!email) {
          this.busy = false;
          return;
        }
        const res = await fetch('/api/contacts/resolve?email=' + encodeURIComponent(email));
        const data = await res.json();
        if (data.error || !data.id || !data.book) {
          this.busy = false;
          return;
        }
        const qs =
          'book=' +
          encodeURIComponent(data.book) +
          '&id=' +
          encodeURIComponent(data.id) +
          '&email=' +
          encodeURIComponent(email);
        const dres = await fetch('/api/contacts/detail?' + qs);
        const detail = await dres.json();
        if (detail.error) {
          this.error = detail.error;
        } else {
          this.detail = detail;
          if (detail.name) this.selected.name = detail.name;
        }
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.busy = false;
        this.$nextTick(() => {
          if (window.lucide) lucide.createIcons();
        });
      }
    },
    close() {
      this.openModal = false;
    },
  };
}

function sideRss(opts) {
  const freshrss = !!(opts && opts.freshrss);
  return {
    busy: false,
    error: '',
    items: [],
    filter: 'unread',
    freshrss,
    setFilter(f) {
      this.filter = f;
      this.load();
    },
    async load(force) {
      this.busy = true;
      this.error = '';
      try {
        const q = new URLSearchParams({ limit: '15' });
        if (this.freshrss) q.set('filter', this.filter || 'unread');
        if (force) q.set('_', String(Date.now()));
        const res = await fetch('/api/rss/items?' + q.toString());
        const data = await res.json();
        if (data.error) this.error = data.error;
        this.items = data.items || [];
      } catch (e) {
        this.error = e.message || String(e);
        this.items = [];
      } finally {
        this.busy = false;
        this.$nextTick(() => {
          if (window.lucide) lucide.createIcons();
        });
      }
    },
    async postAction(url, body) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(body).toString(),
      });
      return res.json();
    },
    async markRead(it) {
      if (!it || !it.id) return;
      const data = await this.postAction('/api/rss/mark-read', { id: it.id, value: '1' });
      if (data && data.ok) {
        it.unread = false;
        if (this.filter === 'unread') {
          this.items = this.items.filter((x) => x.id !== it.id);
        }
      } else if (data && data.error) {
        this.error = data.error;
      }
    },
    async onOpen(it) {
      if (this.freshrss && it && it.id && it.unread !== false) {
        this.markRead(it);
      }
    },
    async toggleStar(it) {
      if (!it || !it.id) return;
      const next = !it.starred;
      const data = await this.postAction('/api/rss/star', {
        id: it.id,
        value: next ? '1' : '0',
      });
      if (data && data.ok) {
        it.starred = next;
        if (this.filter === 'starred' && !next) {
          this.items = this.items.filter((x) => x.id !== it.id);
        }
      } else if (data && data.error) {
        this.error = data.error;
      }
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
      });
    },
    async markAllRead() {
      this.busy = true;
      try {
        const data = await this.postAction('/api/rss/mark-all-read', {});
        if (data && data.ok) {
          await this.load();
        } else if (data && data.error) {
          this.error = data.error;
        }
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.busy = false;
      }
    },
  };
}

function updateChecker() {
  return {
    busy: false,
    info: null,
    async check(force) {
      this.busy = true;
      try {
        const q = force ? '?force=1' : '';
        const res = await fetch('/api/updates/check' + q);
        this.info = await res.json();
      } catch (e) {
        this.info = { error: e.message || String(e), newer: false };
      } finally {
        this.busy = false;
      }
    },
  };
}

function inboxSummaryModal() {
  return {
    visible: false,
    busy: false,
    error: '',
    items: [],
    async load() {
      this.visible = true;
      this.busy = true;
      this.error = '';
      this.items = [];
      const trigger = document.getElementById('inbox-ai-summary-btn');
      if (trigger) trigger.classList.add('ai-busy-pulse');
      this.$nextTick(() => {
        if (window.lucide) lucide.createIcons();
      });
      try {
        const mailbox =
          (document.getElementById('current-mailbox') || {}).value || 'Inbox';
        const account = (document.getElementById('current-account') || {}).value || '';
        const rows = [...document.querySelectorAll('#envelope-list .envelope')].slice(0, 15);
        const items = rows.map((el) => ({
          id: el.dataset.id || '',
          account: el.dataset.account || account,
          mailbox: el.dataset.mailbox || mailbox,
          from: (el.querySelector('.from') || {}).textContent || '',
          subject: (el.querySelector('.subject-text') || {}).textContent || '',
        }));
        const res = await fetch('/ai/api/inbox-summary', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mailbox, account, items, limit: 15 }),
        });
        const data = await res.json();
        if (data.error) throw new Error(data.error);
        this.items = data.items || [];
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.busy = false;
        if (trigger) trigger.classList.remove('ai-busy-pulse');
        this.$nextTick(() => {
          if (window.lucide) lucide.createIcons();
        });
      }
    },
    closeModal() {
      this.visible = false;
      const trigger = document.getElementById('inbox-ai-summary-btn');
      if (trigger) trigger.classList.remove('ai-busy-pulse');
    },
    reply(it) {
      if (!window.HimaWeb) return;
      window.HimaWeb.runContextAction('reply', {
        id: it.id,
        mailbox: it.mailbox || 'Inbox',
        account: it.account || '',
      });
      this.closeModal();
    },
    async archiveRead(it) {
      if (!window.HimaWeb) return;
      const mb = it.mailbox || 'Inbox';
      const acc = it.account || '';
      window.HimaWeb.runContextAction('flag', {
        id: it.id,
        mailbox: mb,
        account: acc,
        seen: '1',
      });
      const items = [{ id: it.id, mailbox: mb, account: acc, messageId: '' }];
      try {
        const dest = window.HimaWeb.resolveSpecialFolder('archive', acc);
        await window.HimaWeb.moveMailsToFolder(items, dest, acc);
      } catch (_) {
        /* Archive peut ne pas exister — lu suffit */
      }
      this.items = this.items.filter((x) => x.id !== it.id);
    },
    remove(it) {
      if (!window.HimaWeb) return;
      window.HimaWeb.runContextAction('delete', {
        id: it.id,
        mailbox: it.mailbox || 'Inbox',
        account: it.account || '',
      });
      this.items = this.items.filter((x) => x.id !== it.id);
    },
  };
}

window.HimaWeb = {
  messageView,

  applyI18n(root) {
    const apply = (strings, locale) => {
      if (locale) document.documentElement.lang = locale;
      const scope = root || document;
      scope.querySelectorAll('[data-i18n]').forEach((el) => {
        const k = el.getAttribute('data-i18n');
        if (!(k && strings[k])) return;
        // Ne pas écraser le HTML riche (liens/code) sauf éléments simples
        const tag = el.tagName;
        if (
          el.children.length &&
          tag !== 'BUTTON' &&
          tag !== 'A' &&
          tag !== 'OPTION' &&
          tag !== 'SUMMARY' &&
          tag !== 'LABEL' &&
          tag !== 'SPAN' &&
          tag !== 'P' &&
          tag !== 'H1' &&
          tag !== 'H2' &&
          tag !== 'H3' &&
          tag !== 'H4'
        ) {
          return;
        }
        // Remplacer le texte même si l’élément ne contient que du texte (pas d’enfants)
        if (!el.children.length || tag === 'OPTION' || tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') {
          el.textContent = strings[k];
        } else if (tag === 'P' || tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'SPAN' || tag === 'LABEL') {
          // Si data-i18n est sur un conteneur avec enfants, ne pas écraser le HTML
          // (les chaînes complexes sont découpées en spans data-i18n).
          return;
        } else {
          el.textContent = strings[k];
        }
      });
      scope.querySelectorAll('[data-i18n-title]').forEach((el) => {
        const k = el.getAttribute('data-i18n-title');
        if (k && strings[k]) el.setAttribute('title', strings[k]);
      });
      scope.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
        const k = el.getAttribute('data-i18n-placeholder');
        if (k && strings[k]) el.setAttribute('placeholder', strings[k]);
      });
      scope.querySelectorAll('[data-i18n-aria]').forEach((el) => {
        const k = el.getAttribute('data-i18n-aria');
        if (k && strings[k]) el.setAttribute('aria-label', strings[k]);
      });
      scope.querySelectorAll('[data-i18n-label]').forEach((el) => {
        const k = el.getAttribute('data-i18n-label');
        if (k && strings[k]) el.setAttribute('data-label', strings[k]);
      });
      scope.querySelectorAll('[data-i18n-value]').forEach((el) => {
        const k = el.getAttribute('data-i18n-value');
        if (k && strings[k]) el.setAttribute('value', strings[k]);
      });
      const uiForm = scope.querySelector
        ? scope.querySelector('form.settings-autosave[hx-post="/settings/ui"], form.settings-autosave[action="/settings/ui"]')
        : null;
      const form =
        uiForm ||
        document.querySelector(
          'form.settings-autosave[hx-post="/settings/ui"], form.settings-autosave[action*="/settings/ui"]'
        );
      if (form) this.applyUiFromForm(form);
    };

    if (this._i18nStrings) {
      apply(this._i18nStrings, this._i18nLocale);
      return Promise.resolve();
    }

    return fetch('/api/i18n')
      .then((r) => r.json())
      .then((data) => {
        this._i18nStrings = (data && data.strings) || {};
        this._i18nLocale = (data && data.locale) || 'fr';
        try {
          localStorage.setItem('himaweb-locale', this._i18nLocale);
        } catch (_) {}
        apply(this._i18nStrings, this._i18nLocale);
      })
      .catch(() => {});
  },

  t(key, vars) {
    const s = this._i18nStrings || {};
    let out = s[key] || key;
    if (vars && typeof vars === 'object') {
      Object.keys(vars).forEach((k) => {
        out = out.split(`{${k}}`).join(String(vars[k]));
      });
    }
    return out;
  },

  emptyReadHtml() {
    const msg = this.t('mail.select_message');
    const text = msg === 'mail.select_message' ? 'Sélectionnez un message' : msg;
    return `<div class="empty-read"><i data-lucide="mail-open"></i><p data-i18n="mail.select_message">${text}</p></div>`;
  },

  maybeCheckUpdatesOnce() {
    try {
      if (sessionStorage.getItem('himaweb-update-checked') === '1') return;
      sessionStorage.setItem('himaweb-update-checked', '1');
    } catch (_) {
      return;
    }
    setTimeout(() => {
      fetch('/api/updates/check')
        .then((r) => r.json())
        .then((info) => {
          if (!info || !info.newer || info.error) return;
          const bar = document.createElement('div');
          bar.className = 'offline-strip update-toast';
          const current = String(info.current || '').replace(/</g, '');
          const latest = String(info.latest || '').replace(/</g, '');
          const cmd = String(info.winget_cmd || 'winget upgrade Morglaf.HimaWeb').replace(/</g, '');
          const toast = this.t('updates.toast');
          const settings = this.t('updates.open_settings');
          const versions = current
            ? '<strong>' + current + '</strong> → <strong>' + latest + '</strong>'
            : '<strong>' + latest + '</strong>';
          bar.innerHTML =
            toast +
            ' (' +
            versions +
            ') — <a href="/settings#updates">' +
            settings +
            '</a> ou <code>' +
            cmd +
            '</code>';
          document.body.prepend(bar);
        })
        .catch(() => {});
    }, 4000);
  },

  openInboxSummary() {
    let host = document.getElementById('inbox-summary-host');
    if (!host) {
      host = document.createElement('div');
      host.id = 'inbox-summary-host';
      document.body.appendChild(host);
    } else if (host.parentElement !== document.body) {
      // Sortir du layout mail (overflow / stacking context) pour la modal fixed
      document.body.appendChild(host);
    }
    let root = host.querySelector('[data-inbox-summary]');
    if (!root) {
      host.innerHTML = `
<div data-inbox-summary class="modal-backdrop inbox-summary-backdrop" x-data="inboxSummaryModal"
     x-show="visible" x-cloak
     @keydown.escape.window="closeModal()"
     @click.self="closeModal()">
  <div class="modal-panel inbox-summary-panel" @click.stop>
    <div class="flex items-center justify-between mb-3">
      <h2 class="font-display text-xl">Résumé inbox</h2>
      <button type="button" class="icon-btn" @click="closeModal()" title="Fermer"><i data-lucide="x"></i></button>
    </div>
    <p class="muted tiny mb-3" x-show="busy">Analyse en cours…</p>
    <p class="offline-strip mb-3" x-show="error" x-text="error"></p>
    <ul class="inbox-summary-list" x-show="!busy && !error">
      <template x-for="it in items" :key="it.id">
        <li class="inbox-summary-row">
          <div class="inbox-summary-meta">
            <strong class="inbox-summary-from" x-text="it.from || '—'"></strong>
            <span class="muted tiny" x-text="it.subject || ''"></span>
            <p class="inbox-summary-text" x-text="it.summary || ''"></p>
          </div>
          <div class="inbox-summary-actions">
            <button type="button" class="icon-btn" title="Répondre" @click="reply(it)"><i data-lucide="reply"></i></button>
            <button type="button" class="icon-btn" title="Archiver + lu" @click="archiveRead(it)"><i data-lucide="archive"></i></button>
            <button type="button" class="icon-btn" title="Supprimer" @click="remove(it)"><i data-lucide="trash-2"></i></button>
          </div>
        </li>
      </template>
    </ul>
    <p class="muted tiny" x-show="!busy && !error && items.length === 0">Aucun message à résumer.</p>
  </div>
</div>`;
      if (window.Alpine && typeof Alpine.initTree === 'function') {
        Alpine.initTree(host);
      }
      root = host.querySelector('[data-inbox-summary]');
    }
    // Différer l’ouverture : le clic d’ouverture ne doit pas être pris pour un click.outside
    const start = () => {
      const data =
        (root && root._x_dataStack && root._x_dataStack[0]) ||
        (root && window.Alpine && Alpine.$data(root));
      if (data && typeof data.load === 'function') data.load();
      if (window.lucide) lucide.createIcons();
    };
    if (window.Alpine && typeof Alpine.nextTick === 'function') {
      Alpine.nextTick(start);
    } else {
      setTimeout(start, 0);
    }
  },

  openAttPreview(el) {
    if (!el) return;
    const previewUrl = el.getAttribute('data-preview-url');
    const downloadUrl = el.getAttribute('data-download-url') || previewUrl;
    const filename = el.getAttribute('data-filename') || 'pièce jointe';
    const mime = (el.getAttribute('data-mime') || '').toLowerCase();
    const modal = document.getElementById('att-preview-modal');
    const body = document.getElementById('att-preview-body');
    const title = document.getElementById('att-preview-title');
    const dl = document.getElementById('att-preview-download');
    if (!modal || !body || !title || !dl || !previewUrl) return;
    if (modal.parentElement !== document.body) {
      document.body.appendChild(modal);
    }
    title.textContent = filename;
    dl.href = downloadUrl;
    dl.setAttribute('download', filename);
    body.innerHTML = '';
    if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(filename)) {
      const img = document.createElement('img');
      img.src = previewUrl;
      img.alt = filename;
      img.className = 'att-preview-img';
      body.appendChild(img);
    } else {
      const frame = document.createElement('iframe');
      frame.src = previewUrl;
      frame.title = filename;
      frame.className = 'att-preview-frame';
      body.appendChild(frame);
    }
    modal.hidden = false;
    if (window.lucide) lucide.createIcons();
    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        document.removeEventListener('keydown', onKey);
        this.closeAttPreview();
      }
    };
    document.addEventListener('keydown', onKey);
  },

  closeAttPreview() {
    const modal = document.getElementById('att-preview-modal');
    const body = document.getElementById('att-preview-body');
    if (body) body.innerHTML = '';
    if (modal) modal.hidden = true;
  },

  async openRawSource(el) {
    if (!el) return;
    const mailbox = el.getAttribute('data-mailbox') || '';
    const id = el.getAttribute('data-message-id') || '';
    const account = el.getAttribute('data-account') || '';
    if (!mailbox || !id) return;
    const params = new URLSearchParams({ mailbox, id });
    if (account) params.set('account', account);
    let text = '';
    try {
      const res = await fetch('/api/mail/raw?' + params.toString());
      text = await res.text();
      if (!res.ok) {
        await this.alertDialog(text || 'Erreur', this.t('mail.view_source') || 'Voir la source');
        return;
      }
    } catch (_) {
      await this.alertDialog(
        'Échec du chargement',
        this.t('mail.view_source') || 'Voir la source'
      );
      return;
    }
    let backdrop = document.getElementById('himaweb-raw-source');
    if (backdrop) backdrop.remove();
    backdrop = document.createElement('div');
    backdrop.id = 'himaweb-raw-source';
    backdrop.className = 'att-preview-backdrop';
    const esc = (s) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    backdrop.innerHTML = `
      <div class="att-preview-dialog" role="dialog" aria-modal="true">
        <header class="att-preview-bar">
          <span class="att-preview-title">${esc(this.t('mail.view_source') || 'Voir la source')}</span>
          <div class="att-preview-actions">
            <button type="button" class="icon-btn" data-raw="copy" title="${esc(this.t('mail.copy_source') || 'Copier')}">
              <i data-lucide="copy"></i>
            </button>
            <button type="button" class="icon-btn" data-raw="close" title="${esc(this.t('common.close') || 'Fermer')}">
              <i data-lucide="x"></i>
            </button>
          </div>
        </header>
        <pre class="msg-source-pre" tabindex="0"></pre>
      </div>`;
    const pre = backdrop.querySelector('.msg-source-pre');
    if (pre) pre.textContent = text;
    const close = () => {
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
    };
    const onKey = (ev) => {
      if (ev.key === 'Escape') close();
    };
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) close();
    });
    backdrop.querySelector('[data-raw="close"]').onclick = close;
    backdrop.querySelector('[data-raw="copy"]').onclick = async () => {
      try {
        await navigator.clipboard.writeText(text);
      } catch (_) {}
    };
    document.body.appendChild(backdrop);
    document.addEventListener('keydown', onKey);
    if (window.lucide) lucide.createIcons();
  },


  _lastUnreadTotal: null,
  _lastNotifyTotal: null,
  _lastUnreadByFolder: null,
  _folderClicksBound: false,
  _folderTreeBound: false,
  _resizeBound: false,
  _confirmDelete: true,
  _mailUndoStack: [],
  _mailUndoMax: 20,

  settingsSaved(form, evt) {
    if (!form) return;
    if (evt && evt.detail && evt.detail.successful === false) return;
    this.applyUiFromForm(form);
    const el = form.querySelector('.settings-saved');
    if (!el) return;
    el.hidden = false;
    clearTimeout(form._savedTimer);
    form._savedTimer = setTimeout(() => {
      el.hidden = true;
    }, 1600);
  },

  applyUiFromForm(form) {
    if (!form) return;
    const root = document.documentElement;
    const num = (name, fallback) => {
      const el = form.querySelector(`[name="${name}"]`);
      if (!el || el.value === '' || el.value == null) return fallback;
      const n = Number(el.value);
      return Number.isFinite(n) ? n : fallback;
    };
    const font = num('ui_font_scale', 1);
    const radius = num('ui_radius', 2);
    const space = num('ui_space', 1);
    const rail = num('ui_rail', 260);
    const list = num('ui_list', 380);
    root.style.setProperty('--font-scale', font.toFixed(2));
    root.style.setProperty('--radius', `${Math.round(radius)}px`);
    root.style.setProperty('--ui-space', space.toFixed(2));
    root.style.setProperty('--rail', `${Math.round(rail)}px`);
    root.style.setProperty('--list', `${Math.round(list)}px`);

    const setLabel = (name, valueSuffix) => {
      const lab = form.querySelector(`[data-ui-label="${name}"]`);
      if (!lab) return;
      const key = lab.getAttribute('data-i18n-base');
      const base = key ? this.t(key) : lab.textContent.replace(/\s*\([^)]*\)\s*$/, '');
      const label = base === key ? lab.textContent.replace(/\s*\([^)]*\)\s*$/, '') : base;
      lab.textContent = `${label} (${valueSuffix})`;
    };
    setLabel('ui_font_scale', font.toFixed(2));
    setLabel('ui_radius', `${Math.round(radius)} px`);
    setLabel('ui_space', space.toFixed(2));
  },

  bindUiPreview() {
    if (this._uiPreviewBound) return;
    this._uiPreviewBound = true;
    document.addEventListener('input', (ev) => {
      const t = ev.target;
      if (!t || !t.name) return;
      const form = t.closest('form.settings-autosave');
      if (!form) return;
      const action = form.getAttribute('hx-post') || form.getAttribute('action') || '';
      if (!action.includes('/settings/ui')) return;
      if (
        ![
          'ui_font_scale',
          'ui_radius',
          'ui_space',
          'ui_rail',
          'ui_list',
        ].includes(t.name)
      ) {
        return;
      }
      this.applyUiFromForm(form);
    });
  },

  async loadPrefs() {
    try {
      const res = await fetch('/api/prefs', { headers: { Accept: 'application/json' } });
      const data = await res.json();
      if (typeof data.confirm_delete === 'boolean') {
        this._confirmDelete = data.confirm_delete;
      }
    } catch (_) {}
  },

  async setConfirmDelete(enabled) {
    this._confirmDelete = !!enabled;
    try {
      const body = new URLSearchParams();
      if (enabled) body.set('confirm_delete', '1');
      await fetch('/settings/confirm-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
    } catch (_) {}
  },

  confirmDelete(message) {
    return new Promise((resolve) => {
      if (!this._confirmDelete) {
        resolve(true);
        return;
      }
      let backdrop = document.getElementById('himaweb-confirm');
      if (backdrop) backdrop.remove();
      backdrop = document.createElement('div');
      backdrop.id = 'himaweb-confirm';
      backdrop.className = 'confirm-backdrop';
      backdrop.innerHTML = `
        <div class="modal-panel confirm-panel" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
          <h2 id="confirm-title" class="font-display text-xl">${this.t('common.confirm')}</h2>
          <p class="confirm-message"></p>
          <label class="toggle-row confirm-dont-ask">
            <span>${this.t('common.dont_ask')}</span>
            <input type="checkbox" class="toggle" id="confirm-dont-ask" />
          </label>
          <div class="btn-row confirm-actions">
            <button type="button" class="btn ghost" data-confirm="no">${this.t('common.cancel')}</button>
            <button type="button" class="btn danger" data-confirm="yes">${this.t('common.delete')}</button>
          </div>
        </div>`;
      backdrop.querySelector('.confirm-message').textContent = message;
      const finish = async (ok) => {
        const dont = backdrop.querySelector('#confirm-dont-ask');
        if (ok && dont && dont.checked) {
          await this.setConfirmDelete(false);
        }
        backdrop.remove();
        resolve(ok);
      };
      backdrop.addEventListener('click', (ev) => {
        if (ev.target === backdrop) finish(false);
      });
      backdrop.querySelector('[data-confirm="no"]').onclick = () => finish(false);
      backdrop.querySelector('[data-confirm="yes"]').onclick = () => finish(true);
      document.addEventListener(
        'keydown',
        function onKey(ev) {
          if (ev.key === 'Escape') {
            document.removeEventListener('keydown', onKey);
            finish(false);
          } else if (ev.key === 'Enter') {
            document.removeEventListener('keydown', onKey);
            finish(true);
          }
        },
        { once: true }
      );
      document.body.appendChild(backdrop);
      if (window.lucide) lucide.createIcons();
      const yes = backdrop.querySelector('[data-confirm="yes"]');
      if (yes) yes.focus();
    });
  },

  /** Modal d’alerte (erreurs compose, etc.) — ne quitte pas la page. */
  alertDialog(message, title) {
    return new Promise((resolve) => {
      let backdrop = document.getElementById('himaweb-alert');
      if (backdrop) backdrop.remove();
      backdrop = document.createElement('div');
      backdrop.id = 'himaweb-alert';
      backdrop.className = 'confirm-backdrop';
      const heading = title || this.t('common.error') || 'Erreur';
      const okLabel = this.t('common.close') || 'Fermer';
      backdrop.innerHTML = `
        <div class="modal-panel confirm-panel" role="alertdialog" aria-modal="true" aria-labelledby="alert-title">
          <h2 id="alert-title" class="font-display text-xl"></h2>
          <p class="confirm-message"></p>
          <div class="btn-row confirm-actions">
            <button type="button" class="btn" data-alert="ok"></button>
          </div>
        </div>`;
      backdrop.querySelector('#alert-title').textContent = heading;
      backdrop.querySelector('.confirm-message').textContent = message || '';
      backdrop.querySelector('[data-alert="ok"]').textContent = okLabel;
      const finish = () => {
        backdrop.remove();
        resolve();
      };
      backdrop.addEventListener('click', (ev) => {
        if (ev.target === backdrop) finish();
      });
      backdrop.querySelector('[data-alert="ok"]').onclick = () => finish();
      document.addEventListener(
        'keydown',
        function onKey(ev) {
          if (ev.key === 'Escape' || ev.key === 'Enter') {
            document.removeEventListener('keydown', onKey);
            finish();
          }
        },
        { once: true }
      );
      document.body.appendChild(backdrop);
      const ok = backdrop.querySelector('[data-alert="ok"]');
      if (ok) ok.focus();
    });
  },

  /** Confirmation générique (sans « ne plus demander »). */
  confirmDialog(message, opts = {}) {
    return new Promise((resolve) => {
      let backdrop = document.getElementById('himaweb-confirm-dlg');
      if (backdrop) backdrop.remove();
      backdrop = document.createElement('div');
      backdrop.id = 'himaweb-confirm-dlg';
      backdrop.className = 'confirm-backdrop';
      const title = opts.title || this.t('common.confirm') || 'Confirmation';
      const cancelLabel = opts.cancelLabel || this.t('common.cancel') || 'Annuler';
      const confirmLabel = opts.confirmLabel || this.t('common.confirm') || 'OK';
      const danger = !!opts.danger;
      backdrop.innerHTML = `
        <div class="modal-panel confirm-panel" role="dialog" aria-modal="true" aria-labelledby="confirm-dlg-title">
          <h2 id="confirm-dlg-title" class="font-display text-xl"></h2>
          <p class="confirm-message"></p>
          <div class="btn-row confirm-actions">
            <button type="button" class="btn ghost" data-confirm="no"></button>
            <button type="button" class="btn${danger ? ' danger' : ''}" data-confirm="yes"></button>
          </div>
        </div>`;
      backdrop.querySelector('#confirm-dlg-title').textContent = title;
      backdrop.querySelector('.confirm-message').textContent = message || '';
      backdrop.querySelector('[data-confirm="no"]').textContent = cancelLabel;
      backdrop.querySelector('[data-confirm="yes"]').textContent = confirmLabel;
      const finish = (ok) => {
        backdrop.remove();
        resolve(ok);
      };
      backdrop.addEventListener('click', (ev) => {
        if (ev.target === backdrop) finish(false);
      });
      backdrop.querySelector('[data-confirm="no"]').onclick = () => finish(false);
      backdrop.querySelector('[data-confirm="yes"]').onclick = () => finish(true);
      document.addEventListener(
        'keydown',
        function onKey(ev) {
          if (ev.key === 'Escape') {
            document.removeEventListener('keydown', onKey);
            finish(false);
          } else if (ev.key === 'Enter') {
            document.removeEventListener('keydown', onKey);
            finish(true);
          }
        },
        { once: true }
      );
      document.body.appendChild(backdrop);
      const yes = backdrop.querySelector('[data-confirm="yes"]');
      if (yes) yes.focus();
    });
  },

  /**
   * Choix multi-boutons. Résout `null` (annuler) ou l’`id` du choix.
   * opts.choices = [{ id, label, danger? }, ...]
   */
  choiceDialog(message, opts = {}) {
    return new Promise((resolve) => {
      let backdrop = document.getElementById('himaweb-choice-dlg');
      if (backdrop) backdrop.remove();
      backdrop = document.createElement('div');
      backdrop.id = 'himaweb-choice-dlg';
      backdrop.className = 'confirm-backdrop';
      const title = opts.title || this.t('common.confirm') || 'Confirmation';
      const cancelLabel = opts.cancelLabel || this.t('common.cancel') || 'Annuler';
      const choices = Array.isArray(opts.choices) ? opts.choices : [];
      const buttons = choices
        .map(
          (c, i) =>
            `<button type="button" class="btn${c.danger ? ' danger' : ''}" data-choice="${i}"></button>`
        )
        .join('');
      backdrop.innerHTML = `
        <div class="modal-panel confirm-panel" role="dialog" aria-modal="true">
          <h2 class="font-display text-xl" data-choice-title></h2>
          <p class="confirm-message"></p>
          <div class="btn-row confirm-actions" style="flex-wrap:wrap">
            <button type="button" class="btn ghost" data-choice="cancel"></button>
            ${buttons}
          </div>
        </div>`;
      backdrop.querySelector('[data-choice-title]').textContent = title;
      backdrop.querySelector('.confirm-message').textContent = message || '';
      backdrop.querySelector('[data-choice="cancel"]').textContent = cancelLabel;
      choices.forEach((c, i) => {
        const btn = backdrop.querySelector(`[data-choice="${i}"]`);
        if (btn) btn.textContent = c.label || c.id;
      });
      const finish = (val) => {
        backdrop.remove();
        resolve(val);
      };
      backdrop.addEventListener('click', (ev) => {
        if (ev.target === backdrop) finish(null);
      });
      backdrop.querySelector('[data-choice="cancel"]').onclick = () => finish(null);
      choices.forEach((c, i) => {
        const btn = backdrop.querySelector(`[data-choice="${i}"]`);
        if (btn) btn.onclick = () => finish(c.id);
      });
      document.addEventListener(
        'keydown',
        function onKey(ev) {
          if (ev.key === 'Escape') {
            document.removeEventListener('keydown', onKey);
            finish(null);
          }
        },
        { once: true }
      );
      document.body.appendChild(backdrop);
    });
  },

  /** Intercepte un submit de formulaire → modale, puis resoumet si OK. */
  confirmSubmit(ev, message, opts) {
    const form = ev && ev.target;
    if (!form || form.tagName !== 'FORM') return false;
    if (form.dataset.himaConfirmed === '1') {
      delete form.dataset.himaConfirmed;
      return true;
    }
    ev.preventDefault();
    const o = Object.assign(
      {
        danger: true,
        confirmLabel: this.t('common.delete') || 'Supprimer',
      },
      opts || {}
    );
    this.confirmDialog(message, o).then((ok) => {
      if (!ok) return;
      form.dataset.himaConfirmed = '1';
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.submit();
    });
    return false;
  },

  /** Intercepte un clic (ex. submit name=clear) → modale, puis reclic si OK. */
  confirmClick(ev, message, opts) {
    const el = ev && (ev.currentTarget || ev.target);
    if (!el) return false;
    if (el.dataset.himaConfirmed === '1') {
      delete el.dataset.himaConfirmed;
      return true;
    }
    ev.preventDefault();
    const o = Object.assign(
      {
        danger: true,
        confirmLabel: this.t('common.delete') || 'Supprimer',
      },
      opts || {}
    );
    this.confirmDialog(message, o).then((ok) => {
      if (!ok) return;
      el.dataset.himaConfirmed = '1';
      el.click();
    });
    return false;
  },

  pushMailUndo(entry) {
    if (!entry || !entry.items || !entry.items.length) return;
    const usable = entry.items.filter(
      (it) => it.messageId && it.fromMailbox && it.toMailbox && !it.permanent
    );
    if (!usable.length) return;
    this._mailUndoStack.push({ type: entry.type || 'delete', items: usable });
    while (this._mailUndoStack.length > this._mailUndoMax) {
      this._mailUndoStack.shift();
    }
    this.showUndoToast(usable.length);
  },

  showUndoToast(n) {
    let toast = document.getElementById('mail-undo-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'mail-undo-toast';
      toast.className = 'mail-undo-toast';
      document.body.appendChild(toast);
    }
    const label = n === 1 ? '1 message' : `${n} messages`;
    toast.innerHTML = `<span>${label} — Ctrl+Z pour annuler</span>
      <button type="button" class="linkish" id="mail-undo-btn">Annuler</button>`;
    const btn = document.getElementById('mail-undo-btn');
    if (btn) btn.onclick = () => this.undoLastMailOp();
    clearTimeout(this._undoToastTimer);
    this._undoToastTimer = setTimeout(() => {
      if (toast) toast.remove();
    }, 8000);
  },

  showAppToast(message, opts = {}) {
    const text = String(message || '').trim();
    if (!text) return;
    const variant = opts.variant || 'info';
    const duration = typeof opts.duration === 'number' ? opts.duration : 3500;
    let toast = document.getElementById('app-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'app-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body.appendChild(toast);
    }
    toast.className = 'app-toast' + (variant === 'success' ? ' is-success' : '');
    toast.innerHTML =
      (variant === 'success'
        ? '<i data-lucide="check-circle-2" class="app-toast-icon"></i>'
        : '') +
      '<span class="app-toast-text"></span>';
    const label = toast.querySelector('.app-toast-text');
    if (label) label.textContent = text;
    hwRenderIcons(toast);
    clearTimeout(this._appToastTimer);
    clearTimeout(this._appToastLeaveTimer);
    this._appToastTimer = setTimeout(() => {
      if (!toast) return;
      toast.classList.add('is-leaving');
      this._appToastLeaveTimer = setTimeout(() => {
        if (toast && toast.parentNode) toast.remove();
      }, 220);
    }, duration);
  },

  consumeFlashToast() {
    let raw;
    try {
      raw = sessionStorage.getItem('himaweb-flash');
      if (raw) sessionStorage.removeItem('himaweb-flash');
    } catch (_) {
      return;
    }
    if (!raw) return;
    try {
      const data = JSON.parse(raw);
      const msg = (data && data.message) || '';
      if (!msg) return;
      this.showAppToast(msg, {
        variant: (data && data.type) || 'info',
      });
    } catch (_) {}
  },

  isUnreadFilterActive() {
    const hid = document.getElementById('mail-unread-only');
    return !!(hid && hid.value === '1');
  },

  toggleUnreadFilter(btn) {
    const hid = document.getElementById('mail-unread-only');
    if (!hid) return;
    const next = hid.value === '1' ? '0' : '1';
    hid.value = next;
    const active = next === '1';
    if (btn) {
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      const icon = btn.querySelector('[data-lucide]');
      if (icon) {
        icon.setAttribute('data-lucide', active ? 'mails' : 'mail');
        if (window.lucide) lucide.createIcons({ nodes: [btn] });
      }
    }
    this.showListLoading();
    this.reloadEnvelopeList({ fresh: true });
  },

  reloadEnvelopeList({ fresh = false } = {}) {
    const listEl = document.getElementById('envelope-list');
    if (!listEl || !window.htmx) return;
    const mb =
      (document.getElementById('current-mailbox') &&
        document.getElementById('current-mailbox').value) ||
      'Inbox';
    const ac =
      (document.getElementById('current-account') &&
        document.getElementById('current-account').value) ||
      '';
    const sortEl = document.getElementById('mail-sort');
    const sort = (sortEl && sortEl.value) || 'date_desc';
    let url =
      '/partials/envelopes?mailbox=' +
      encodeURIComponent(mb) +
      '&sort=' +
      encodeURIComponent(sort) +
      '&page=1';
    if (ac) url += '&account=' + encodeURIComponent(ac);
    if (this.isUnreadFilterActive()) url += '&unread_only=1';
    if (fresh) url += '&fresh=1';
    window.htmx.ajax('GET', url, { target: '#envelope-list', swap: 'innerHTML' });
  },

  async undoLastMailOp() {
    const entry = this._mailUndoStack.pop();
    const toast = document.getElementById('mail-undo-toast');
    if (toast) toast.remove();
    if (!entry || !entry.items || !entry.items.length) return;
    HWProgress.begin();
    try {
      const res = await fetch('/api/mail/undo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          items: entry.items.map((it) => ({
            account: it.account || '',
            message_id: it.messageId,
            from_mailbox: it.fromMailbox,
            to_mailbox: it.toMailbox,
          })),
        }),
      });
      const data = await res.json();
      if (data && data.errors && data.errors.length) {
        console.warn('undo errors', data.errors);
        await this.alertDialog(data.errors.join('\n'));
      }
      if (data && data.restored > 0) {
        // Laisser IMAP propager le move avant de recharger la liste
        await new Promise((r) => setTimeout(r, 400));
        this.reloadEnvelopeList();
        this.reloadSidebar();
        this.pollUnread();
        const pane = document.getElementById('message-pane');
        if (pane) {
          pane.innerHTML = this.emptyReadHtml();
          hwRenderIcons(pane);
          this.applyI18n(pane);
        }
      }
    } catch (e) {
      console.error(e);
      await this.alertDialog('Échec de l’annulation');
    } finally {
      HWProgress.end();
    }
  },

  bindDeleteFormConfirm() {
    if (this._deleteFormBound) return;
    this._deleteFormBound = true;
    document.addEventListener(
      'submit',
      async (ev) => {
        const form = ev.target;
        if (!form || !form.matches) return;
        if (!form.matches('form[hx-post="/partials/message/delete"]')) return;
        ev.preventDefault();
        ev.stopPropagation();
        const ok = await this.confirmDelete(this.t('mail.delete_confirm'));
        if (!ok) return;
        const fd = new FormData(form);
        const id = String(fd.get('id') || '');
        const mailbox = String(fd.get('mailbox') || 'Inbox');
        const account = String(fd.get('account') || '');
        if (!id) return;
        const env = document.querySelector(
          `.envelope[data-id="${CSS.escape(id)}"]${account ? `[data-account="${CSS.escape(account)}"]` : ''}`
        );
        this.deleteMailsApi([
          {
            id,
            mailbox,
            account,
            messageId: (env && env.dataset.messageId) || '',
          },
        ]);
      },
      true
    );
  },

  markEnvelopeRead(id, account) {
    const acc = account || '';
    let changed = false;
    this.envelopeRoots().forEach((root) => {
      root.querySelectorAll('.envelope.unread').forEach((el) => {
        if (el.dataset.id !== String(id)) return;
        // Si account est fourni, filtrer ; sinon matcher l’id seul (NTFY, etc.)
        if (acc && (el.dataset.account || '') !== acc) return;
        el.classList.remove('unread');
        changed = true;
        el.querySelectorAll('.from strong').forEach((s) => {
          const parent = s.parentNode;
          while (s.firstChild) parent.insertBefore(s.firstChild, s);
          s.remove();
        });
      });
    });
    if (changed) this.bumpUnread(-1);
    this.scheduleMailRefresh({ envelopes: false, sidebar: false, unread: true, unreadDelay: 900 });
  },

  applyEnvelopeSeen(id, account, seen) {
    const acc = account || '';
    let changed = false;
    this.envelopeRoots().forEach((root) => {
      root.querySelectorAll('.envelope').forEach((el) => {
        if (el.dataset.id !== String(id)) return;
        if (acc && (el.dataset.account || '') !== acc) return;
        const wasUnread = el.classList.contains('unread');
        if (seen) {
          if (!wasUnread) return;
          el.classList.remove('unread');
          changed = true;
          el.querySelectorAll('.from strong').forEach((s) => {
            const parent = s.parentNode;
            while (s.firstChild) parent.insertBefore(s.firstChild, s);
            s.remove();
          });
        } else {
          if (wasUnread) return;
          el.classList.add('unread');
          changed = true;
          const from = el.querySelector('.from');
          if (from && !from.querySelector('strong')) {
            const strong = document.createElement('strong');
            while (from.firstChild) strong.appendChild(from.firstChild);
            from.appendChild(strong);
          }
        }
      });
    });
    if (changed) this.bumpUnread(seen ? -1 : 1);
    this.scheduleMailRefresh({ envelopes: false, sidebar: false, unread: true, unreadDelay: 900 });
  },

  bumpUnread(delta) {
    if (!delta) return;
    let n = this._lastUnreadTotal;
    if (n === null || n === undefined) {
      const badge = document.getElementById('unread-badge');
      n = badge && !badge.hidden ? parseInt(badge.textContent, 10) || 0 : 0;
    }
    n = Math.max(0, n + delta);
    this._lastUnreadTotal = n;
    const badge = document.getElementById('unread-badge');
    if (badge) {
      if (n > 0) {
        badge.hidden = false;
        badge.textContent = n > 99 ? '99+' : String(n);
      } else {
        badge.hidden = true;
        badge.textContent = '0';
      }
    }
    this.setUnreadFavicon(n);
    this.setUnreadTitle(n);
  },

  onQuickEventCreated() {
    const root = document.querySelector('.side-widget-inner');
    if (root && root._x_dataStack && root._x_dataStack[0]) {
      try {
        const d = root._x_dataStack[0];
        if (typeof d.closeModal === 'function') d.closeModal();
      } catch (_) {}
    }
    this.refreshSideWidget();
  },

  openMailMessage(mailbox, id, account) {
    if (!mailbox || !id || !window.htmx) return;
    let url =
      '/partials/message?mailbox=' +
      encodeURIComponent(mailbox) +
      '&id=' +
      encodeURIComponent(id);
    if (account) url += '&account=' + encodeURIComponent(account);
    const pane = document.getElementById('message-pane');
    if (!pane) {
      window.location.href =
        '/?mailbox=' + encodeURIComponent(mailbox) + (account ? '&account=' + encodeURIComponent(account) : '');
      return;
    }
    window.htmx.ajax('GET', url, { target: '#message-pane', swap: 'innerHTML' });
  },

  findEventModalData() {
    const roots = [
      document.querySelector('.side-widget-inner[x-data]'),
      document.querySelector('section.cal-root[x-data], .cal-page[x-data]'),
    ].filter(Boolean);
    for (const el of roots) {
      try {
        const d =
          (el._x_dataStack && el._x_dataStack[0]) ||
          (window.Alpine && Alpine.$data(el));
        if (d && typeof d.openEditObj === 'function') return d;
      } catch (_) {}
    }
    return null;
  },

  async linkMailToEvent(btn) {
    if (!btn) return;
    const mailbox = btn.getAttribute('data-mailbox') || '';
    const mailId = btn.getAttribute('data-message-id') || btn.getAttribute('data-id') || '';
    const account = btn.getAttribute('data-account') || '';
    const subject = btn.getAttribute('data-subject') || '';
    const messageId = btn.getAttribute('data-msgid') || '';
    if (!mailbox || !mailId) return;
    let events = [];
    try {
      const res = await fetch('/calendar/upcoming.json', { headers: { Accept: 'application/json' } });
      const data = await res.json();
      events = (data && data.events) || [];
    } catch (e) {
      console.warn(e);
    }
    if (!events.length) {
      await this.alertDialog(this.t('mail.link_event_none') || 'Aucun RDV à venir');
      return;
    }
    const opts = events
      .map(
        (e) =>
          `<option value="${String(e.calendarId).replace(/"/g, '&quot;')}::${String(e.id).replace(/"/g, '&quot;')}">${(e.summary || e.id).replace(/</g, '&lt;')} — ${(e.when || '').replace(/</g, '&lt;')}</option>`
      )
      .join('');
    const val = await this.promptSelect(
      this.t('mail.link_event_pick') || 'Choisir un événement',
      opts,
      { confirmLabel: this.t('mail.link_event') || 'Lier' }
    );
    if (!val) return;
    const sep = val.indexOf('::');
    if (sep < 0) return;
    const calendarId = val.slice(0, sep);
    const eventId = val.slice(sep + 2);
    try {
      const res = await fetch('/calendar/mail-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          calendar_id: calendarId,
          event_id: eventId,
          account,
          mailbox,
          mail_id: mailId,
          message_id: messageId,
          subject,
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        await this.alertDialog(data.error || 'Erreur');
        return;
      }
      await this.alertDialog(this.t('mail.link_event_ok') || 'Mail lié à l’événement');
      this.refreshMailEventLinks(mailbox, mailId, account);
    } catch (e) {
      console.error(e);
      await this.alertDialog('Échec du lien');
    }
  },

  async createEventFromMailAi(btn) {
    if (!btn) return;
    const mailbox = btn.getAttribute('data-mailbox') || '';
    const mailId = btn.getAttribute('data-message-id') || '';
    const account = btn.getAttribute('data-account') || '';
    const subject = btn.getAttribute('data-subject') || '';
    const from = btn.getAttribute('data-from') || '';
    const date = btn.getAttribute('data-date') || '';
    if (!mailbox || !mailId) return;
    HWProgress.begin();
    btn.disabled = true;
    try {
      const now = (() => {
        try {
          const d = new Date();
          const pad = (n) => String(n).padStart(2, '0');
          const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
          return (
            d.getFullYear() +
            '-' +
            pad(d.getMonth() + 1) +
            '-' +
            pad(d.getDate()) +
            ' ' +
            pad(d.getHours()) +
            ':' +
            pad(d.getMinutes()) +
            (tz ? ' (' + tz + ')' : '')
          );
        } catch (_) {
          return '';
        }
      })();
      const res = await fetch('/ai/api/event-from-mail', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          mailbox,
          id: mailId,
          account: account || null,
          subject,
          from,
          date,
          now,
        }),
      });
      const data = await res.json();
      if (!data || !data.ok || !data.event) {
        await this.alertDialog(
          (data && data.error) || this.t('mail.ai_event_fail') || 'Impossible de générer le RDV'
        );
        return;
      }
      const ev = data.event || {};
      const mail = data.mail || {};
      let modal = this.findEventModalData();
      if (!modal) {
        this.toggleSideWidget(true);
        await new Promise((r) => setTimeout(r, 400));
        modal = this.findEventModalData();
      }
      if (!modal) {
        await this.alertDialog('Ouvrez le panneau latéral pour créer le RDV');
        return;
      }
      const link = {
        account: mail.account || account || '',
        mailbox: mail.mailbox || mailbox,
        mailId: mail.mailId || mailId,
        messageId: '',
        subject: mail.subject || subject || '',
      };
      modal.setPendingMailLink(link);
      modal.openCreate(ev.date || '', ev.end_date || ev.endDate || ev.date || '');
      if (ev.summary) modal.summary = ev.summary;
      if (ev.start_time || ev.startTime) modal.startTime = ev.start_time || ev.startTime;
      if (ev.end_time || ev.endTime) modal.endTime = ev.end_time || ev.endTime;
      if (ev.end_date || ev.endDate) modal.endDate = ev.end_date || ev.endDate;
      if (ev.location != null) modal.location = ev.location;
      if (ev.description != null) modal.description = ev.description;
      if (ev.rrule) modal.rrule = ev.rrule;
      modal.mailLink = link;
      modal.aiPrompt = '';
    } catch (e) {
      console.error(e);
      await this.alertDialog(this.t('mail.ai_event_fail') || 'Impossible de générer le RDV');
    } finally {
      btn.disabled = false;
      HWProgress.end();
    }
  },

  async openEventFromMail(btn) {
    if (!btn) return;
    const calendarId = btn.getAttribute('data-calendar-id') || '';
    const eventId = btn.getAttribute('data-event-id') || '';
    if (!calendarId || !eventId) return;
    let modal = this.findEventModalData();
    if (!modal) {
      this.toggleSideWidget(true);
      await new Promise((r) => setTimeout(r, 400));
      modal = this.findEventModalData();
    }
    if (!modal) return;
    try {
      const res = await fetch(
        '/calendar/event.json?calendar=' +
          encodeURIComponent(calendarId) +
          '&id=' +
          encodeURIComponent(eventId)
      );
      const data = await res.json();
      if (data.error) {
        await this.alertDialog(data.error);
        return;
      }
      modal.openEditObj({
        id: eventId,
        calendar: calendarId,
        summary: data.summary || '',
        date: data.date || '',
        endDate: data.endDate || data.date || '',
        startTime: data.startTime || '10:00',
        endTime: data.endTime || '11:00',
        location: data.location || '',
        description: data.description || '',
        rrule: data.rrule || 'none',
        rruleFrequency: data.rruleFrequency,
        rruleInterval: data.rruleInterval,
        rruleCount: data.rruleCount,
        rruleUntil: data.rruleUntil,
        rruleByday: data.rruleByday,
        mailLink: data.mailLink || null,
      });
    } catch (e) {
      console.error(e);
    }
  },

  async refreshMailEventLinks(mailbox, mailId, account) {
    const bar = document.getElementById('mail-event-links');
    if (!bar || !mailbox || !mailId) return;
    try {
      let url =
        '/calendar/mail-link.json?mailbox=' +
        encodeURIComponent(mailbox) +
        '&mail_id=' +
        encodeURIComponent(mailId);
      if (account) url += '&account=' + encodeURIComponent(account);
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      const data = await res.json();
      const links = (data && data.links) || [];
      if (!links.length) {
        bar.innerHTML = '';
        bar.hidden = true;
        return;
      }
      bar.hidden = false;
      bar.innerHTML = links
        .map(
          (l) =>
            `<button type="button" class="btn secondary sm" data-calendar-id="${String(l.calendarId).replace(/"/g, '&quot;')}" data-event-id="${String(l.eventId).replace(/"/g, '&quot;')}" onclick="HimaWeb.openEventFromMail(this)"><i data-lucide="calendar"></i> ${(l.subject || this.t('mail.view_event') || 'RDV').replace(/</g, '&lt;')}</button>`
        )
        .join(' ');
      if (window.lucide) lucide.createIcons({ nodes: [...bar.querySelectorAll('[data-lucide]')] });
    } catch (_) {}
  },

  promptSelect(title, optionsHtml, opts) {
    opts = opts || {};
    return new Promise((resolve) => {
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop confirm-backdrop';
      backdrop.innerHTML = `<div class="modal-panel confirm-panel" role="dialog" aria-modal="true">
        <div class="modal-head"><h2 class="font-display text-xl">${String(title || '').replace(/</g, '&lt;')}</h2></div>
        <div class="confirm-body"><select id="hw-prompt-select" class="select w-full">${optionsHtml}</select></div>
        <div class="btn-row compose-actions">
          <button type="button" class="btn" data-ok>${(opts.confirmLabel || 'OK').replace(/</g, '&lt;')}</button>
          <button type="button" class="btn ghost" data-cancel>${(this.t('common.cancel') || 'Annuler').replace(/</g, '&lt;')}</button>
        </div>
      </div>`;
      const finish = (val) => {
        backdrop.remove();
        resolve(val);
      };
      backdrop.querySelector('[data-ok]').onclick = () => {
        const sel = backdrop.querySelector('#hw-prompt-select');
        finish(sel ? sel.value : '');
      };
      backdrop.querySelector('[data-cancel]').onclick = () => finish('');
      backdrop.addEventListener('click', (ev) => {
        if (ev.target === backdrop) finish('');
      });
      document.body.appendChild(backdrop);
    });
  },

  refreshSideWidget() {
    const body = document.querySelector('#side-widget .side-widget-body');
    if (body && window.htmx) {
      window.htmx.ajax('GET', '/partials/side-widget', { target: body, swap: 'innerHTML' });
    }
  },

  /** Toggle tâche sidebar : maj DOM locale, sans recharger le panneau. */
  onSideTodoToggled(form) {
    if (!form) return;
    const li = form.closest('li.todo-row');
    if (!li) return;
    const wasDone = (form.querySelector('[name="completed"]') || {}).value === '1';
    if (!wasDone) {
      // Vient d’être cochée → retirer des tâches ouvertes
      li.remove();
      return;
    }
    // Rouvrir : rester visible, basculer l’état local
    li.classList.remove('is-done');
    const completed = form.querySelector('[name="completed"]');
    if (completed) completed.value = '0';
    const btn = form.querySelector('.todo-check');
    if (btn) {
      btn.title = 'Terminer';
      const icon = btn.querySelector('[data-lucide], i');
      if (icon) {
        icon.setAttribute('data-lucide', 'square');
        if (window.lucide) lucide.createIcons({ nodes: [icon] });
      }
    }
  },

  /** Nouvelle tâche sidebar : reset form + refresh panneau (liste à jour). */
  onSideTodoCreated(form) {
    if (form) {
      const summary = form.querySelector('[name="summary"]');
      const due = form.querySelector('[name="due"]');
      if (summary) summary.value = '';
      if (due) due.value = '';
      const details = form.closest('details');
      if (details) details.open = false;
    }
    this.refreshSideWidget();
  },

  openCompose(url) {
    const layer = document.getElementById('compose-layer');
    if (!layer || !window.htmx) {
      window.location.href = url;
      return;
    }
    const u = new URL(url, window.location.origin);
    u.searchParams.set('embed', '1');
    window.htmx.ajax('GET', u.pathname + u.search, {
      target: '#compose-layer',
      swap: 'innerHTML',
    });
  },

  openMailto(href) {
    let url;
    try {
      url = new URL(href);
    } catch (_) {
      return;
    }
    const path = (url.pathname || '').replace(/^\/+/, '');
    const addrs = path
      .split(/[,;]/)
      .map((s) => decodeURIComponent(s.trim()))
      .filter(Boolean);
    const q = url.searchParams;
    const cc = (q.get('cc') || '')
      .split(/[,;]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const to = [...addrs, ...cc].join(', ');
    const compose = new URL('/compose', window.location.origin);
    if (to) compose.searchParams.set('to', to);
    const subject = q.get('subject');
    if (subject) compose.searchParams.set('subject', subject);
    const body = q.get('body');
    if (body) compose.searchParams.set('body', body);
    this.openCompose(compose.pathname + compose.search);
  },

  isIcsHref(href) {
    if (!href) return false;
    if (/^webcal:/i.test(href)) return true;
    try {
      const u = new URL(href, window.location.href);
      return /\.ics($|[?#])/i.test(u.pathname);
    } catch (_) {
      return /\.ics($|[?#])/i.test(href);
    }
  },

  async importIcsFromAttachment(el) {
    if (!el) return;
    const mailbox = el.getAttribute('data-mailbox') || '';
    const messageId = el.getAttribute('data-message-id') || '';
    const attachmentId = el.getAttribute('data-attachment-id') || '';
    const account = el.getAttribute('data-account') || '';
    if (!mailbox || !messageId || !attachmentId) return;
    await this.importIcs({
      mailbox,
      message_id: messageId,
      attachment_id: attachmentId,
      account,
    });
  },

  async importIcsFromUrl(href) {
    let url = (href || '').trim();
    if (!url) return;
    if (/^webcal:/i.test(url)) {
      url = url.replace(/^webcal:/i, 'https:');
    }
    await this.importIcs({ url });
  },

  async importIcs(source) {
    const calendars = await this.fetchCalendarOptions();
    if (!calendars || !calendars.length) {
      await this.alertDialog(
        this.t('mail.ics_no_calendar') || 'Aucun calendrier disponible',
        this.t('mail.ics_add') || 'Ajouter au calendrier'
      );
      return;
    }
    const preview = await this.fetchIcsPreview(source);
    if (preview && preview.error) {
      await this.alertDialog(
        preview.error || this.t('mail.ics_import_fail') || 'Import ICS échoué',
        this.t('mail.ics_add') || 'Ajouter au calendrier'
      );
      return;
    }
    const picked = await this.pickCalendar(calendars, preview || {});
    if (!picked) return;
    const body = new URLSearchParams();
    body.set('calendar', picked);
    Object.keys(source).forEach((k) => {
      if (source[k]) body.set(k, source[k]);
    });
    try {
      const res = await fetch('/calendar/import-ics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        await this.alertDialog(
          data.error || this.t('mail.ics_import_fail') || 'Import ICS échoué',
          this.t('mail.ics_add') || 'Ajouter au calendrier'
        );
        return;
      }
      const label = data.summary || this.t('mail.ics_imported') || 'Événement ajouté';
      await this.alertDialog(label, this.t('mail.ics_imported') || 'Événement ajouté');
    } catch (e) {
      await this.alertDialog(
        this.t('mail.ics_import_fail') || 'Import ICS échoué',
        this.t('mail.ics_add') || 'Ajouter au calendrier'
      );
    }
  },

  async fetchIcsPreview(source) {
    const body = new URLSearchParams();
    body.set('calendar', '_');
    Object.keys(source || {}).forEach((k) => {
      if (source[k]) body.set(k, source[k]);
    });
    try {
      const res = await fetch('/calendar/preview-ics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) return { error: data.error || 'preview failed' };
      return data;
    } catch (_) {
      return {};
    }
  },

  formatIcsPreviewHtml(preview) {
    const esc = (s) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    const summary = (preview && preview.summary) || '';
    const start = (preview && preview.start) || '';
    const end = (preview && preview.end) || '';
    const location = (preview && preview.location) || '';
    if (!summary && !start && !end && !location) return '';
    let when = '';
    if (start && end) when = `${esc(start)} → ${esc(end)}`;
    else if (start) when = esc(start);
    const rows = [];
    if (summary) {
      rows.push(
        `<div class="ics-preview-summary"><strong>${esc(summary)}</strong></div>`
      );
    }
    if (when) {
      rows.push(
        `<div class="ics-preview-when muted tiny">${esc(this.t('mail.ics_when') || 'Quand')} : ${when}</div>`
      );
    }
    if (location) {
      rows.push(
        `<div class="ics-preview-loc muted tiny">${esc(this.t('mail.ics_location') || 'Lieu')} : ${esc(location)}</div>`
      );
    }
    return `<div class="ics-preview-card">${rows.join('')}</div>`;
  },

  async fetchCalendarOptions() {
    try {
      const res = await fetch('/calendar/calendars.json');
      if (!res.ok) return [];
      const data = await res.json();
      return Array.isArray(data.calendars) ? data.calendars : [];
    } catch (_) {
      return [];
    }
  },

  pickCalendar(calendars, preview) {
    return new Promise((resolve) => {
      let backdrop = document.getElementById('himaweb-ics-pick');
      if (backdrop) backdrop.remove();
      backdrop = document.createElement('div');
      backdrop.id = 'himaweb-ics-pick';
      backdrop.className = 'confirm-backdrop';
      const opts = calendars
        .map(
          (c, i) =>
            `<option value="${String(c.id).replace(/"/g, '&quot;')}"${i === 0 ? ' selected' : ''}>${
              (c.name || c.id).replace(/</g, '&lt;')
            }</option>`
        )
        .join('');
      const previewHtml = this.formatIcsPreviewHtml(preview || {});
      const calBlock =
        calendars.length > 1
          ? `<p class="confirm-message muted">${this.t('mail.ics_pick_calendar') || 'Choisir un calendrier'}</p>
          <select class="select w-full" id="ics-cal-select">${opts}</select>`
          : `<input type="hidden" id="ics-cal-select" value="${String(calendars[0].id).replace(/"/g, '&quot;')}" />
          <p class="confirm-message muted">${(calendars[0].name || calendars[0].id).replace(/</g, '&lt;')}</p>`;
      backdrop.innerHTML = `
        <div class="modal-panel confirm-panel" role="dialog" aria-modal="true">
          <h2 class="font-display text-xl">${this.t('mail.ics_add') || 'Ajouter au calendrier'}</h2>
          ${previewHtml}
          ${calBlock}
          <div class="btn-row confirm-actions">
            <button type="button" class="btn ghost" data-ics="no">${this.t('common.cancel') || 'Annuler'}</button>
            <button type="button" class="btn" data-ics="yes">${this.t('mail.ics_add') || 'Ajouter'}</button>
          </div>
        </div>`;
      const finish = (val) => {
        document.removeEventListener('keydown', onKey);
        backdrop.remove();
        resolve(val);
      };
      const onKey = (ev) => {
        if (ev.key === 'Escape') finish(null);
      };
      backdrop.addEventListener('click', (ev) => {
        if (ev.target === backdrop) finish(null);
      });
      backdrop.querySelector('[data-ics="no"]').onclick = () => finish(null);
      backdrop.querySelector('[data-ics="yes"]').onclick = () => {
        const sel = backdrop.querySelector('#ics-cal-select');
        finish(sel ? sel.value : null);
      };
      document.body.appendChild(backdrop);
      document.addEventListener('keydown', onKey);
    });
  },

  closeComposeOverlay() {
    const layer = document.getElementById('compose-layer');
    if (!layer || !layer.innerHTML.trim()) return false;
    layer.innerHTML = '';
    return true;
  },

  scheduleMailRefresh({ envelopes = false, sidebar = true, unread = true, unreadDelay = 0 } = {}) {
    clearTimeout(this._mailRefreshTimer);
    this._mailRefreshTimer = setTimeout(() => {
      if (envelopes) this.reloadEnvelopes();
      if (sidebar) this.reloadSidebar();
      if (unread) {
        const run = () => {
          this.pollUnread().finally(() => {
            if (unreadDelay > 0) {
              clearTimeout(this._unreadConfirmTimer);
              this._unreadConfirmTimer = setTimeout(() => this.pollUnread(), unreadDelay);
            }
          });
        };
        run();
      }
    }, 250);
  },

  reloadSidebar() {
    const sidebar = document.getElementById('sidebar');
    if (!sidebar || !window.htmx) return;
    const mb =
      (document.getElementById('current-mailbox') &&
        document.getElementById('current-mailbox').value) ||
      'Inbox';
    const ac =
      (document.getElementById('current-account') &&
        document.getElementById('current-account').value) ||
      '';
    let url = '/partials/sidebar?mailbox=' + encodeURIComponent(mb);
    if (ac) url += '&account=' + encodeURIComponent(ac);
    window.htmx.ajax('GET', url, { target: '#sidebar', swap: 'innerHTML' });
  },

  bindColumnResize() {
    if (this._resizeBound) return;
    this._resizeBound = true;
    let drag = null;
    const root = () => document.documentElement;

    const onMove = (ev) => {
      if (!drag) return;
      const dx = ev.clientX - drag.startX;
      if (drag.kind === 'rail') {
        const w = Math.min(420, Math.max(160, drag.startW + dx));
        root().style.setProperty('--rail', w + 'px');
        drag.current = w;
      } else if (drag.kind === 'side') {
        // Poignée à gauche du panneau : tirer à gauche élargit.
        const w = Math.min(480, Math.max(200, drag.startW - dx));
        root().style.setProperty('--side', w + 'px');
        drag.current = w;
      } else {
        const w = Math.min(560, Math.max(240, drag.startW + dx));
        root().style.setProperty('--list', w + 'px');
        drag.current = w;
      }
    };
    const onUp = () => {
      if (!drag) return;
      document.querySelectorAll('.col-resizer').forEach((r) => r.classList.remove('dragging'));
      const kind = drag.kind;
      const val = drag.current;
      drag = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      if (val == null) return;
      const body = new URLSearchParams();
      if (kind === 'rail') body.set('rail', String(Math.round(val)));
      else if (kind === 'side') body.set('side', String(Math.round(val)));
      else body.set('list', String(Math.round(val)));
      fetch('/settings/ui/sizes', { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }).catch(() => {});
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointerdown', (ev) => {
      const handle = ev.target.closest('.col-resizer');
      if (!handle) return;
      ev.preventDefault();
      const kind = handle.getAttribute('data-resize');
      const cs = getComputedStyle(root());
      let startW;
      if (kind === 'rail') startW = parseFloat(cs.getPropertyValue('--rail')) || 260;
      else if (kind === 'side') startW = parseFloat(cs.getPropertyValue('--side')) || 280;
      else startW = parseFloat(cs.getPropertyValue('--list')) || 380;
      drag = { kind, startX: ev.clientX, startW, current: startW };
      handle.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    });
  },

  /* --- Retour visuel de chargement ------------------------------------ */

  /** Lignes fantômes imitant la liste d'enveloppes. */
  listSkeletonHtml(rows) {
    const widths = ['w-60', 'w-80', 'w-40', 'w-100', 'w-60'];
    let out = '<div class="hw-skeleton-list" aria-hidden="true">';
    for (let i = 0; i < (rows || 7); i++) {
      out +=
        '<div class="hw-skeleton-row">' +
        '<div class="hw-skeleton hw-skeleton-avatar"></div>' +
        '<div class="hw-skeleton-lines">' +
        '<div class="hw-skeleton hw-skeleton-line w-40"></div>' +
        `<div class="hw-skeleton hw-skeleton-line ${widths[i % widths.length]}"></div>` +
        '</div></div>';
    }
    return `${out}</div>`;
  },

  messageSkeletonHtml() {
    return (
      '<div class="hw-skeleton-message" aria-hidden="true">' +
      '<div class="hw-skeleton hw-skeleton-title"></div>' +
      '<div class="hw-skeleton hw-skeleton-meta"></div>' +
      '<div class="hw-skeleton-body">' +
      '<div class="hw-skeleton hw-skeleton-line w-100"></div>' +
      '<div class="hw-skeleton hw-skeleton-line w-100"></div>' +
      '<div class="hw-skeleton hw-skeleton-line w-80"></div>' +
      '<div class="hw-skeleton hw-skeleton-line w-100"></div>' +
      '<div class="hw-skeleton hw-skeleton-line w-60"></div>' +
      '</div></div>'
    );
  },

  /** Marque une zone comme en cours de mise à jour (lecteurs d'écran inclus). */
  setPaneBusy(el, busy) {
    if (!el) return;
    if (busy) el.setAttribute('aria-busy', 'true');
    else el.removeAttribute('aria-busy');
  },

  showMessageLoading() {
    const pane = document.getElementById('message-pane');
    if (!pane) return;
    this.setPaneBusy(pane, true);
    pane.innerHTML = this.messageSkeletonHtml();
  },

  showListLoading() {
    const list = document.getElementById('envelope-list');
    if (!list) return;
    this.setPaneBusy(list, true);
    list.removeAttribute('data-stale');
    list.innerHTML = this.listSkeletonHtml(8);
  },

  /** Surligne l'enveloppe ouverte dès le clic, avant la réponse serveur. */
  markEnvelopeOpening(env) {
    const list = document.getElementById('envelope-list') || document;
    list.querySelectorAll('.envelope.is-opening').forEach((el) => {
      if (el !== env) el.classList.remove('is-opening');
    });
    if (env) env.classList.add('is-opening');
  },

  clearEnvelopeOpening() {
    document
      .querySelectorAll('.envelope.is-opening')
      .forEach((el) => el.classList.remove('is-opening'));
  },

  /** Grise les enveloppes visées par une suppression / un déplacement en cours. */
  setEnvelopesPending(items, on) {
    (items || []).forEach((it) => {
      if (!it || !it.id) return;
      const acc = it.account || '';
      const sel = `.envelope[data-id="${cssEsc(String(it.id))}"]${
        acc ? `[data-account="${cssEsc(acc)}"]` : ''
      }`;
      document.querySelectorAll(sel).forEach((el) => el.classList.toggle('is-pending', !!on));
    });
  },

  /**
   * Les formulaires POST classiques (envoi, sync, CRUD calendrier/contacts)
   * provoquent une navigation complète : sans retour visuel, le clic semble
   * sans effet pendant toute la requête.
   */
  bindFormBusy() {
    if (this._formBusyBound) return;
    this._formBusyBound = true;
    document.addEventListener('submit', (ev) => {
      const form = ev.target;
      if (!form || !form.matches || ev.defaultPrevented) return;
      // HTMX gère déjà son propre cycle d'indicateurs.
      if (form.hasAttribute('hx-post') || form.hasAttribute('hx-get')) return;

      const btn =
        (ev.submitter && ev.submitter.tagName === 'BUTTON' ? ev.submitter : null) ||
        form.querySelector('button[type="submit"], button:not([type])');
      if (!btn || btn.dataset.hwBusy === '1') return;

      btn.dataset.hwBusy = '1';
      btn.classList.add('hw-busy');
      const spinner = document.createElement('span');
      spinner.className = 'hw-spinner';
      spinner.setAttribute('aria-hidden', 'true');
      btn.insertBefore(spinner, btn.firstChild);
      HWProgress.begin();

      // La page va être remplacée ; ce filet ne sert qu'en cas d'échec réseau.
      setTimeout(() => {
        if (btn.dataset.hwBusy !== '1') return;
        delete btn.dataset.hwBusy;
        btn.classList.remove('hw-busy');
        spinner.remove();
        HWProgress.end();
      }, 30000);
    });
  },

  envelopeRoots() {
    const roots = [
      document.getElementById('envelope-list'),
      document.getElementById('search-results'),
    ].filter(Boolean);
    return roots.length ? roots : [document];
  },

  /**
   * Au survol, précharge le corps dans le cache SQLite (pool de fond).
   * Plafonné à 2 requêtes simultanées, délai 150 ms, sans barre de progression.
   */
  bindMessagePrefetch() {
    if (this._prefetchBound) return;
    this._prefetchBound = true;
    this._prefetchSeen = new Set();
    this._prefetchReady = new Set();
    this._prefetchInflight = 0;
    this._prefetchTimer = null;
    this._prefetchUrl = null;

    const schedule = (env) => {
      const url = env.getAttribute('hx-get');
      if (!url || url === this._prefetchUrl) return;
      if (this._prefetchTimer) clearTimeout(this._prefetchTimer);
      this._prefetchUrl = url;
      this._prefetchTimer = setTimeout(() => {
        this._prefetchTimer = null;
        this.runMessagePrefetch(url);
      }, 150);
    };

    document.addEventListener('pointerover', (ev) => {
      const env = ev.target.closest && ev.target.closest('.envelope[hx-get]');
      if (!env) return;
      const from = ev.relatedTarget;
      if (from && env.contains(from)) return;
      schedule(env);
    });
    document.addEventListener('pointerout', (ev) => {
      const env = ev.target.closest && ev.target.closest('.envelope[hx-get]');
      if (!env) return;
      const to = ev.relatedTarget;
      if (to && env.contains(to)) return;
      if (this._prefetchTimer) {
        clearTimeout(this._prefetchTimer);
        this._prefetchTimer = null;
        this._prefetchUrl = null;
      }
    });
  },

  markMessagePrefetchReady(url) {
    if (!url) return;
    if (!this._prefetchReady) this._prefetchReady = new Set();
    this._prefetchReady.add(url);
    if (this._prefetchReady.size > 100) {
      const first = this._prefetchReady.values().next().value;
      this._prefetchReady.delete(first);
    }
  },

  isMessagePrefetchReady(url) {
    return !!(url && this._prefetchReady && this._prefetchReady.has(url));
  },

  runMessagePrefetch(url) {
    if (!url || this._prefetchInflight >= 2) return;
    if (this._prefetchReady && this._prefetchReady.has(url)) return;
    if (this._prefetchSeen.has(url)) return;
    this._prefetchSeen.add(url);
    if (this._prefetchSeen.size > 80) {
      const first = this._prefetchSeen.values().next().value;
      this._prefetchSeen.delete(first);
    }
    this._prefetchInflight += 1;
    const sep = url.includes('?') ? '&' : '?';
    fetch(`${url}${sep}prefetch=1`, { credentials: 'same-origin', headers: { Accept: 'text/plain' } })
      .then((res) => {
        if (res.ok || res.status === 204) this.markMessagePrefetchReady(url);
        else this._prefetchSeen.delete(url);
      })
      .catch(() => {
        this._prefetchSeen.delete(url);
      })
      .finally(() => {
        this._prefetchInflight = Math.max(0, this._prefetchInflight - 1);
      });
  },

  /** Précharge prev/next dans la liste après ouverture d’un message. */
  prefetchNeighborMessages(env) {
    if (!env || !env.parentElement) return;
    const list = [...(env.closest('#envelope-list, #search-results') || document)
      .querySelectorAll('.envelope[hx-get]')];
    const idx = list.indexOf(env);
    if (idx < 0) return;
    for (const neighbor of [list[idx + 1], list[idx - 1], list[idx + 2], list[idx - 2]]) {
      if (!neighbor) continue;
      const url = neighbor.getAttribute('hx-get');
      if (url) this.runMessagePrefetch(url);
    }
  },

  reconnectAccount(account) {
    const acc = (account || '').trim();
    if (!acc) return Promise.resolve();
    const body = new URLSearchParams();
    body.set('account', acc);
    return fetch('/api/mail/account/reconnect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    })
      .then((r) => r.json())
      .then((data) => {
        if (data && data.ok) {
          this.reloadSidebar && this.reloadSidebar();
          this.pollUnread && this.pollUnread();
          // Relancer la liste courante si elle concerne ce compte / fusion.
          const list = document.getElementById('envelope-list');
          if (list && window.htmx) {
            const ac =
              (document.getElementById('current-account') &&
                document.getElementById('current-account').value) ||
              '';
            const mb =
              (document.getElementById('current-mailbox') &&
                document.getElementById('current-mailbox').value) ||
              'Inbox';
            if (!ac || ac === acc) {
              let url =
                '/partials/envelopes?mailbox=' +
                encodeURIComponent(mb) +
                '&fresh=1';
              if (ac) url += '&account=' + encodeURIComponent(ac);
              window.htmx.ajax('GET', url, {
                target: '#envelope-list',
                swap: 'innerHTML',
              });
            }
          }
        }
      })
      .catch((e) => console.warn(e));
  },

  bindFolderClicks() {
    if (this._folderClicksBound) return;
    this._folderClicksBound = true;
    document.addEventListener('click', (ev) => {
      const disco = ev.target.closest('.folder-disco-btn');
      if (disco) {
        ev.preventDefault();
        ev.stopPropagation();
        this.reconnectAccount(disco.dataset.account || '');
        return;
      }
      const el = ev.target.closest('.folder-link[data-label], .folder-link-text[data-label]');
      if (!el || el.classList.contains('folder-acct-label')) return;
      const label = el.getAttribute('data-label');
      const title = document.getElementById('list-mailbox-label');
      if (title && label) title.textContent = label;
      const iconName = el.getAttribute('data-folder-icon') || 'folder';
      const iconEl = document.getElementById('list-mailbox-icon');
      if (iconEl) {
        iconEl.setAttribute('data-lucide', iconName);
        if (window.lucide) lucide.createIcons();
      }
      const color = el.getAttribute('data-account-color');
      const listTitle = document.getElementById('list-title');
      if (listTitle) {
        if (el.classList.contains('folder-merged') || !color) {
          listTitle.style.setProperty('--list-title-color', 'var(--accent)');
        } else {
          listTitle.style.setProperty('--list-title-color', color);
        }
      }
      const mb = document.getElementById('current-mailbox');
      const ac = document.getElementById('current-account');
      try {
        const raw = el.getAttribute('hx-get') || el.getAttribute('href') || '';
        const u = new URL(raw, window.location.origin);
        if (mb) mb.value = u.searchParams.get('mailbox') || 'Inbox';
        if (ac) ac.value = u.searchParams.get('account') || '';
      } catch (_) {}
      document.querySelectorAll('.folder-item').forEach((f) => f.classList.remove('active'));
      document.querySelectorAll('.folder-link').forEach((f) => f.classList.remove('active'));
      const row = el.closest('.folder-item');
      if (row) row.classList.add('active');
      else el.classList.add('active');
      const pane = document.getElementById('message-pane');
      if (pane) {
        pane.innerHTML = this.emptyReadHtml();
        if (window.lucide) lucide.createIcons(pane);
        this.applyI18n(pane);
      }
      // La liste va être remplacée par HTMX : montrer l'attente tout de suite.
      this.clearEnvelopeOpening();
      this.showListLoading();
    });
  },

  bindFolderTree(force) {
    const nav = document.getElementById('folder-nav');
    if (!nav) return;

    if (!this._folderTreeBound) {
      this._folderTreeBound = true;
      document.addEventListener('click', (ev) => {
        const btn = ev.target.closest('.folder-twist');
        if (!btn) return;
        const tree = btn.closest('#folder-nav');
        if (!tree) return;
        ev.preventDefault();
        ev.stopPropagation();
        const path = btn.getAttribute('data-twist');
        if (!path) return;
        const open = btn.getAttribute('aria-expanded') === 'true';
        window.HimaWeb.setFolderExpanded(tree, path, !open);
      });
    }

    // Replier tout (sauf profondeur 0), puis restaurer l’état mémorisé + chemin actif
    nav.querySelectorAll('.folder-row[data-depth]').forEach((row) => {
      const depth = parseInt(row.dataset.depth || '0', 10);
      row.classList.toggle('is-folded', depth > 0);
    });
    nav.querySelectorAll('.folder-twist').forEach((btn) => {
      btn.setAttribute('aria-expanded', 'false');
      btn.setAttribute('aria-label', this.t('mail.expand'));
      btn.classList.remove('open');
    });

    const remembered = this.getExpandedFolders();
    remembered.forEach((path) => {
      if (nav.querySelector(`.folder-row[data-tree-id="${cssEsc(path)}"]`)) {
        this.setFolderExpanded(nav, path, true, true);
      }
    });

    const current = nav.getAttribute('data-current') || '';
    const active = nav.querySelector('.folder-item.active');
    const activeRow = active && active.closest('.folder-row');
    if (activeRow) {
      let parentId = activeRow.dataset.parent || '';
      while (parentId) {
        this.setFolderExpanded(nav, parentId, true, true);
        const parentRow = nav.querySelector(`.folder-row[data-tree-id="${cssEsc(parentId)}"]`);
        parentId = parentRow ? parentRow.dataset.parent || '' : '';
      }
    } else if (current) {
      const parts = current.split('/');
      let acc = '';
      for (let i = 0; i < parts.length - 1; i++) {
        acc = acc ? acc + '/' + parts[i] : parts[i];
        const row = [...nav.querySelectorAll('.folder-row')].find((r) => {
          const id = r.dataset.treeId || '';
          return id === acc || id.endsWith('::' + acc);
        });
        if (row) this.setFolderExpanded(nav, row.dataset.treeId, true, true);
      }
    }

    // Fusionner : ne pas écraser les dossiers d’autres comptes absents de ce rendu.
    this.persistExpandedFoldersFromNav(nav);

    if (window.lucide) lucide.createIcons();
    void force;
  },

  getExpandedFolders() {
    try {
      let raw = localStorage.getItem('himaweb-folder-expand');
      // Migration depuis sessionStorage (ancienne clé)
      if (!raw) {
        raw = sessionStorage.getItem('himaweb-folder-expand');
        if (raw) {
          localStorage.setItem('himaweb-folder-expand', raw);
          try {
            sessionStorage.removeItem('himaweb-folder-expand');
          } catch (_) {}
        }
      }
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  },

  saveExpandedFolders(ids) {
    try {
      localStorage.setItem('himaweb-folder-expand', JSON.stringify([...new Set(ids)]));
    } catch (_) {}
  },

  /** Met à jour la mémoire pour les twists présents, conserve le reste (autres comptes). */
  persistExpandedFoldersFromNav(nav) {
    if (!nav) return;
    const present = new Set();
    nav.querySelectorAll('.folder-twist').forEach((btn) => {
      const p = btn.getAttribute('data-twist');
      if (p) present.add(p);
    });
    const openNow = [];
    nav.querySelectorAll('.folder-twist[aria-expanded="true"]').forEach((btn) => {
      const p = btn.getAttribute('data-twist');
      if (p) openNow.push(p);
    });
    const kept = this.getExpandedFolders().filter((id) => !present.has(id));
    this.saveExpandedFolders(kept.concat(openNow));
  },

  setFolderExpanded(nav, path, expanded, skipPersist) {
    if (!nav || !path) return;
    const twist = [...nav.querySelectorAll('.folder-twist')].find(
      (b) => b.getAttribute('data-twist') === path
    );
    if (twist) {
      twist.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      twist.setAttribute(
        'aria-label',
        expanded ? this.t('mail.collapse_folder') : this.t('mail.expand')
      );
      twist.classList.toggle('open', expanded);
    }
    nav.querySelectorAll('.folder-row').forEach((row) => {
      if (row.dataset.parent === path) {
        row.classList.toggle('is-folded', !expanded);
        if (!expanded) {
          window.HimaWeb.setFolderExpanded(nav, row.dataset.treeId, false, true);
        }
      }
    });
    if (!skipPersist) {
      this.persistExpandedFoldersFromNav(nav);
    }
  },

  toggleRailCompact() {
    const shell = document.getElementById('mail-root') || document.querySelector('.gmail-shell');
    if (!shell) return;
    const on = !shell.classList.contains('rail-compact');
    shell.classList.toggle('rail-compact', on);
    try {
      localStorage.setItem('himaweb-rail-compact', on ? '1' : '0');
    } catch (_) {}
    const btn = document.querySelector('.rail-compact-btn');
    if (btn) {
      btn.title = on ? this.t('mail.expand_rail') : this.t('mail.compact_rail');
      btn.setAttribute('aria-label', btn.title);
    }
    if (window.lucide) lucide.createIcons();
  },

  applyRailCompactFromStorage() {
    const shell = document.getElementById('mail-root') || document.querySelector('.gmail-shell');
    if (!shell) return;
    let on = false;
    try {
      on = localStorage.getItem('himaweb-rail-compact') === '1';
    } catch (_) {}
    shell.classList.toggle('rail-compact', on);
    const btn = document.querySelector('.rail-compact-btn');
    if (btn) {
      btn.title = on ? this.t('mail.expand_rail') : this.t('mail.compact_rail');
      btn.setAttribute('aria-label', btn.title);
    }
  },

  async pollUnread() {
    try {
      const res = await fetch('/api/mail/unread');
      const data = await res.json();
      const total = data.total || 0;
      const folders = data.folders || [];
      const badge = document.getElementById('unread-badge');
      if (badge) {
        if (total > 0) {
          badge.hidden = false;
          badge.textContent = total > 99 ? '99+' : String(total);
        } else {
          badge.hidden = true;
        }
      }
      this.applySidebarUnread(folders);
      this.setUnreadFavicon(total);
      this.setUnreadTitle(total);
      if (data.notifications && typeof Notification !== 'undefined') {
        if (Notification.permission === 'default' && !this._notifAsked) {
          this._notifAsked = true;
          Notification.requestPermission().catch(() => {});
        }
        const notifyTotal =
          typeof data.notify_total === 'number' ? data.notify_total : total;
        if (
          this._lastNotifyTotal !== null &&
          this._lastNotifyTotal !== undefined &&
          notifyTotal > this._lastNotifyTotal &&
          Notification.permission === 'granted'
        ) {
          const delta = notifyTotal - this._lastNotifyTotal;
          const items = Array.isArray(data.notify_items) ? data.notify_items : [];
          if (items.length > 0) {
            const first = items[0];
            const title = first.account_label || 'HimaWeb';
            let body = [first.from, first.subject].filter(Boolean).join(' — ');
            if (items.length > 1) {
              body += ` (+${items.length - 1})`;
            } else if (delta > 1) {
              body += ` (+${delta - 1})`;
            }
            new Notification(title, { body: body || `${delta} nouveau(x)`, tag: 'himaweb-unread' });
          } else {
            const first = folders.find((f) => f.notifies) || folders[0] || null;
            new Notification('HimaWeb', {
              body: first
                ? `${delta} nouveau(x) — ${first.label} (${first.unread})`
                : `${delta} nouveau(x) message(s) non lu(s)`,
              tag: 'himaweb-unread',
            });
          }
        }
      }
      const prevMap = this._lastUnreadByFolder;
      const nextMap = new Map();
      folders.forEach((f) => {
        const key = f.key || (f.account ? `${f.account}::${f.mailbox}` : f.mailbox);
        if (key) nextMap.set(key, f.unread || 0);
      });
      // Après le 1er poll : si un dossier visible a plus de non-lus, recharger la liste.
      if (prevMap && this.shouldRefreshEnvelopesForUnread(folders, prevMap)) {
        this.reloadEnvelopeList({ fresh: true });
      }
      this._lastUnreadByFolder = nextMap;
      this._lastUnreadTotal = total;
      this._lastNotifyTotal =
        typeof data.notify_total === 'number' ? data.notify_total : total;
      const disco = Array.isArray(data.disconnected) ? data.disconnected.slice().sort() : [];
      const prevDisco = this._lastDisconnected || [];
      const discoChanged =
        disco.length !== prevDisco.length ||
        disco.some((a, i) => a !== prevDisco[i]);
      if (discoChanged) {
        this._lastDisconnected = disco;
        // Afficher / retirer l'icône unplug sans attendre un clic.
        if (prevDisco.length || disco.length) {
          this.reloadSidebar && this.reloadSidebar();
        }
      }
    } catch (_) {
      // Échec réseau / API : laisser le prochain tick retenter sans bloquer le timer.
    }
  },

  /** True si le dossier affiché a reçu de nouveaux non-lus (Inbox fusionnée incluse). */
  shouldRefreshEnvelopesForUnread(folders, prevMap) {
    if (!document.getElementById('envelope-list')) return false;
    const curMb = (
      (document.getElementById('current-mailbox') &&
        document.getElementById('current-mailbox').value) ||
      ''
    ).trim();
    const curAc = (
      (document.getElementById('current-account') &&
        document.getElementById('current-account').value) ||
      ''
    ).trim();
    if (!curMb) return false;
    const viewingInbox = /^inbox$/i.test(curMb);
    const viewingMergedInbox =
      viewingInbox &&
      !curAc &&
      !!document.querySelector('.folder-merged.active, a.folder-merged.active');

    for (const f of folders || []) {
      const key = f.key || (f.account ? `${f.account}::${f.mailbox}` : f.mailbox);
      const n = f.unread || 0;
      const was = (prevMap && key && prevMap.get(key)) || 0;
      if (n <= was) continue;
      const fMb = (f.mailbox || '').trim();
      const fAc = (f.account || '').trim();
      if (viewingMergedInbox || (viewingInbox && !curAc)) {
        if (/^inbox$/i.test(fMb)) return true;
      }
      if (fMb.toLowerCase() !== curMb.toLowerCase()) continue;
      if (!curAc || !fAc || fAc === curAc) return true;
      if (key === `${curAc}::${curMb}` || key === curMb) return true;
    }
    return false;
  },

  applySidebarUnread(folders) {
    const nav = document.getElementById('folder-nav');
    if (!nav) return;
    const map = new Map();
    (folders || []).forEach((f) => {
      if (f.key) map.set(f.key, f.unread || 0);
      if (f.mailbox) {
        const k2 = f.account ? `${f.account}::${f.mailbox}` : f.mailbox;
        map.set(k2, f.unread || 0);
        map.set(f.mailbox, (map.get(f.mailbox) || 0) + (f.unread || 0));
      }
    });
    nav.querySelectorAll('[data-unread-for]').forEach((el) => {
      const key = el.getAttribute('data-unread-for');
      const n = map.get(key) || 0;
      if (n > 0) {
        el.hidden = false;
        el.textContent = String(n);
      } else {
        el.remove();
      }
    });
    // Ajouter badges manquants sur les dossiers surveillés
    map.forEach((n, key) => {
      if (n <= 0) return;
      if (nav.querySelector(`[data-unread-for="${cssEsc(key)}"]`)) return;
      const link =
        nav.querySelector(`[data-folder-key="${cssEsc(key)}"]`) ||
        nav.querySelector(`.folder-link[data-folder-key="${cssEsc(key)}"]`);
      const host = link
        ? link.closest('.folder-item') || link
        : null;
      if (!host) return;
      // Réparer la structure si œil/badge sont hors .folder-trailing
      let trailing = host.querySelector(':scope > .folder-trailing');
      if (!trailing) {
        trailing = document.createElement('span');
        trailing.className = 'folder-trailing';
        const eye =
          host.querySelector(':scope > .folder-watch-ico') ||
          host.querySelector(':scope > svg.folder-watch-ico');
        if (eye) trailing.appendChild(eye);
        host.appendChild(trailing);
      }
      const span = document.createElement('span');
      span.className = 'unread';
      span.setAttribute('data-unread-for', key);
      span.textContent = String(n);
      trailing.appendChild(span);
    });
  },

  setUnreadFavicon(n) {
    let link = document.querySelector('link[rel="icon"][data-himaweb]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      link.setAttribute('data-himaweb', '1');
      document.head.appendChild(link);
    }
    const size = 32;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // Montagne simple
    ctx.fillStyle = '#2f6fed';
    ctx.beginPath();
    ctx.moveTo(4, 26);
    ctx.lineTo(16, 6);
    ctx.lineTo(28, 26);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.moveTo(12, 16);
    ctx.lineTo(16, 10);
    ctx.lineTo(20, 16);
    ctx.closePath();
    ctx.fill();
    if (n > 0) {
      const label = n > 99 ? '99+' : String(n);
      ctx.fillStyle = '#e11d48';
      ctx.beginPath();
      ctx.arc(24, 8, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 24, 8.5);
    }
    link.href = canvas.toDataURL('image/png');
  },

  setUnreadTitle(n) {
    const base = 'HimaWeb';
    document.title = n > 0 ? `(${n > 99 ? '99+' : n}) ${base}` : base;
  },

  startUnreadPolling() {
    if (this._unreadPollingStarted) return;
    this._unreadPollingStarted = true;
    const tick = () => {
      const hidden = document.hidden;
      const delay = hidden ? 60000 : 10000;
      this.pollUnread().finally(() => {
        clearTimeout(this._pollTimer);
        this._pollTimer = setTimeout(tick, delay);
      });
    };
    tick();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.pollUnread();
    });
  },

  reloadEnvelopes() {
    this.reloadEnvelopeList({ fresh: false });
  },

  onMessageMoved({ id, mailbox, account, to }) {
    const acc = account || '';
    const env = document.querySelector(
      `.envelope[data-id="${CSS.escape(String(id))}"]${acc ? `[data-account="${CSS.escape(acc)}"]` : ''}`
    );
    const messageId = (env && env.dataset.messageId) || '';
    if (messageId && to && mailbox) {
      this.pushMailUndo({
        type: 'move',
        items: [
          {
            account: acc,
            messageId,
            fromMailbox: mailbox,
            toMailbox: to,
            permanent: false,
          },
        ],
      });
    }
    this.onMessagesDeleted({
      items: [{ id, mailbox, account: acc }],
      last: { id, mailbox, account: acc },
    });
  },

  bindMailDragDrop() {
    if (this._dndBound) return;
    this._dndBound = true;
    this._dndPayload = null;

    const clearDropTargets = () => {
      document.querySelectorAll('.drop-target').forEach((el) => el.classList.remove('drop-target'));
    };

    const folderTargetFromEvent = (ev) => {
      const link = ev.target.closest(
        'a.folder-link-text[data-folder-key], a.folder-link[data-folder-key]'
      );
      if (!link) return null;
      if (link.classList.contains('folder-merged')) return null;
      const mailbox = (link.getAttribute('data-folder-key') || '').includes('::')
        ? (link.getAttribute('data-folder-key') || '').split('::').slice(1).join('::')
        : link.getAttribute('data-folder-key') || link.getAttribute('data-label') || '';
      const account = link.getAttribute('data-account') || '';
      if (!mailbox) return null;
      return { el: link.closest('.folder-item') || link, link, mailbox, account };
    };

    document.addEventListener('dragstart', (ev) => {
      const env = ev.target.closest && ev.target.closest('.envelope');
      if (!env || !ev.dataTransfer) return;
      const mbDefault =
        (document.getElementById('current-mailbox') &&
          document.getElementById('current-mailbox').value) ||
        'Inbox';
      const item = {
        id: env.dataset.id,
        account: env.dataset.account || '',
        mailbox: env.dataset.mailbox || mbDefault,
        messageId: env.dataset.messageId || '',
      };
      let items = [item];
      const selected = this.selectedMailItems();
      if (selected.length > 1) {
        const key = `${item.account}\0${item.id}`;
        if (selected.some((s) => `${s.account || ''}\0${s.id}` === key)) {
          items = selected;
        }
      }
      this._dndPayload = items;
      env.classList.add('dragging');
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('application/x-himaweb-mail', JSON.stringify(items));
      ev.dataTransfer.setData('text/plain', items.map((i) => i.id).join(','));
    });

    document.addEventListener('dragend', () => {
      document.querySelectorAll('.envelope.dragging').forEach((el) => el.classList.remove('dragging'));
      clearDropTargets();
      this._dndPayload = null;
    });

    document.addEventListener('dragover', (ev) => {
      if (!this._dndPayload) return;
      const target = folderTargetFromEvent(ev);
      if (!target) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      clearDropTargets();
      target.el.classList.add('drop-target');
      if (target.link !== target.el) target.link.classList.add('drop-target');
    });

    document.addEventListener('dragleave', (ev) => {
      const el = ev.target.closest && ev.target.closest('.drop-target');
      if (el && !el.contains(ev.relatedTarget)) el.classList.remove('drop-target');
    });

    document.addEventListener('drop', (ev) => {
      const target = folderTargetFromEvent(ev);
      if (!target || !this._dndPayload) return;
      ev.preventDefault();
      clearDropTargets();
      const items = this._dndPayload;
      this._dndPayload = null;
      document.querySelectorAll('.envelope.dragging').forEach((el) => el.classList.remove('dragging'));
      // Refuse if all items already in that folder+account
      const same = items.every(
        (it) =>
          (it.mailbox || '') === target.mailbox &&
          (it.account || '') === (target.account || '')
      );
      if (same) return;
      this.moveMailsToFolder(items, target.mailbox, target.account);
    });
  },

  async moveMailsToFolder(items, toMailbox, toAccount) {
    if (!items || !items.length || !toMailbox) return;
    this.setEnvelopesPending(items, true);
    HWProgress.begin();
    try {
      const res = await fetch('/api/mail/move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          items: items.map((it) => ({
            id: it.id,
            mailbox: it.mailbox,
            account: it.account || null,
            message_id: it.messageId || null,
          })),
          to_mailbox: toMailbox,
          to_account: toAccount || null,
        }),
      });
      const data = await res.json();
      const moved = (data && data.moved) || [];
      if (moved.length) {
        this.pushMailUndo({
          type: 'move',
          items: moved.map((m) => ({
            account: m.account || '',
            messageId: m.message_id || '',
            fromMailbox: m.mailbox,
            toMailbox: m.to_mailbox || toMailbox,
            permanent: false,
          })),
        });
        this.onMessagesDeleted({
          items: moved.map((m) => ({
            id: m.id,
            mailbox: m.mailbox,
            account: m.account || '',
          })),
          last: moved[moved.length - 1],
        });
      }
      if (data && data.errors && data.errors.length) {
        console.warn('move errors', data.errors);
        await this.alertDialog(data.errors.join('\n'));
      }
    } catch (e) {
      console.error(e);
      await this.alertDialog('Échec du déplacement');
    } finally {
      HWProgress.end();
      this.setEnvelopesPending(items, false);
    }
  },

  onMessageDeleted({ id, mailbox, account }) {
    this.onMessagesDeleted({
      items: [{ id, mailbox, account: account || '' }],
      last: { id, mailbox, account: account || '' },
    });
  },

  onMessagesDeleted({ items, last }) {
    if (this._handlingMailEvent) return;
    this._handlingMailEvent = true;
    try {
      const listEl = document.getElementById('envelope-list');
      const envs = listEl ? [...listEl.querySelectorAll('.envelope')] : [];
      const removed = new Set(
        (items || []).map((it) => `${it.account || ''}\0${it.id}`)
      );
      let nextGet = null;
      let nextId = null;
      let nextAcc = '';

      const lastId = last && last.id;
      const lastAcc = (last && last.account) || '';
      const lastIdx = envs.findIndex(
        (e) => e.dataset.id === String(lastId) && (e.dataset.account || '') === lastAcc
      );
      if (lastIdx >= 0) {
        for (const neighbor of [envs[lastIdx + 1], envs[lastIdx - 1]]) {
          if (!neighbor) continue;
          const key = `${neighbor.dataset.account || ''}\0${neighbor.dataset.id}`;
          if (!removed.has(key)) {
            nextGet = neighbor.getAttribute('hx-get');
            nextId = neighbor.dataset.id || null;
            nextAcc = neighbor.dataset.account || '';
            break;
          }
        }
      }

      envs.forEach((el) => {
        const key = `${el.dataset.account || ''}\0${el.dataset.id}`;
        if (removed.has(key)) el.remove();
      });
      this.clearMailSelection(true);

      if (nextGet && window.htmx) {
        window.htmx.ajax('GET', nextGet, { target: '#message-pane', swap: 'innerHTML' });
        if (listEl && nextId) {
          const match = [...listEl.querySelectorAll('.envelope')].find(
            (e) => e.dataset.id === String(nextId) && (e.dataset.account || '') === nextAcc
          );
          if (match) {
            listEl.querySelectorAll('.envelope').forEach((e) => e.classList.remove('is-selected'));
            match.classList.add('is-selected');
          }
        }
      } else {
        const pane = document.getElementById('message-pane');
        if (pane) {
          pane.innerHTML = this.emptyReadHtml();
          if (window.lucide) lucide.createIcons();
          this.applyI18n(pane);
        }
      }

      // Pas de reload HTMX de la liste : le DOM est déjà cohérent et le cache
      // SQLite a été invalidé côté serveur. Un swap immédiat réinjectait les
      // messages supprimés tant que fresh=1 n’avait pas terminé.
      if (listEl) listEl.removeAttribute('data-stale');
      this.reloadSidebar();
      this.pollUnread();
    } finally {
      setTimeout(() => {
        this._handlingMailEvent = false;
      }, 800);
    }
  },

  clearMailSelection(updateBar = true) {
    this._mailSelected = new Set();
    this._mailAnchor = null;
    document.querySelectorAll('.envelope.is-selected, .envelope.is-checked').forEach((e) => {
      e.classList.remove('is-selected', 'is-checked');
    });
    if (updateBar) this.updateSelectionBar();
  },

  updateSelectionBar() {
    let bar = document.getElementById('mail-selection-bar');
    const n = (this._mailSelected && this._mailSelected.size) || 0;
    if (n <= 1) {
      if (bar) bar.remove();
      return;
    }
    if (!bar) {
      const listPane = document.querySelector('.list-pane');
      if (!listPane) return;
      bar = document.createElement('div');
      bar.id = 'mail-selection-bar';
      bar.className = 'mail-selection-bar';
      listPane.appendChild(bar);
    }
    bar.innerHTML = `<span>${this.t('mail.n_selected', { n })}</span>
      <button type="button" class="btn danger sm" id="mail-sel-delete">
        <i data-lucide="trash-2"></i> ${this.t('mail.delete')}
      </button>
      <button type="button" class="icon-btn" id="mail-sel-clear" title="${this.t('mail.clear_selection')}">
        <i data-lucide="x"></i>
      </button>`;
    if (window.lucide) lucide.createIcons();
    const del = document.getElementById('mail-sel-delete');
    const clr = document.getElementById('mail-sel-clear');
    if (del) del.onclick = () => this.deleteSelectedMails();
    if (clr) clr.onclick = () => this.clearMailSelection();
  },

  selectedMailItems() {
    const list = [
      ...document.querySelectorAll('#envelope-list .envelope, #search-results .envelope'),
    ];
    const mbDefault =
      (document.getElementById('current-mailbox') &&
        document.getElementById('current-mailbox').value) ||
      'Inbox';
    return list
      .filter((el) => el.classList.contains('is-checked') || el.classList.contains('is-selected'))
      .filter((el) => {
        if (this._mailSelected && this._mailSelected.size > 0) {
          const key = `${el.dataset.account || ''}\0${el.dataset.id}`;
          return this._mailSelected.has(key);
        }
        return el.classList.contains('is-selected');
      })
      .map((el) => ({
        id: el.dataset.id,
        account: el.dataset.account || '',
        mailbox: el.dataset.mailbox || mbDefault,
        messageId: el.dataset.messageId || '',
      }));
  },

  async deleteSelectedMails() {
    const items = this.selectedMailItems();
    if (!items.length) return;
    const label =
      items.length === 1
        ? this.t('mail.delete_confirm')
        : this.t('mail.delete_n_confirm', { n: items.length });
    const ok = await this.confirmDelete(label);
    if (!ok) return;
    this.deleteMailsApi(items);
  },

  async deleteMailsApi(items) {
    if (!items || !items.length) return;
    this.setEnvelopesPending(items, true);
    HWProgress.begin();
    try {
      const res = await fetch('/api/mail/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          items: items.map((it) => ({
            id: it.id,
            mailbox: it.mailbox,
            account: it.account || null,
            message_id: it.messageId || null,
          })),
        }),
      });
      const data = await res.json();
      const deleted = (data && data.deleted) || [];
      if (deleted.length) {
        this.pushMailUndo({
          type: 'delete',
          items: deleted.map((m) => ({
            account: m.account || '',
            messageId: m.message_id || '',
            fromMailbox: m.mailbox,
            toMailbox: m.to_mailbox || '',
            permanent: !!m.permanent,
          })),
        });
        this.onMessagesDeleted({
          items: deleted.map((m) => ({
            id: m.id,
            mailbox: m.mailbox,
            account: m.account || '',
          })),
          last: deleted[deleted.length - 1],
        });
      } else {
        this.clearMailSelection(true);
      }
      if (data && data.errors && data.errors.length) {
        console.warn('delete errors', data.errors);
        await this.alertDialog(data.errors.join('\n'));
      }
    } catch (e) {
      console.error(e);
      await this.alertDialog('Échec de la suppression');
    } finally {
      HWProgress.end();
      // Les enveloppes supprimées ont disparu ; restaurer celles qui restent.
      this.setEnvelopesPending(items, false);
    }
  },

  bindMailKeys() {
    if (this._mailKeysBound) return;
    this._mailKeysBound = true;
    this._mailSelected = new Set();
    this._mailAnchor = null;

    const isTyping = (el) => {
      if (!el) return false;
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
      if (el.isContentEditable) return true;
      return !!el.closest('[contenteditable="true"]');
    };

    const envelopes = () =>
      [...document.querySelectorAll('#envelope-list .envelope, #search-results .envelope')];

    const envKey = (el) => `${el.dataset.account || ''}\0${el.dataset.id}`;

    const selectedIdx = (list) => {
      const i = list.findIndex((el) => el.classList.contains('is-selected'));
      if (i >= 0) return i;
      return list.findIndex((el) => el.classList.contains('active') || el.matches(':focus'));
    };

    const paintSelection = (list) => {
      list.forEach((el) => {
        const on = this._mailSelected.has(envKey(el));
        el.classList.toggle('is-checked', on);
        el.classList.toggle('is-selected', on);
      });
      this.updateSelectionBar();
    };

    const selectSingle = (el, { open } = { open: true }) => {
      const list = envelopes();
      this._mailSelected = new Set([envKey(el)]);
      this._mailAnchor = list.indexOf(el);
      paintSelection(list);
      el.focus({ preventScroll: false });
      el.scrollIntoView({ block: 'nearest' });
      if (!open) return;
      const composeEdit = el.getAttribute('data-compose-edit');
      if (composeEdit) {
        this.openCompose(composeEdit);
        return;
      }
      if (window.htmx && el.hasAttribute('hx-get')) {
        window.htmx.trigger(el, 'click');
      }
    };

    const selectRange = (toEl) => {
      const list = envelopes();
      const to = list.indexOf(toEl);
      if (to < 0) return;
      let from = this._mailAnchor;
      if (from == null || from < 0) from = to;
      const a = Math.min(from, to);
      const b = Math.max(from, to);
      this._mailSelected = new Set();
      for (let i = a; i <= b; i++) this._mailSelected.add(envKey(list[i]));
      paintSelection(list);
      toEl.focus({ preventScroll: false });
      toEl.scrollIntoView({ block: 'nearest' });
    };

    const toggleOne = (el) => {
      const list = envelopes();
      const key = envKey(el);
      if (this._mailSelected.has(key)) this._mailSelected.delete(key);
      else this._mailSelected.add(key);
      this._mailAnchor = list.indexOf(el);
      paintSelection(list);
      el.focus({ preventScroll: false });
    };

    const deleteCurrent = () => {
      if (this._mailSelected && this._mailSelected.size > 1) {
        this.deleteSelectedMails();
        return;
      }
      if (this._mailSelected && this._mailSelected.size === 1) {
        this.deleteSelectedMails();
        return;
      }
      const form = document.querySelector('#message-pane form[hx-post="/partials/message/delete"]');
      if (form) {
        form.requestSubmit();
        return;
      }
    };

    const openAction = (sel) => {
      const a = document.querySelector(`#message-pane ${sel}`);
      if (a) a.click();
    };

    document.addEventListener('keydown', (ev) => {
      if (isTyping(ev.target)) return;

      const list = envelopes();
      const key = ev.key;

      // Shift+↑/↓ : étendre la sélection
      if ((key === 'ArrowDown' || key === 'ArrowUp' || key === 'j' || key === 'k') && ev.shiftKey) {
        if (!list.length) return;
        ev.preventDefault();
        const i = selectedIdx(list);
        const delta = key === 'ArrowDown' || key === 'j' ? 1 : -1;
        const base = i < 0 ? 0 : i;
        const next = list[Math.min(list.length - 1, Math.max(0, base + delta))];
        if (this._mailAnchor == null) this._mailAnchor = base;
        selectRange(next);
        return;
      }

      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
        if (key === 'a' || key === 'A') {
          if (!list.length) return;
          ev.preventDefault();
          this._mailSelected = new Set(list.map((el) => envKey(el)));
          this._mailAnchor = 0;
          paintSelection(list);
          return;
        }
        if (key === 'z' || key === 'Z') {
          if (!this._mailUndoStack || !this._mailUndoStack.length) return;
          ev.preventDefault();
          this.undoLastMailOp();
          return;
        }
        return;
      }

      if (ev.altKey) return;

      if (key === 'ArrowDown' || key === 'j') {
        if (!list.length) return;
        ev.preventDefault();
        const i = selectedIdx(list);
        const next = list[Math.min(list.length - 1, Math.max(0, i) + (i < 0 ? 0 : 1))];
        selectSingle(next);
        if (next === list[list.length - 1]) {
          const more = document.querySelector('#envelope-list .hw-load-more');
          if (more && !more.classList.contains('htmx-request') && !more.disabled) {
            more.click();
          }
        }
        return;
      }
      if (key === 'ArrowUp' || key === 'k') {
        if (!list.length) return;
        ev.preventDefault();
        const i = selectedIdx(list);
        const prev = list[Math.max(0, (i < 0 ? 0 : i) - 1)];
        selectSingle(prev);
        return;
      }
      if (key === 'Enter') {
        const i = selectedIdx(list);
        if (i < 0) return;
        ev.preventDefault();
        selectSingle(list[i], { open: true });
        return;
      }
      if (key === 'Delete' || key === 'Backspace') {
        if (
          !(this._mailSelected && this._mailSelected.size > 0) &&
          !document.querySelector('#message-pane .message-view, #message-pane .thread-view')
        ) {
          return;
        }
        ev.preventDefault();
        deleteCurrent();
        return;
      }
      if (key === 'r' || key === 'R') {
        if (!document.querySelector('#message-pane .message-view, #message-pane .thread-view'))
          return;
        ev.preventDefault();
        openAction('a[data-i18n-title="mail.reply"], a[href*="kind=reply&"]');
        return;
      }
      if (key === 'f' || key === 'F') {
        if (!document.querySelector('#message-pane .message-view, #message-pane .thread-view'))
          return;
        ev.preventDefault();
        openAction('a[data-i18n-title="mail.forward"], a[href*="kind=forward"]');
        return;
      }
      if (key === 'u' || key === 'U') {
        if (!document.querySelector('#message-pane .message-view, #message-pane .thread-view'))
          return;
        ev.preventDefault();
        const btn = document.querySelector(
          '#message-pane form[hx-post="/partials/message/flag"] button[type="submit"]'
        );
        if (btn) btn.click();
        return;
      }
      if (key === 'Escape') {
        if (this._mailSelected && this._mailSelected.size > 1) {
          ev.preventDefault();
          this.clearMailSelection();
          return;
        }
        const pane = document.getElementById('message-pane');
        if (pane && pane.querySelector('.message-view, .thread-view')) {
          ev.preventDefault();
          pane.innerHTML = this.emptyReadHtml();
          if (window.lucide) lucide.createIcons();
          this.applyI18n(pane);
        }
      }
    });

    // Clic : Maj = plage, Ctrl = bascule, sinon mono + ouverture HTMX
    document.addEventListener(
      'click',
      (ev) => {
        const env = ev.target.closest('.envelope');
        if (!env) return;
        if (ev.target.closest('[data-env-quick]')) return;
        if (ev.shiftKey) {
          ev.preventDefault();
          ev.stopPropagation();
          selectRange(env);
          return;
        }
        if (ev.ctrlKey || ev.metaKey) {
          ev.preventDefault();
          ev.stopPropagation();
          toggleOne(env);
          return;
        }
        // mono — laisser HTMX ouvrir, juste peindre la sélection
        const list = envelopes();
        this._mailSelected = new Set([envKey(env)]);
        this._mailAnchor = list.indexOf(env);
        paintSelection(list);
        const composeEdit = env.getAttribute('data-compose-edit');
        if (composeEdit) {
          ev.preventDefault();
          ev.stopPropagation();
          this.openCompose(composeEdit);
          return;
        }
        // Squelette seulement si le corps n’est pas déjà en cache (prefetch).
        if (env.hasAttribute('hx-get')) {
          const url = env.getAttribute('hx-get');
          this.markEnvelopeOpening(env);
          if (!this.isMessagePrefetchReady(url)) {
            this.showMessageLoading();
          }
          this.prefetchNeighborMessages(env);
        }
      },
      true
    );
  },

  toggleSideWidget(force) {
    const w = document.getElementById('side-widget');
    if (!w) return;
    const open = force != null ? !!force : w.getAttribute('data-open') !== '1';
    w.setAttribute('data-open', open ? '1' : '0');
    try {
      localStorage.setItem('himaweb-side-open', open ? '1' : '0');
    } catch (_) {}
    if (open && window.htmx) {
      const body = w.querySelector('.side-widget-body');
      if (body) window.htmx.ajax('GET', '/partials/side-widget', { target: body, swap: 'innerHTML' });
    }
    if (window.lucide) lucide.createIcons();
  },

  bindContextMenus() {
    if (this._ctxBound) return;
    this._ctxBound = true;
    let menu = document.getElementById('ctx-menu');
    if (!menu) {
      menu = document.createElement('div');
      menu.id = 'ctx-menu';
      menu.className = 'ctx-menu';
      document.body.appendChild(menu);
    }
    const hide = () => menu.classList.remove('open');
    document.addEventListener('click', hide);
    document.addEventListener('scroll', hide, true);
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') hide();
    });

    const show = (x, y, html) => {
      menu.innerHTML = html;
      menu.classList.add('open');
      const rect = menu.getBoundingClientRect();
      let left = x;
      let top = y;
      if (left + rect.width > window.innerWidth - 8) left = window.innerWidth - rect.width - 8;
      if (top + rect.height > window.innerHeight - 8) top = window.innerHeight - rect.height - 8;
      menu.style.left = Math.max(8, left) + 'px';
      menu.style.top = Math.max(8, top) + 'px';
      if (window.lucide) lucide.createIcons();
      menu.querySelectorAll('[data-ctx-action]').forEach((btn) => {
        btn.addEventListener('click', (ev) => {
          ev.preventDefault();
          const action = btn.getAttribute('data-ctx-action');
          const payload = JSON.parse(btn.getAttribute('data-ctx-payload') || '{}');
          hide();
          this.runContextAction(action, payload);
        });
      });
    };

    // Quick actions au survol (délégation)
    document.addEventListener(
      'click',
      (ev) => {
        const btn = ev.target.closest('[data-qa]');
        if (!btn || !btn.closest('[data-env-quick]')) return;
        const env = btn.closest('.envelope');
        if (!env) return;
        ev.preventDefault();
        ev.stopPropagation();
        const id = env.dataset.id || '';
        const account = env.dataset.account || '';
        const mailbox =
          env.dataset.mailbox ||
          (document.getElementById('current-mailbox') &&
            document.getElementById('current-mailbox').value) ||
          'Inbox';
        const threadIds = (env.dataset.threadIds || id)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const messageId = env.dataset.messageId || '';
        const unread = env.classList.contains('unread');
        const qa = btn.getAttribute('data-qa');
        if (qa === 'flag') {
          this.runContextAction('flag', {
            id,
            account,
            mailbox,
            seen: unread ? '1' : '0',
          });
        } else if (qa === 'archive' || qa === 'spam' || qa === 'delete') {
          this.runContextAction(qa, { id, account, mailbox, threadIds, messageId });
        }
      },
      true
    );

    document.addEventListener('contextmenu', (ev) => {
      const env = ev.target.closest('.envelope');
      if (env) {
        ev.preventDefault();
        const id = env.dataset.id || '';
        const account = env.dataset.account || '';
        const mailbox =
          env.dataset.mailbox ||
          (document.getElementById('current-mailbox') &&
            document.getElementById('current-mailbox').value) ||
          'Inbox';
        const unread = env.classList.contains('unread');
        const threadIds = (env.dataset.threadIds || id)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const messageId = env.dataset.messageId || '';
        const composeEdit = env.getAttribute('data-compose-edit') || '';
        const payload = JSON.stringify({
          id,
          account,
          mailbox,
          threadIds,
          messageId,
          composeEdit,
        });
        const delLabel =
          threadIds.length > 1
            ? `${this.t('mail.delete_thread')} (${threadIds.length})`
            : this.t('mail.delete');
        const junk = this.isJunkMailbox(mailbox);
        const spamLabel = junk ? this.t('mail.not_spam') : this.t('mail.report_spam');
        const spamIcon = junk ? 'shield-check' : 'shield-alert';
        show(
          ev.clientX,
          ev.clientY,
          `<button type="button" data-ctx-action="open" data-ctx-payload='${payload}'><i data-lucide="mail-open"></i> ${this.t('common.open')}</button>
           <button type="button" data-ctx-action="flag" data-ctx-payload='${JSON.stringify({
             id,
             account,
             mailbox,
             seen: unread ? '1' : '0',
           })}'><i data-lucide="${unread ? 'mail-open' : 'mail'}"></i> ${
             unread ? this.t('mail.mark_read') : this.t('mail.mark_unread')
           }</button>
           <button type="button" data-ctx-action="reply" data-ctx-payload='${payload}'><i data-lucide="reply"></i> ${this.t('mail.reply')}</button>
           <button type="button" data-ctx-action="forward" data-ctx-payload='${payload}'><i data-lucide="forward"></i> ${this.t('mail.forward')}</button>
           <hr/>
           <button type="button" data-ctx-action="archive" data-ctx-payload='${payload}'><i data-lucide="archive"></i> ${this.t('mail.archive')}</button>
           <button type="button" data-ctx-action="spam" data-ctx-payload='${payload}'><i data-lucide="${spamIcon}"></i> ${spamLabel}</button>
           <button type="button" class="danger" data-ctx-action="delete" data-ctx-payload='${payload}'><i data-lucide="trash-2"></i> ${delLabel}</button>`
        );
        return;
      }
      const cal = ev.target.closest('.cal-ev-click');
      if (cal) {
        ev.preventDefault();
        let payload = { id: '', calendar: '', summary: '' };
        try {
          const raw = cal.getAttribute('data-ev');
          if (raw) {
            const obj = JSON.parse(raw);
            payload = {
              id: obj.id || '',
              calendar: obj.calendar || obj.calendar_id || '',
              summary: obj.summary || obj.title || '',
            };
          }
        } catch (_) {}
        const pl = JSON.stringify(payload).replace(/'/g, '&#39;');
        show(
          ev.clientX,
          ev.clientY,
          `<button type="button" data-ctx-action="cal-edit" data-ctx-payload='${pl}'><i data-lucide="pencil"></i> Modifier</button>
           <button type="button" class="danger" data-ctx-action="cal-delete" data-ctx-payload='${pl}'><i data-lucide="trash-2"></i> Supprimer</button>`
        );
        return;
      }
      const contact = ev.target.closest('.contact-row');
      if (contact) {
        const email = contact.dataset.email || '';
        const id = contact.dataset.id || '';
        const book = contact.dataset.bookRef || contact.dataset.book || '';
        if (!email && !id) return;
        ev.preventDefault();
        const payload = JSON.stringify({ email, id, book });
        show(
          ev.clientX,
          ev.clientY,
          `<button type="button" data-ctx-action="contact-mail" data-ctx-payload='${payload}'><i data-lucide="pen-square"></i> ${this.t('contacts.write')}</button>
           <button type="button" class="danger" data-ctx-action="contact-delete" data-ctx-payload='${payload}'><i data-lucide="trash-2"></i> ${this.t('contacts.delete')}</button>`
        );
        return;
      }
      const acctHdr = ev.target.closest('[data-account-header="1"]');
      if (acctHdr) {
        const account = acctHdr.dataset.account || '';
        if (!account) return;
        ev.preventDefault();
        const sel = document.getElementById('account-select');
        const opt = sel && [...sel.options].find((o) => o.value === account);
        const paused =
          (acctHdr.dataset.paused === '1') || (opt && opt.dataset.paused === '1');
        const disconnected =
          (acctHdr.dataset.disconnected === '1') ||
          (opt && opt.dataset.disconnected === '1');
        const payload = JSON.stringify({ account });
        let html = `<button type="button" data-ctx-action="account-pause" data-ctx-payload='${payload}'><i data-lucide="${
          paused ? 'play' : 'pause'
        }"></i> ${
          paused ? this.t('mail.resume_account') : this.t('mail.pause_account')
        }</button>`;
        if (disconnected) {
          html += `<button type="button" data-ctx-action="account-reconnect" data-ctx-payload='${payload}'><i data-lucide="unplug"></i> ${this.t(
            'mail.reconnect_account'
          )}</button>`;
        }
        show(ev.clientX, ev.clientY, html);
        return;
      }
      const folderEl = ev.target.closest(
        'a.folder-link[data-folder-key], a.folder-link-text[data-folder-key]'
      );
      if (folderEl) {
        const key = folderEl.dataset.folderKey || '';
        const account = folderEl.dataset.account || '';
        let mailbox = key;
        if (account && key.startsWith(account + '::')) {
          mailbox = key.slice(account.length + 2);
        }
        if (!mailbox || mailbox.startsWith('__ntfy__')) return;
        ev.preventDefault();
        const watched = folderEl.dataset.watched === '1';
        const hidden = folderEl.dataset.hidden === '1';
        const payload = JSON.stringify({ mailbox, account, key });
        const pausePayload = JSON.stringify({ account });
        let html = `<button type="button" data-ctx-action="folder-mark-read" data-ctx-payload='${payload}'><i data-lucide="mail-open"></i> ${this.t(
          'mail.mark_folder_read'
        )}</button>
           <button type="button" data-ctx-action="folder-watch" data-ctx-payload='${payload}'><i data-lucide="${
          watched ? 'eye-off' : 'eye'
        }"></i> ${
          watched ? this.t('mail.unwatch_folder') : this.t('mail.watch_folder')
        }</button>
           <button type="button" data-ctx-action="folder-hide" data-ctx-payload='${payload}'><i data-lucide="${
          hidden ? 'folder-plus' : 'folder-minus'
        }"></i> ${
          hidden ? this.t('mail.show_folder') : this.t('mail.hide_folder')
        }</button>`;
        if (account) {
          const sel = document.getElementById('account-select');
          const opt = sel && [...sel.options].find((o) => o.value === account);
          const paused = opt && opt.dataset.paused === '1';
          html += `<hr/><button type="button" data-ctx-action="account-pause" data-ctx-payload='${pausePayload}'><i data-lucide="${
            paused ? 'play' : 'pause'
          }"></i> ${
            paused ? this.t('mail.resume_account') : this.t('mail.pause_account')
          }</button>`;
        }
        show(ev.clientX, ev.clientY, html);
      }
    });
  },

  isJunkMailbox(name) {
    const n = String(name || '').toLowerCase();
    return n.includes('junk') || n.includes('spam');
  },

  isArchiveMailbox(name) {
    const n = String(name || '').toLowerCase();
    return n.includes('archive') && !n.includes('inbox');
  },

  /** Résout Archive / Junk / Inbox depuis la sidebar (fallback si dossier absent). */
  resolveSpecialFolder(kind, account) {
    const acc = (account || '').trim();
    const names = [];
    const nav = document.getElementById('folder-nav');
    if (nav) {
      nav.querySelectorAll('[data-folder-key]').forEach((el) => {
        const elAcc = (el.dataset.account || '').trim();
        if (acc && elAcc && elAcc !== acc) return;
        let key = el.dataset.folderKey || '';
        if (elAcc && key.startsWith(elAcc + '::')) key = key.slice(elAcc.length + 2);
        if (key) names.push(key);
      });
    }
    const find = (preds, fallback) => {
      for (const pred of preds) {
        const hit = names.find((n) => pred(n.toLowerCase()));
        if (hit) return hit;
      }
      return fallback;
    };
    if (kind === 'inbox') {
      return find([(n) => n === 'inbox' || n.endsWith('/inbox')], 'Inbox');
    }
    if (kind === 'archive') {
      return find(
        [
          (n) => n === 'archive' || n === 'archives' || n.endsWith('/archive') || n.endsWith('/archives'),
          (n) => n.includes('archive') && !n.includes('inbox'),
        ],
        'Archive'
      );
    }
    if (kind === 'junk') {
      return find(
        [
          (n) => n === 'junk' || n === 'spam' || n.endsWith('/junk') || n.endsWith('/spam'),
          (n) => n.includes('junk') || n.includes('spam'),
        ],
        'Junk'
      );
    }
    return kind;
  },

  envelopeItemsFromPayload(p) {
    const mb = p.mailbox || 'Inbox';
    const acc = p.account || '';
    const id = p.id || '';
    const threadIds = Array.isArray(p.threadIds)
      ? p.threadIds.map(String).filter(Boolean)
      : id
        ? [id]
        : [];
    const ids = threadIds.length ? threadIds : id ? [id] : [];
    return ids.map((tid) => {
      const el =
        document.querySelector(
          `.envelope[data-id="${cssEsc(tid)}"][data-account="${cssEsc(acc)}"]`
        ) || document.querySelector(`.envelope[data-id="${cssEsc(tid)}"]`);
      return {
        id: tid,
        mailbox: mb,
        account: acc,
        messageId: (el && el.dataset.messageId) || p.messageId || '',
      };
    });
  },

  runContextAction(action, p) {
    const mb = p.mailbox || 'Inbox';
    const acc = p.account || '';
    const id = p.id || '';
    if (action === 'open') {
      if (p.composeEdit) {
        this.openCompose(p.composeEdit);
        return;
      }
      let url =
        '/partials/message?mailbox=' +
        encodeURIComponent(mb) +
        '&id=' +
        encodeURIComponent(id);
      if (acc) url += '&account=' + encodeURIComponent(acc);
      const threadRaw = Array.isArray(p.threadIds)
        ? p.threadIds.filter(Boolean).join(',')
        : p.threadIds || '';
      if (threadRaw && String(threadRaw).includes(',')) {
        url += '&thread=' + encodeURIComponent(String(threadRaw));
      }
      if (window.htmx) window.htmx.ajax('GET', url, { target: '#message-pane', swap: 'innerHTML' });
      return;
    }
    if (action === 'reply') {
      this.openCompose(
        '/compose?kind=reply&mailbox=' +
          encodeURIComponent(mb) +
          '&id=' +
          encodeURIComponent(id) +
          (acc ? '&account=' + encodeURIComponent(acc) : '')
      );
      return;
    }
    if (action === 'forward') {
      this.openCompose(
        '/compose?kind=forward&mailbox=' +
          encodeURIComponent(mb) +
          '&id=' +
          encodeURIComponent(id) +
          (acc ? '&account=' + encodeURIComponent(acc) : '')
      );
      return;
    }
    if (action === 'flag') {
      const body = new URLSearchParams();
      body.set('mailbox', mb);
      body.set('id', id);
      body.set('account', acc);
      body.set('seen', p.seen || '1');
      body.set('quiet', '1');
      if (window.htmx) {
        window.htmx.ajax('POST', '/partials/message/flag', {
          target: '#htmx-sink',
          swap: 'innerHTML',
          values: Object.fromEntries(body),
        });
      }
      // Feedback immédiat sur la ligne
      const env = document.querySelector(
        `.envelope[data-id="${cssEsc(id)}"][data-account="${cssEsc(acc)}"]`
      ) || document.querySelector(`.envelope[data-id="${cssEsc(id)}"]`);
      if (env) {
        const markRead = (p.seen || '1') === '1';
        env.classList.toggle('unread', !markRead);
        const qa = env.querySelector('[data-qa="flag"]');
        if (qa) {
          qa.title = markRead ? this.t('mail.mark_unread') : this.t('mail.mark_read');
          qa.innerHTML = `<i data-lucide="${markRead ? 'mail' : 'mail-open'}"></i>`;
          if (window.lucide) lucide.createIcons();
        }
      }
      return;
    }
    if (action === 'archive') {
      const items = this.envelopeItemsFromPayload(p);
      if (!items.length) return;
      const dest = this.resolveSpecialFolder('archive', acc);
      this.moveMailsToFolder(items, dest, acc);
      return;
    }
    if (action === 'spam') {
      const items = this.envelopeItemsFromPayload(p);
      if (!items.length) return;
      const junk = this.isJunkMailbox(mb);
      const dest = junk
        ? this.resolveSpecialFolder('inbox', acc)
        : this.resolveSpecialFolder('junk', acc);
      this.moveMailsToFolder(items, dest, acc);
      return;
    }
    if (action === 'delete') {
      const threadIds = Array.isArray(p.threadIds)
        ? p.threadIds.map(String).filter(Boolean)
        : id
          ? [id]
          : [];
      const ids = threadIds.length ? threadIds : id ? [id] : [];
      if (!ids.length) return;
      const label =
        ids.length > 1
          ? this.t('mail.delete_thread_confirm', { n: ids.length })
          : this.t('mail.delete_confirm');
      this.confirmDelete(label).then((ok) => {
        if (!ok) return;
        const items = ids.map((tid) => {
          const el = document.querySelector(
            `.envelope[data-id="${CSS.escape(tid)}"][data-account="${CSS.escape(acc)}"]`
          ) || document.querySelector(`.envelope[data-id="${CSS.escape(tid)}"]`);
          return {
            id: tid,
            mailbox: mb,
            account: acc,
            messageId: (el && el.dataset.messageId) || p.messageId || '',
          };
        });
        this.deleteMailsApi(items);
      });
      return;
    }
    if (action === 'cal-edit') {
      const nodes = document.querySelectorAll('.cal-ev-click[data-ev]');
      for (const btn of nodes) {
        try {
          const obj = JSON.parse(btn.getAttribute('data-ev') || '{}');
          if (String(obj.id || '') === String(p.id || '')) {
            btn.click();
            return;
          }
        } catch (_) {}
      }
      return;
    }
    if (action === 'cal-delete') {
      const msg = this.t('cal.delete_event') || 'Supprimer cet événement ?';
      this.confirmDialog(msg, {
        danger: true,
        confirmLabel: this.t('common.delete') || 'Supprimer',
      }).then((ok) => {
        if (!ok) return;
        const qs = new URLSearchParams(location.search);
        const esc = (v) => String(v || '').replace(/"/g, '&quot;');
        const filterInput = document.querySelector('input[name="filter"]');
        const filter = qs.get('calendar') || (filterInput && filterInput.value) || '';
        const form = document.createElement('form');
        form.method = 'post';
        form.action = '/calendar/delete';
        form.innerHTML = `<input type="hidden" name="id" value="${esc(p.id)}"/>
          <input type="hidden" name="calendar" value="${esc(p.calendar)}"/>
          <input type="hidden" name="filter" value="${esc(filter)}"/>
          <input type="hidden" name="view" value="${esc(qs.get('view'))}"/>
          <input type="hidden" name="year" value="${esc(qs.get('year'))}"/>
          <input type="hidden" name="month" value="${esc(qs.get('month'))}"/>
          <input type="hidden" name="day" value="${esc(qs.get('day'))}"/>`;
        document.body.appendChild(form);
        form.submit();
      });
      return;
    }
    if (action === 'folder-mark-read') {
      const body = new URLSearchParams();
      body.set('mailbox', p.mailbox || mb);
      body.set('account', p.account || acc);
      fetch('/api/mail/folder/mark-read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      })
        .then((r) => r.json())
        .then((data) => {
          if (data && data.ok) {
            this.pollUnread && this.pollUnread();
            this.reloadSidebar && this.reloadSidebar();
            this.reloadEnvelopes && this.reloadEnvelopes();
          } else if (data && data.error) {
            console.warn('mark folder read', data.error);
          }
        })
        .catch((e) => console.warn(e));
      return;
    }
    if (action === 'folder-watch') {
      const body = new URLSearchParams();
      body.set('mailbox', p.mailbox || mb);
      body.set('account', p.account || acc);
      fetch('/api/mail/folder/watch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      })
        .then((r) => r.json())
        .then((data) => {
          if (data && data.ok) {
            this.reloadSidebar && this.reloadSidebar();
            this.pollUnread && this.pollUnread();
          }
        })
        .catch((e) => console.warn(e));
      return;
    }
    if (action === 'folder-hide') {
      const body = new URLSearchParams();
      body.set('mailbox', p.mailbox || mb);
      body.set('account', p.account || acc);
      fetch('/api/mail/folder/hide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      })
        .then((r) => r.json())
        .then((data) => {
          if (data && data.ok) {
            this.reloadSidebar && this.reloadSidebar();
          }
        })
        .catch((e) => console.warn(e));
      return;
    }
    if (action === 'account-pause') {
      const body = new URLSearchParams();
      body.set('account', p.account || acc);
      fetch('/api/mail/account/pause', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      })
        .then((r) => r.json())
        .then((data) => {
          if (data && data.ok) {
            this.reloadSidebar && this.reloadSidebar();
            this.pollUnread && this.pollUnread();
          }
        })
        .catch((e) => console.warn(e));
      return;
    }
    if (action === 'account-reconnect') {
      this.reconnectAccount(p.account || acc);
      return;
    }
    if (action === 'contact-mail') {
      this.openCompose('/compose?to=' + encodeURIComponent(p.email || ''));
      return;
    }
    if (action === 'contact-delete') {
      this.confirmDialog(this.t('contacts.delete_confirm'), {
        danger: true,
        confirmLabel: this.t('common.delete') || 'Supprimer',
      }).then((ok) => {
        if (!ok) return;
        const form = document.createElement('form');
        form.method = 'post';
        form.action = '/contacts/delete';
        form.innerHTML = `<input type="hidden" name="id" value="${String(p.id || '').replace(
          /"/g,
          '&quot;'
        )}"/><input type="hidden" name="book" value="${String(p.book || '').replace(
          /"/g,
          '&quot;'
        )}"/>`;
        document.body.appendChild(form);
        form.submit();
      });
    }
  },

  displayNameFromFrom(display, email) {
    let name = String(display || '').trim();
    const em = String(email || '').trim();
    if (!name) return em;
    const lt = name.indexOf('<');
    if (lt >= 0) name = name.slice(0, lt).trim();
    name = name.replace(/^["']|["']$/g, '').trim();
    if (!name || (em && name.toLowerCase() === em.toLowerCase())) {
      return em.split('@')[0] || em;
    }
    return name;
  },

  openAddContactFromBtn(btn) {
    if (!btn) return;
    const email = String((btn.dataset && btn.dataset.addEmail) || '').trim();
    const display = String((btn.dataset && btn.dataset.addDisplay) || email).trim();
    if (!email) {
      console.warn('openAddContactFromBtn: email manquant');
      return;
    }
    const article = btn.closest && btn.closest('article.message-view, article.thread-item');
    this.openAddContactModal({
      email,
      display,
      onDone() {
        try {
          if (article && article._x_dataStack && article._x_dataStack[0]) {
            article._x_dataStack[0].inAddressBook = true;
          }
        } catch (_) {}
        btn.hidden = true;
        const mark = btn.parentElement && btn.parentElement.querySelector('.msg-in-book');
        if (mark) {
          mark.removeAttribute('x-cloak');
          mark.style.display = '';
        }
        if (window.lucide) lucide.createIcons();
      },
    });
  },

  openAddContactModal({ email, display, onDone } = {}) {
    const em = String(email || '').trim();
    if (!em) return;
    const nameGuess = this.displayNameFromFrom(display, em);
    let existing = document.getElementById('add-contact-modal');
    if (existing) existing.remove();
    const backdrop = document.createElement('div');
    backdrop.id = 'add-contact-modal';
    backdrop.className = 'modal-backdrop is-open';
    backdrop.innerHTML = `
      <div class="modal-panel contact-form-panel add-contact-panel" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h2 class="font-display text-xl">${this.t('mail.add_to_address_book') || 'Ajouter au carnet'}</h2>
          <button type="button" class="icon-btn" data-add-close><i data-lucide="x"></i></button>
        </div>
        <form class="space-y-3 contact-form-grid" data-add-form>
          <label class="block">
            <span class="label">${this.t('contacts.book') || 'Carnet'}</span>
            <select name="book" class="select w-full" required data-add-book>
              <option value="">…</option>
            </select>
          </label>
          <label class="block">
            <span class="label">${this.t('contacts.name') || 'Nom'}</span>
            <input class="input w-full" name="name" required value="${nameGuess.replace(/"/g, '&quot;')}" />
          </label>
          <label class="block">
            <span class="label">${this.t('contacts.email') || 'Email'}</span>
            <input class="input w-full" type="email" name="email" required value="${em.replace(/"/g, '&quot;')}" />
          </label>
          <p class="muted tiny" data-add-error hidden></p>
          <div class="modal-actions">
            <button type="button" class="btn secondary" data-add-close>${this.t('common.cancel') || 'Annuler'}</button>
            <button type="submit" class="btn" data-add-submit>${this.t('common.save') || 'Enregistrer'}</button>
          </div>
        </form>
      </div>`;
    document.body.appendChild(backdrop);
    if (window.lucide) lucide.createIcons();
    const close = () => backdrop.remove();
    backdrop.querySelectorAll('[data-add-close]').forEach((btn) =>
      btn.addEventListener('click', close)
    );
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) close();
    });
    const bookSel = backdrop.querySelector('[data-add-book]');
    const errEl = backdrop.querySelector('[data-add-error]');
    const form = backdrop.querySelector('[data-add-form]');
    fetch('/api/contacts/books')
      .then((r) => r.json())
      .then((data) => {
        const books = (data && data.books) || [];
        if (!books.length) {
          if (errEl) {
            errEl.hidden = false;
            errEl.textContent =
              (data && data.error) ||
              this.t('mail.no_address_book') ||
              'Aucun carnet disponible';
          }
          return;
        }
        bookSel.innerHTML = books
          .map(
            (b) =>
              `<option value="${String(b.id).replace(/"/g, '&quot;')}">${String(
                b.name || b.id
              ).replace(/</g, '&lt;')}</option>`
          )
          .join('');
      })
      .catch((e) => {
        if (errEl) {
          errEl.hidden = false;
          errEl.textContent = e.message || String(e);
        }
      });
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const fd = new FormData(form);
      const body = new URLSearchParams();
      body.set('book', fd.get('book') || '');
      body.set('name', fd.get('name') || '');
      body.set('email', fd.get('email') || '');
      const submitBtn = backdrop.querySelector('[data-add-submit]');
      if (submitBtn) submitBtn.disabled = true;
      if (errEl) {
        errEl.hidden = true;
        errEl.textContent = '';
      }
      fetch('/api/contacts/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      })
        .then((r) => r.json())
        .then((data) => {
          if (data && data.ok) {
            close();
            if (typeof onDone === 'function') onDone(data);
            return;
          }
          if (errEl) {
            errEl.hidden = false;
            errEl.textContent = (data && data.error) || 'Erreur';
          }
          if (submitBtn) submitBtn.disabled = false;
        })
        .catch((e) => {
          if (errEl) {
            errEl.hidden = false;
            errEl.textContent = e.message || String(e);
          }
          if (submitBtn) submitBtn.disabled = false;
        });
    });
  },
};

function cssEsc(s) {
  if (window.CSS && CSS.escape) return CSS.escape(s);
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function hydrateMailAvatars(root, attempt) {
  const scope = root || document;
  const tryN = typeof attempt === 'number' ? attempt : 0;
  // Relances espacées : le card read CardDAV est lent (souvent > 2 s)
  const delays = [800, 2000, 4000, 7000, 12000];
  const nodes = scope.querySelectorAll
    ? scope.querySelectorAll('[data-from-email]')
    : [];
  const emails = [];
  nodes.forEach((el) => {
    const e = (el.dataset.fromEmail || '').trim().toLowerCase();
    if (e && e.includes('@') && emails.indexOf(e) < 0) emails.push(e);
  });
  if (!emails.length) return;
  try {
    const res = await fetch(
      '/api/contacts/avatars?emails=' + encodeURIComponent(emails.join(','))
    );
    const data = await res.json();
    const map = data.avatars || {};
    nodes.forEach((el) => {
      const email = (el.dataset.fromEmail || '').trim().toLowerCase();
      const url = map[email];
      if (!url) return;
      const box =
        el.classList.contains('env-avatar') || el.classList.contains('msg-avatar')
          ? el
          : el.querySelector('.env-avatar, .msg-avatar');
      if (!box) return;
      let img = box.querySelector('.env-avatar-img');
      if (!img) {
        img = document.createElement('img');
        img.className = 'env-avatar-img';
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.onerror = function () {
          this.remove();
        };
        box.appendChild(img);
      }
      if (img.getAttribute('src') !== url) img.setAttribute('src', url);
    });
    const missing = emails.some((e) => !map[e]);
    if (missing && tryN < delays.length) {
      const wait = delays[tryN];
      setTimeout(() => hydrateMailAvatars(scope, tryN + 1), wait);
    }
  } catch (_) {
    if (tryN < delays.length) {
      setTimeout(() => hydrateMailAvatars(scope, tryN + 1), delays[tryN]);
    }
  }
}

document.addEventListener('htmx:afterSwap', (ev) => {
  const t = ev.detail && ev.detail.target;
  // Rendu limité au fragment muté : voir hwRenderIcons.
  hwRenderIcons(t || document);
  if (window.HimaWeb && window.HimaWeb.applyI18n) {
    window.HimaWeb.applyI18n(t || document);
  }
  if (t && (t.id === 'message-pane' || t.id === 'envelope-list')) {
    window.HimaWeb.setPaneBusy(t, false);
    hydrateMailAvatars(t, 0);
  }
  if (t && t.id === 'message-pane') {
    window.HimaWeb.clearEnvelopeOpening();
    const path =
      (ev.detail && ev.detail.pathInfo && ev.detail.pathInfo.requestPath) ||
      (ev.detail && ev.detail.xhr && ev.detail.xhr.responseURL) ||
      '';
    if (path && window.HimaWeb.markMessagePrefetchReady) {
      try {
        const u = path.startsWith('http') ? new URL(path).pathname + new URL(path).search : path;
        const clean = u.replace(/([?&])prefetch=1&?/, '$1').replace(/[?&]$/, '');
        window.HimaWeb.markMessagePrefetchReady(clean);
        // Aussi la variante sans query noise pour matcher hx-get
        const selected = document.querySelector('.envelope.is-selected[hx-get], .envelope.is-opening[hx-get]');
        if (selected) window.HimaWeb.markMessagePrefetchReady(selected.getAttribute('hx-get'));
      } catch (_) {}
    }
  }
  if (t && window.Alpine && typeof Alpine.initTree === 'function') {
    if (
      t.id === 'compose-layer' ||
      t.id === 'message-pane' ||
      t.classList.contains('side-widget-body') ||
      (t.querySelector && t.querySelector('.side-widget-inner, .compose-backdrop, .thread-view'))
    ) {
      Alpine.initTree(t);
    }
  }
  if (t && (t.id === 'sidebar' || (t.querySelector && t.querySelector('#folder-nav')))) {
    window.HimaWeb.bindFolderClicks();
    window.HimaWeb.bindFolderTree(true);
    window.HimaWeb.applyRailCompactFromStorage();
    if (window.HimaWeb.pollUnread) window.HimaWeb.pollUnread();
  }
  if (t && t.id === 'envelope-list' && window.HimaWeb.pollUnread) {
    window.HimaWeb.pollUnread();
  }
  // Fallback si les <script> du fragment ne s'exécutent pas
  if (t && t.id === 'message-pane' && window.HimaWeb) {
    const evEl = t.querySelector('[data-mail-event]');
    if (evEl && !window.HimaWeb._handlingMailEvent) {
      const kind = evEl.getAttribute('data-mail-event');
      if (kind === 'deleted-batch') {
        let items = [];
        try {
          items = JSON.parse(evEl.getAttribute('data-items') || '[]');
        } catch (_) {}
        window.HimaWeb.onMessagesDeleted({
          items,
          last: {
            id: evEl.getAttribute('data-id') || '',
            mailbox: evEl.getAttribute('data-mailbox') || '',
            account: evEl.getAttribute('data-account') || '',
          },
        });
      } else {
        const payload = {
          id: evEl.getAttribute('data-id') || '',
          mailbox: evEl.getAttribute('data-mailbox') || '',
          account: evEl.getAttribute('data-account') || '',
          to: evEl.getAttribute('data-to') || '',
        };
        if (kind === 'deleted') window.HimaWeb.onMessageDeleted(payload);
        else if (kind === 'moved') window.HimaWeb.onMessageMoved(payload);
      }
    }
    const thread = t.querySelector('.thread-view[data-marked-read]');
    if (thread) {
      window.HimaWeb.markEnvelopeRead(
        thread.getAttribute('data-msg-id') || '',
        thread.getAttribute('data-msg-account') || ''
      );
    }
  }
});

document.addEventListener('click', (ev) => {
  const a = ev.target.closest && ev.target.closest('a[href]');
  if (!a || ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
  const raw = (a.getAttribute('href') || '').trim();
  if (!raw || raw.startsWith('#') || raw.toLowerCase().startsWith('javascript:')) return;

  // mailto: → Compose HimaWeb (avant target=_blank)
  if (/^mailto:/i.test(raw)) {
    if (!document.getElementById('compose-layer')) return;
    ev.preventDefault();
    window.HimaWeb.openMailto(raw);
    return;
  }

  // .ics / webcal: → import calendrier
  if (window.HimaWeb.isIcsHref(raw)) {
    ev.preventDefault();
    window.HimaWeb.importIcsFromUrl(raw);
    return;
  }

  if (a.target && a.target !== '_self') return;

  // /compose → overlay
  if (raw.startsWith('/compose')) {
    if (!document.getElementById('compose-layer')) return;
    ev.preventDefault();
    window.HimaWeb.openCompose(raw);
    return;
  }

  // Liens http(s) hors origine → nouvel onglet
  let abs;
  try {
    abs = new URL(raw, window.location.href);
  } catch (_) {
    return;
  }
  if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return;
  if (abs.origin === window.location.origin) return;
  ev.preventDefault();
  window.open(abs.href, '_blank', 'noopener,noreferrer');
}, true);

document.addEventListener('DOMContentLoaded', () => {
  hwRenderIcons(document);
  window.HimaWeb.bindFolderClicks();
  window.HimaWeb.bindFolderTree(true);
  window.HimaWeb.bindColumnResize();
  window.HimaWeb.bindMailKeys();
  window.HimaWeb.bindContextMenus();
  window.HimaWeb.bindMailDragDrop();
  window.HimaWeb.bindDeleteFormConfirm();
  window.HimaWeb.bindFormBusy();
  window.HimaWeb.bindMessagePrefetch();
  window.HimaWeb.bindUiPreview();
  window.HimaWeb.loadPrefs();
  window.HimaWeb.startUnreadPolling();
  window.HimaWeb.applyRailCompactFromStorage();
  Promise.resolve(window.HimaWeb.applyI18n()).then(() => {
    window.HimaWeb.applyRailCompactFromStorage();
    const uiForm = document.querySelector(
      'form.settings-autosave[hx-post="/settings/ui"], form.settings-autosave[action*="/settings/ui"]'
    );
    if (uiForm) window.HimaWeb.applyUiFromForm(uiForm);
    window.HimaWeb.consumeFlashToast();
  });
  window.HimaWeb.maybeCheckUpdatesOnce();
  try {
    const side = document.getElementById('side-widget');
    if (side && localStorage.getItem('himaweb-side-open') === '0') {
      side.setAttribute('data-open', '0');
    }
  } catch (_) {}
});
