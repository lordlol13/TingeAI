/* ==========================================================================
   Tiyin A2UI v0.8 Client Renderer (github.com/a2ui-project/a2ui)
   - Processes declarative surfaceUpdate, dataModelUpdate, beginRendering, deleteSurface
   - Resolves JSON Pointer paths & bound values safely
   - Renders native DOM with ZERO innerHTML (strict textContent / createElement only)
   - Emits canonical A2UI userAction payloads back to ArgonCore / wallet server
   ========================================================================== */

(function (global) {
  'use strict';

  const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  function isSafeKey(key) {
    return typeof key === 'string' && key.length > 0 && !UNSAFE_KEYS.has(key);
  }

  function parsePointerSegments(ptr) {
    if (!ptr || typeof ptr !== 'string') return [];
    const normalized = ptr.trim();
    if (normalized === '' || normalized === '/') return [];
    return normalized
      .split('/')
      .filter((seg) => seg.length > 0)
      .map((seg) => seg.replace(/~1/g, '/').replace(/~0/g, '~'))
      .filter(isSafeKey);
  }

  function decodeEntryValue(entry) {
    if (!entry || typeof entry !== 'object') return undefined;
    if (Object.prototype.hasOwnProperty.call(entry, 'valueString')) return entry.valueString;
    if (Object.prototype.hasOwnProperty.call(entry, 'valueNumber')) return entry.valueNumber;
    if (Object.prototype.hasOwnProperty.call(entry, 'valueBoolean')) return entry.valueBoolean;
    if (Object.prototype.hasOwnProperty.call(entry, 'value')) return entry.value;
    return undefined;
  }

  class A2UiSurfaceStore {
    constructor() {
      this.surfaces = new Map();
    }

    ensureSurface(surfaceId) {
      const id = String(surfaceId || '@default');
      if (!this.surfaces.has(id)) {
        this.surfaces.set(id, {
          surfaceId: id,
          components: new Map(),
          dataModel: Object.create(null),
          root: null,
          catalogId: null,
          ready: false
        });
      }
      return this.surfaces.get(id);
    }

    getSurface(surfaceId) {
      return this.surfaces.get(String(surfaceId || '@default')) || null;
    }

    deleteSurface(surfaceId) {
      this.surfaces.delete(String(surfaceId || '@default'));
    }

    applyMessages(messages) {
      if (!Array.isArray(messages)) return;
      for (const msg of messages) {
        if (!msg || typeof msg !== 'object') continue;

        if (msg.surfaceUpdate) {
          const su = msg.surfaceUpdate;
          const surface = this.ensureSurface(su.surfaceId);
          if (Array.isArray(su.components)) {
            for (const comp of su.components) {
              if (comp && comp.id && comp.component) {
                surface.components.set(String(comp.id), comp.component);
              }
            }
          }
        } else if (msg.dataModelUpdate) {
          const du = msg.dataModelUpdate;
          this.applyDataModelUpdate(du.surfaceId, du.path || '/', du.contents || []);
        } else if (msg.beginRendering) {
          const br = msg.beginRendering;
          const surface = this.ensureSurface(br.surfaceId);
          surface.root = br.root || 'root';
          surface.catalogId = br.catalogId || null;
          surface.ready = true;
        } else if (msg.deleteSurface) {
          const ds = msg.deleteSurface;
          this.surfaces.delete(String(ds.surfaceId || '@default'));
        }
      }
    }

    applyDataModelUpdate(surfaceId, path, contents) {
      const surface = this.ensureSurface(surfaceId);
      const segments = parsePointerSegments(path);
      let cursor = surface.dataModel;
      for (const seg of segments) {
        if (!isSafeKey(seg)) return;
        if (!cursor[seg] || typeof cursor[seg] !== 'object' || Array.isArray(cursor[seg])) {
          cursor[seg] = Object.create(null);
        }
        cursor = cursor[seg];
      }
      if (Array.isArray(contents)) {
        for (const entry of contents) {
          if (!entry || !entry.key) continue;
          const keyStr = String(entry.key);
          if (!isSafeKey(keyStr)) continue;
          const val = decodeEntryValue(entry);
          if (val !== undefined) {
            cursor[keyStr] = val;
          }
        }
      }
    }

    getDataValue(surfaceId, path) {
      const surface = this.getSurface(surfaceId);
      if (!surface) return undefined;
      const segments = parsePointerSegments(path);
      let cursor = surface.dataModel;
      for (const seg of segments) {
        if (!isSafeKey(seg) || cursor == null || typeof cursor !== 'object') return undefined;
        if (!Object.prototype.hasOwnProperty.call(cursor, seg)) return undefined;
        cursor = cursor[seg];
      }
      return cursor;
    }

    setDataValue(surfaceId, path, value) {
      const surface = this.ensureSurface(surfaceId);
      const segments = parsePointerSegments(path);
      if (segments.length === 0) return;
      let cursor = surface.dataModel;
      for (let i = 0; i < segments.length - 1; i += 1) {
        const seg = segments[i];
        if (!isSafeKey(seg)) return;
        if (!cursor[seg] || typeof cursor[seg] !== 'object') {
          cursor[seg] = Object.create(null);
        }
        cursor = cursor[seg];
      }
      const lastKey = segments[segments.length - 1];
      if (isSafeKey(lastKey)) {
        cursor[lastKey] = value;
      }
    }

    resolveBoundValue(surfaceId, bound) {
      if (bound == null) return '';
      if (typeof bound === 'string' || typeof bound === 'number' || typeof bound === 'boolean') {
        return bound;
      }
      if (typeof bound !== 'object') return '';
      if (Object.prototype.hasOwnProperty.call(bound, 'literalString')) return bound.literalString;
      if (Object.prototype.hasOwnProperty.call(bound, 'literalNumber')) return bound.literalNumber;
      if (Object.prototype.hasOwnProperty.call(bound, 'literalBoolean')) return bound.literalBoolean;
      if (Object.prototype.hasOwnProperty.call(bound, 'path')) {
        const val = this.getDataValue(surfaceId, bound.path);
        return val !== undefined ? val : '';
      }
      return '';
    }
  }

  function renderNode(store, surface, nodeId, visited, onUserAction) {
    if (!nodeId || visited.has(nodeId)) return null;
    const compDef = surface.components.get(nodeId);
    if (!compDef || typeof compDef !== 'object') return null;

    visited.add(nodeId);
    let el = null;

    if (compDef.Card) {
      const cfg = compDef.Card;
      const card = document.createElement('div');
      const tone = String(cfg.tone || 'default').replace(/[^a-z0-9_-]/gi, '');
      card.className = `a2ui-card a2ui-tone-${tone}`;
      card.setAttribute('role', 'region');
      const childEl = renderNode(store, surface, cfg.child, visited, onUserAction);
      if (childEl) card.appendChild(childEl);
      el = card;
    } else if (compDef.Column) {
      const cfg = compDef.Column;
      const col = document.createElement('div');
      col.className = 'a2ui-column';
      const ids = (cfg.children && Array.isArray(cfg.children.explicitList))
        ? cfg.children.explicitList
        : [];
      for (const cid of ids) {
        const childEl = renderNode(store, surface, cid, visited, onUserAction);
        if (childEl) col.appendChild(childEl);
      }
      el = col;
    } else if (compDef.Row) {
      const cfg = compDef.Row;
      const row = document.createElement('div');
      row.className = 'a2ui-row';
      const ids = (cfg.children && Array.isArray(cfg.children.explicitList))
        ? cfg.children.explicitList
        : [];
      for (const cid of ids) {
        const childEl = renderNode(store, surface, cid, visited, onUserAction);
        if (childEl) row.appendChild(childEl);
      }
      el = row;
    } else if (compDef.Text) {
      const cfg = compDef.Text;
      const hint = String(cfg.usageHint || 'body').replace(/[^a-z0-9_-]/gi, '');
      const txt = document.createElement('div');
      txt.className = `a2ui-text a2ui-usage-${hint}`;
      const resolved = store.resolveBoundValue(surface.surfaceId, cfg.text);
      txt.textContent = resolved == null ? '' : String(resolved);
      el = txt;
    } else if (Object.prototype.hasOwnProperty.call(compDef, 'Divider')) {
      const hr = document.createElement('hr');
      hr.className = 'a2ui-divider';
      el = hr;
    } else if (compDef.Button) {
      const cfg = compDef.Button;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = cfg.primary ? 'a2ui-btn a2ui-btn-primary' : 'a2ui-btn a2ui-btn-secondary';
      btn.dataset.a2uiComponentId = nodeId;
      if (cfg.action && cfg.action.name) {
        btn.dataset.a2uiAction = String(cfg.action.name);
      }

      const childEl = renderNode(store, surface, cfg.child, visited, onUserAction);
      if (childEl) {
        btn.appendChild(childEl);
      } else {
        btn.textContent = (cfg.action && cfg.action.name) ? String(cfg.action.name) : 'Action';
      }

      btn.addEventListener('click', () => {
        if (typeof onUserAction !== 'function' || !cfg.action || !cfg.action.name) return;
        const resolvedContext = {};
        if (Array.isArray(cfg.action.context)) {
          for (const ctxItem of cfg.action.context) {
            if (!ctxItem || !ctxItem.key) continue;
            resolvedContext[String(ctxItem.key)] = store.resolveBoundValue(
              surface.surfaceId,
              ctxItem.value
            );
          }
        }
        onUserAction(
          {
            userAction: {
              name: String(cfg.action.name),
              surfaceId: surface.surfaceId,
              sourceComponentId: nodeId,
              timestamp: new Date().toISOString(),
              context: resolvedContext
            }
          },
          btn
        );
      });
      el = btn;
    } else if (compDef.TextField) {
      const cfg = compDef.TextField;
      const wrap = document.createElement('label');
      wrap.className = 'a2ui-textfield';
      const lblText = store.resolveBoundValue(surface.surfaceId, cfg.label);
      if (lblText) {
        const span = document.createElement('span');
        span.className = 'a2ui-textfield-label';
        span.textContent = String(lblText);
        wrap.appendChild(span);
      }
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'a2ui-textfield-input';
      const initial = store.resolveBoundValue(surface.surfaceId, cfg.text);
      input.value = initial == null ? '' : String(initial);
      if (cfg.text && cfg.text.path) {
        input.addEventListener('input', () => {
          store.setDataValue(surface.surfaceId, cfg.text.path, input.value);
        });
      }
      wrap.appendChild(input);
      el = wrap;
    }

    visited.delete(nodeId);
    return el;
  }

  function renderSurface(store, surfaceId, containerEl, onUserAction) {
    if (!containerEl) return false;
    const surface = store.getSurface(surfaceId);
    if (!surface || !surface.ready || !surface.root) {
      containerEl.replaceChildren();
      return false;
    }
    const visited = new Set();
    const rootEl = renderNode(store, surface, surface.root, visited, onUserAction);
    if (!rootEl) {
      containerEl.replaceChildren();
      return false;
    }
    containerEl.replaceChildren(rootEl);
    return true;
  }

  function buildOfflineProposalMessages(surfaceId, cmdText) {
    return [
      {
        surfaceUpdate: {
          surfaceId,
          components: [
            { id: 'root', component: { Card: { child: 'card_col', tone: 'info' } } },
            { id: 'title', component: { Text: { text: { literalString: 'Локальная проверка (Офлайн)' }, usageHint: 'h3' } } },
            { id: 'body', component: { Text: { text: { path: '/offline/message' }, usageHint: 'body' } } },
            { id: 'card_col', component: { Column: { children: { explicitList: ['title', 'body'] } } } }
          ]
        }
      },
      {
        dataModelUpdate: {
          surfaceId,
          path: '/offline',
          contents: [
            {
              key: 'message',
              valueString: `Команда «${String(cmdText || '')}» проверена локально. Для исполнения запустите argon_wallet_server.`
            }
          ]
        }
      },
      {
        beginRendering: {
          surfaceId,
          root: 'root'
        }
      }
    ];
  }

  global.TingeA2UI = {
    A2UiSurfaceStore,
    renderSurface,
    buildOfflineProposalMessages,
    parsePointerSegments
  };
})(window);
