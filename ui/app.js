/* ==========================================================================
   Tiyin × Figma MCP Interactive Wallet Controller (app.js)
   Pixel-perfect implementation of Figma designs + ArgonCore Rust backend
   ========================================================================== */

(function () {
  'use strict';

  const REVEAL_DURATION_MS = 2500; // 2.5 секунды показа баланса выбранной карты

  // 12 вертикальных цветных полос для карты TBC Bank (Figma node 45:3850)
  const TBC_STRIPES = [
    '#64c7a8', '#3ca378', '#08616b', '#4886bf',
    '#092f65', '#76c67e', '#128b99', '#7a6b4d',
    '#b24c97', '#08adbb', '#767a3c', '#93b840'
  ];

  // Спецификации 5 карт из Figma
  const CARD_SPECS = [
    {
      id: 'card-uzum-1',
      themeKey: 'uzum',
      title: 'Uzum Bank Visa',
      issuer: 'Uzum Bank',
      panMasked: '4187 **** **** 4911',
      last4: '4911',
      brandIcon: 'assets/figma/uzum_emblem.svg',
      searchIcon: 'assets/figma/search_purple.svg',
      balanceUsd: 8450.00,
      balanceTiyin: 845000000,
      monthlyPerf: '× 2.46% this month'
    },
    {
      id: 'card-kapital-2',
      themeKey: 'kapital',
      title: 'Kapitalbank Gold',
      issuer: 'Kapitalbank',
      panMasked: '4062 **** **** 1201',
      last4: '1201',
      brandIcon: 'assets/figma/kapitalbank_emblem.svg',
      searchIcon: 'assets/figma/search_gold.svg',
      balanceUsd: 5200.00,
      balanceTiyin: 520000000,
      monthlyPerf: '× 2.46% this month'
    },
    {
      id: 'card-monix-3',
      themeKey: 'monix',
      title: 'Monix Visa',
      issuer: 'Monix',
      panMasked: '4242 **** **** 4242',
      last4: '4242',
      brandIcon: 'assets/figma/monix_wordmark_front.svg',
      searchIcon: 'assets/figma/search_mint.svg',
      balanceUsd: 3150.00,
      balanceTiyin: 315000000,
      monthlyPerf: '× 2.46% this month'
    },
    {
      id: 'card-tbc-4',
      themeKey: 'tbc',
      title: 'TBC Bank Visa',
      issuer: 'TBC Bank',
      panMasked: '4790 **** **** 8856',
      last4: '8856',
      brandIcon: 'assets/figma/tbc_emblem.svg',
      searchIcon: 'assets/figma/search_teal.svg',
      balanceUsd: 2300.00,
      balanceTiyin: 230000000,
      monthlyPerf: '× 2.46% this month'
    },
    {
      id: 'card-tez-5',
      themeKey: 'tez',
      title: 'Tez Metal Visa',
      issuer: 'Tez Bank',
      panMasked: '4400 **** **** 3315',
      last4: '3315',
      brandIcon: 'assets/figma/mastercard.svg',
      searchIcon: 'assets/figma/search_dark.svg',
      balanceUsd: 1250.00,
      balanceTiyin: 125000000,
      monthlyPerf: '× 246K this month'
    }
  ];

  const UZS_PER_USD = 12800;

  // Офлайн-транзакции по умолчанию (заменяются живыми данными из /api/state при подключении)
  function buildDefaultTransactions() {
    const nowSec = Math.floor(Date.now() / 1000);
    return [
      {
        id: 'demo-tx-1',
        card_last4: '4911',
        direction: 'IN',
        amount_tiyin: 75000000,
        currency: 'UZS',
        category: 'TRANSFER',
        merchant_or_recipient: 'Matteo Ricci',
        status: 'COMPLETED',
        occurred_at: nowSec - 1800
      },
      {
        id: 'demo-tx-2',
        card_last4: '4911',
        direction: 'OUT',
        amount_tiyin: 25000000,
        currency: 'UZS',
        category: 'TRANSFER',
        merchant_or_recipient: 'Eva Novak',
        status: 'COMPLETED',
        occurred_at: nowSec - 3600
      },
      {
        id: 'demo-tx-3',
        card_last4: '1201',
        direction: 'IN',
        amount_tiyin: 500000000,
        currency: 'UZS',
        category: 'TRANSFER',
        merchant_or_recipient: 'Henrik Jansen',
        status: 'COMPLETED',
        occurred_at: nowSec - 86400 - 2400
      }
    ];
  }

  // Состояние
  const state = {
    isOnline: false,
    demoMode: true,
    privacyContextShared: false,
    currencyMode: 'UZS', // 'UZS' (сум) по умолчанию для Узбекистана, переключается на 'USD' ($)
    activeCardIndex: 0,
    activeScreen: 'wallet',
    showingCardBalance: false,
    revealTimerId: null,
    totalBalanceUsd: 1589.84,
    totalBalanceTiyin: 2035000000,
    cards: [...CARD_SPECS],
    contacts: [
      { id: 'c-matteo', displayName: 'Matteo Ricci', pan: '8600 **** **** 0000', sprite: 'sprite-matteo' },
      { id: 'c-eva', displayName: 'Eva Novak', pan: '9860 **** **** 0009', sprite: 'sprite-eva' },
      { id: 'c-henrik', displayName: 'Henrik Jansen', pan: '8600 **** **** 0003', sprite: 'sprite-henrik' }
    ],
    transactions: buildDefaultTransactions(),
    selectedContactIndex: 0,
    payAmountDigits: '250000', // 250 000 сум в режиме UZS
    txFilterLast4: null,
    txSearchQuery: ''
  };

  // Форматирование чисел
  function formatMoney(amountUsd, amountTiyin) {
    if (state.currencyMode === 'UZS') {
      const sum = Math.trunc((amountTiyin || 0) / 100);
      return String(sum).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' сум';
    }
    const val = Number(amountUsd || 0);
    return '$' + val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function updatePrivacyAndDemoIndicators() {
    const demoBadge = document.getElementById('demo-mode-badge');
    if (demoBadge) {
      demoBadge.textContent = state.demoMode ? 'DEMO MODE · ECDSA P-256' : 'ArgonCore';
    }

    const privacyPill = document.getElementById('privacy-status-pill');
    if (privacyPill) {
      privacyPill.classList.toggle('shared', Boolean(state.privacyContextShared));
      privacyPill.textContent = state.privacyContextShared
        ? '☁️ Облако: сводка балансов разрешена'
        : '🔒 Приватность: балансы скрыты';
    }

    const sheetNote = document.getElementById('assistant-privacy-note');
    if (sheetNote) {
      sheetNote.classList.toggle('shared', Boolean(state.privacyContextShared));
      sheetNote.textContent = state.privacyContextShared
        ? '☁️ Включена опция COARENA_SHARE_WALLET_CONTEXT=1: сводка балансов передаётся в облачный API'
        : '🔒 Приватный режим: балансы и номера карт скрыты от облачного API';
    }
  }

  function syncCurrencyUiLabels() {
    const lbl = document.getElementById('currency-mode-label');
    if (lbl) {
      lbl.textContent = state.currencyMode === 'USD' ? 'USD ($)' : 'UZS (сум)';
    }
    const isUzs = state.currencyMode === 'UZS';
    document.getElementById('wallet-balance-amount')?.classList.toggle('currency-uzs', isUzs);
    document.getElementById('pay-huge-amount-text')?.classList.toggle('currency-uzs', isUzs);
  }

  function getActiveCard() {
    return state.cards[state.activeCardIndex] || state.cards[0];
  }

  // Загрузка состояния из Rust-сервера ArgonCore
  async function syncServerState() {
    try {
      const res = await fetch('/api/state');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      state.isOnline = true;
      state.demoMode = data.demo_mode !== false;
      state.privacyContextShared = Boolean(data.privacy_context_shared);
      state.totalBalanceTiyin = data.total_balance_tiyin;
      state.totalBalanceUsd = (data.total_balance_tiyin / 100) / UZS_PER_USD;

      // Обновляем балансы и идентификаторы карт
      if (Array.isArray(data.cards) && data.cards.length > 0) {
        data.cards.forEach((srvCard, idx) => {
          const srvLast4 = srvCard.card_last4 || srvCard.last4;
          const srvIssuer = srvCard.issuer_name || srvCard.bank_name || '';
          const local =
            state.cards.find(
              (c) =>
                c.id === srvCard.id ||
                (c.last4 === srvLast4 && (!srvIssuer || c.issuer.toLowerCase() === srvIssuer.toLowerCase()))
            ) ||
            state.cards.find((c) => c.last4 === srvLast4) ||
            state.cards[idx];
          if (local) {
            local.id = srvCard.id;
            if (srvLast4) local.last4 = srvLast4;
            local.balanceTiyin = srvCard.balance_tiyin;
            local.balanceUsd = (srvCard.balance_tiyin / 100) / UZS_PER_USD;
          }
        });
      }

      if (Array.isArray(data.contacts) && Array.isArray(state.contacts)) {
        data.contacts.forEach((srvContact) => {
          const srvName = (srvContact.display_name || '').toLowerCase();
          const local = state.contacts.find(
            (c) => c.id === srvContact.id || (c.displayName || '').toLowerCase() === srvName
          );
          if (local) {
            local.id = srvContact.id;
            if (srvContact.card_pan_masked) local.pan = srvContact.card_pan_masked;
          } else if (srvContact.id && srvContact.display_name) {
            state.contacts.push({
              id: srvContact.id,
              displayName: srvContact.display_name,
              pan: srvContact.card_pan_masked || '•••• ••••',
              sprite: spriteForName(srvContact.display_name)
            });
          }
        });
      }

      if (Array.isArray(data.transactions)) {
        state.transactions = data.transactions;
      }

      const pillText = document.getElementById('engine-status-text');
      if (pillText) pillText.textContent = 'ArgonCore Live';
    } catch (_e) {
      state.isOnline = false;
      const pillText = document.getElementById('engine-status-text');
      if (pillText) pillText.textContent = 'ArgonCore Local';
    }
    updatePrivacyAndDemoIndicators();
    renderWallet();
    renderPayScreen();
    renderTransactionsScreen();
  }

  function spriteForName(name) {
    const lower = String(name || '').toLowerCase();
    if (lower.includes('matteo') || lower.includes('маттео')) return 'sprite-matteo';
    if (lower.includes('eva') || lower.includes('ева')) return 'sprite-eva';
    if (lower.includes('henrik') || lower.includes('хенрик')) return 'sprite-henrik';
    if (lower.includes('binance')) return 'sprite-binance';
    if (lower.includes('multiplex')) return 'sprite-multiplex';
    if (lower.includes('nike')) return 'sprite-nike';
    if (lower.includes('megogo')) return 'sprite-megogo';
    return null;
  }

  function initialsForName(name) {
    const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  function formatTxDateGroup(epochSecs) {
    const ts = Number(epochSecs || 0);
    if (!Number.isFinite(ts) || ts <= 0) return 'Ранее';
    const d = new Date(ts * 1000);
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfTxDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const dayDiff = Math.round((startOfToday - startOfTxDay) / 86400000);
    if (dayDiff <= 0) return 'Today';
    if (dayDiff === 1) return 'Yesterday';
    return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  }

  function formatTxTimeShort(epochSecs) {
    const ts = Number(epochSecs || 0);
    if (!Number.isFinite(ts) || ts <= 0) return '';
    const d = new Date(ts * 1000);
    const group = formatTxDateGroup(ts);
    const timeStr = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    return `${group}, ${timeStr}`;
  }

  function formatSignedTxAmount(tx) {
    const tiyin = Math.abs(Number(tx.amount_tiyin || 0));
    const usd = (tiyin / 100) / UZS_PER_USD;
    const isIn = String(tx.direction || '').toUpperCase() === 'IN';
    const sign = isIn ? '+' : '−';
    return sign + formatMoney(usd, tiyin);
  }

  function buildTxAvatarEl(name, wrapClass) {
    const wrap = document.createElement('div');
    wrap.className = wrapClass;
    const sprite = spriteForName(name);
    if (sprite) {
      const sp = document.createElement('div');
      sp.className = `sprite-avatar ${sprite}`;
      wrap.appendChild(sp);
    } else {
      const init = document.createElement('div');
      init.className = 'tx-initials-avatar';
      init.textContent = initialsForName(name);
      wrap.appendChild(init);
    }
    return wrap;
  }

  function renderWalletRecentTransactions() {
    const listEl = document.getElementById('wallet-recent-transactions-list');
    if (!listEl) return;

    const recent = (state.transactions || []).slice(0, 3);
    if (recent.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'tx-empty-state';
      empty.textContent = 'Нет недавних операций';
      listEl.replaceChildren(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    recent.forEach((tx) => {
      const isIn = String(tx.direction || '').toUpperCase() === 'IN';
      const row = document.createElement('div');
      row.className = 'transaction-row-item';

      const avatar = buildTxAvatarEl(tx.merchant_or_recipient, 'tx-card-avatar-wrap');

      const info = document.createElement('div');
      info.className = 'transaction-info';
      const nameEl = document.createElement('div');
      nameEl.className = 'merchant-name';
      nameEl.textContent = tx.merchant_or_recipient || 'Операция';
      const dateEl = document.createElement('div');
      dateEl.className = 'transaction-date';
      dateEl.textContent = formatTxTimeShort(tx.occurred_at);
      info.append(nameEl, dateEl);

      const amtEl = document.createElement('div');
      amtEl.className = `transaction-amount ${isIn ? 'inflow' : 'outflow'}`;
      amtEl.textContent = formatSignedTxAmount(tx);

      row.append(avatar, info, amtEl);
      fragment.appendChild(row);
    });
    listEl.replaceChildren(fragment);
  }

  function createImgEl(src, className) {
    const img = document.createElement('img');
    img.src = src;
    img.alt = '';
    if (className) img.className = className;
    return img;
  }

  // Безопасная DOM-сборка лицевой стороны для каждой из 5 карт Figma (без innerHTML)
  function buildCardFaceElement(card) {
    const key = card.themeKey;

    if (key === 'uzum') {
      const root = document.createElement('div');
      root.className = 'card-face-uzum';

      const logo = document.createElement('div');
      logo.className = 'uzum-huge-logo';
      logo.textContent = 'uzum';

      const visa = document.createElement('div');
      visa.className = 'uzum-visa';
      visa.textContent = 'VISA';

      root.append(logo, createImgEl('assets/figma/emv_chip.svg', 'uzum-chip'), visa);
      return root;
    }

    if (key === 'kapital') {
      const root = document.createElement('div');
      root.className = 'card-face-kapital';

      const waveStack = document.createElement('div');
      waveStack.className = 'kapital-wave-stack';
      [
        'assets/figma/kapital_lower_blue_348.svg',
        'assets/figma/kapital_upper_blue_348.svg',
        'assets/figma/kapital_vermilion_348.svg',
        'assets/figma/kapital_orange_348.svg',
        'assets/figma/kapital_amber_348.svg',
        'assets/figma/kapital_fold_348.svg',
        'assets/figma/kapital_copper_348.svg'
      ].forEach((src) => waveStack.appendChild(createImgEl(src)));

      const label = document.createElement('div');
      label.className = 'kapital-yellow-label';
      const labelSpan = document.createElement('span');
      labelSpan.textContent = 'KAPITALBANK';
      label.append(createImgEl('assets/figma/kapitalbank_emblem.svg'), labelSpan);

      const visaGold = document.createElement('div');
      visaGold.className = 'kapital-visa-gold';
      const visaTxt = document.createElement('div');
      visaTxt.className = 'visa-txt';
      visaTxt.textContent = 'VISA';
      const goldTxt = document.createElement('div');
      goldTxt.className = 'gold-txt';
      goldTxt.textContent = 'Gold';
      visaGold.append(visaTxt, goldTxt);

      root.append(
        waveStack,
        label,
        createImgEl('assets/figma/emv_chip.svg', 'kapital-chip'),
        createImgEl('assets/figma/contactless.svg', 'kapital-contactless'),
        visaGold
      );
      return root;
    }

    if (key === 'monix') {
      const root = document.createElement('div');
      root.className = 'card-face-monix';

      const visa = document.createElement('div');
      visa.className = 'monix-visa';
      visa.textContent = 'VISA';

      root.append(
        createImgEl('assets/figma/monix_wordmark_front.svg', 'monix-wordmark-img'),
        createImgEl('assets/figma/emv_chip.svg', 'monix-chip'),
        visa
      );
      return root;
    }

    if (key === 'tbc') {
      const root = document.createElement('div');
      root.className = 'card-face-tbc';

      const stripesGrid = document.createElement('div');
      stripesGrid.className = 'tbc-stripes-grid';
      TBC_STRIPES.forEach((color) => {
        const stripe = document.createElement('div');
        stripe.className = 'tbc-color-stripe';
        stripe.style.background = color;
        stripesGrid.appendChild(stripe);
      });

      const footer = document.createElement('div');
      footer.className = 'tbc-brand-footer';
      const footerSpan = document.createElement('span');
      footerSpan.textContent = 'TBC';
      footer.append(createImgEl('assets/figma/tbc_emblem.svg'), footerSpan);

      root.append(
        stripesGrid,
        createImgEl('assets/figma/emv_chip_tbc.svg', 'tbc-chip'),
        footer
      );
      return root;
    }

    // Tez
    const root = document.createElement('div');
    root.className = 'card-face-tez';

    const wordmark = document.createElement('div');
    wordmark.className = 'tez-wordmark';
    wordmark.textContent = 'Tez';

    const visa = document.createElement('div');
    visa.className = 'tez-visa';
    visa.textContent = 'VISA';

    root.append(wordmark, createImgEl('assets/figma/emv_chip.svg', 'tez-chip'), visa);
    return root;
  }

  // Рендер 3D стопки карт
  function renderCardCarousel() {
    const container = document.getElementById('cards-carousel-container');
    if (!container) return;

    const total = state.cards.length;

    // Создаём элементы один раз, если ещё не созданы
    if (container.children.length !== total) {
      container.replaceChildren();
      state.cards.forEach((card, idx) => {
        const item = document.createElement('div');
        item.className = 'stacked-card-item';
        item.dataset.cardIndex = String(idx);
        item.appendChild(buildCardFaceElement(card));
        item.addEventListener('click', () => {
          if (state.activeCardIndex === idx) {
            trigger25sBalanceReveal();
          } else {
            selectCard(idx);
          }
        });
        container.appendChild(item);
      });
    }

    // Обновляем глубину `data-depth` для каждой карты в стопке
    Array.from(container.children).forEach((el, idx) => {
      const depth = (idx - state.activeCardIndex + total) % total;
      el.dataset.depth = String(Math.min(depth, 4));
    });

    // Обновляем активные кружки в верхней панели
    document.querySelectorAll('.swatch-btn').forEach((btn) => {
      const cIdx = Number(btn.dataset.cardIdx);
      btn.classList.toggle('active', cIdx === state.activeCardIndex);
    });
  }

  // Смена активной карты
  function selectCard(newIndex) {
    const total = state.cards.length;
    state.activeCardIndex = ((newIndex % total) + total) % total;
    const active = getActiveCard();

    // 1. Плавная смена темы фона под цвет карты
    document.body.dataset.cardTheme = active.themeKey;

    // 2. Иконка поиска в шапке
    const searchIcon = document.getElementById('wallet-search-icon');
    if (searchIcon) searchIcon.src = active.searchIcon;

    // 3. Текст месячной статистики
    const monthlyText = document.getElementById('monthly-performance-text');
    if (monthlyText) monthlyText.textContent = active.monthlyPerf;

    // 4. Запуск 2.5-секундного показа баланса ЭТОЙ карты
    trigger25sBalanceReveal();

    renderCardCarousel();
    renderPayScreen();
    renderTransactionsScreen();

    // Оповещаем Rust-бэкенд
    if (state.isOnline) {
      fetch('/api/select-card', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ card_id: active.id })
      }).catch(() => {});
    }
  }

  // 2.5-секундный показ баланса выбранной карты с возвратом к общему балансу
  function trigger25sBalanceReveal() {
    if (state.revealTimerId) {
      clearTimeout(state.revealTimerId);
      state.revealTimerId = null;
    }

    const active = getActiveCard();
    const labelEl = document.getElementById('wallet-balance-label');
    const amountEl = document.getElementById('wallet-balance-amount');
    if (!labelEl || !amountEl) return;

    state.showingCardBalance = true;
    amountEl.classList.add('switching');

    setTimeout(() => {
      labelEl.textContent = active.title;
      amountEl.textContent = formatMoney(active.balanceUsd, active.balanceTiyin);
      amountEl.classList.remove('switching');
    }, 120);

    state.revealTimerId = setTimeout(() => {
      state.showingCardBalance = false;
      amountEl.classList.add('switching');
      setTimeout(() => {
        labelEl.textContent = 'Balance';
        amountEl.textContent = formatMoney(state.totalBalanceUsd, state.totalBalanceTiyin);
        amountEl.classList.remove('switching');
      }, 120);
    }, REVEAL_DURATION_MS);
  }

  function renderWallet() {
    renderCardCarousel();
    renderWalletRecentTransactions();
    const labelEl = document.getElementById('wallet-balance-label');
    const amountEl = document.getElementById('wallet-balance-amount');
    if (!state.showingCardBalance && labelEl && amountEl) {
      labelEl.textContent = 'Balance';
      amountEl.textContent = formatMoney(state.totalBalanceUsd, state.totalBalanceTiyin);
    }
  }

  // Переключение экранов
  function switchScreen(screenKey) {
    state.activeScreen = screenKey;

    document.querySelectorAll('.figma-screen').forEach((s) => {
      s.classList.toggle('active', s.id === `view-${screenKey}`);
    });

    document.querySelectorAll('.nav-tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.navTarget === screenKey);
    });

    document.querySelectorAll('.dock-nav-tab[data-tab-screen]').forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.tabScreen === screenKey);
    });

    if (screenKey === 'pay') renderPayScreen();
    if (screenKey === 'transactions') renderTransactionsScreen();
    if (screenKey === 'wallet') renderWallet();
  }

  // Рендер экрана Pay
  function renderPayScreen() {
    const active = getActiveCard();
    const pillLast4 = document.getElementById('pay-pill-card-last4');
    if (pillLast4) pillLast4.textContent = `•••• ${active.last4}`;
    const payBrandIcon = document.getElementById('pay-card-brand-icon');
    if (payBrandIcon && active.brandIcon) payBrandIcon.src = active.brandIcon;

    const contact = state.contacts[state.selectedContactIndex] || state.contacts[0];
    const recName = document.getElementById('pay-recipient-fullname');
    const recPan = document.getElementById('pay-recipient-pan');
    const recSprite = document.getElementById('pay-recipient-sprite');
    if (contact && recName && recPan && recSprite) {
      recName.textContent = contact.displayName;
      recPan.textContent = contact.pan;
      if (contact.sprite) {
        recSprite.className = `sprite-avatar ${contact.sprite}`;
        recSprite.textContent = '';
      } else {
        recSprite.className = 'tx-initials-avatar';
        recSprite.textContent = initialsForName(contact.displayName);
      }
    }

    // Сумма
    const hugeAmountEl = document.getElementById('pay-huge-amount-text');
    const balSubEl = document.getElementById('pay-balance-subtitle-text');
    if (hugeAmountEl) {
      const rawDigits = Number(state.payAmountDigits || '0');
      hugeAmountEl.classList.toggle('currency-uzs', state.currencyMode === 'UZS');
      if (state.currencyMode === 'UZS') {
        hugeAmountEl.textContent = String(rawDigits).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' сум';
      } else {
        const dollars = rawDigits / 100;
        hugeAmountEl.textContent = '$' + dollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      }
    }
    if (balSubEl) {
      balSubEl.textContent = `Balance: ${formatMoney(active.balanceUsd, active.balanceTiyin)}`;
    }
  }

  // Рендер экрана Transactions (живые данные + фильтрация по карте и поисковому запросу)
  function renderTransactionsScreen() {
    const active = getActiveCard();
    const pillLast4 = document.getElementById('tx-pill-card-last4');
    if (pillLast4) {
      pillLast4.textContent = state.txFilterLast4
        ? `•••• ${state.txFilterLast4}`
        : `Все (•••• ${active.last4})`;
    }
    const txBrandIcon = document.getElementById('tx-card-brand-icon');
    if (txBrandIcon && active.brandIcon) txBrandIcon.src = active.brandIcon;

    const scrollEl = document.getElementById('transaction-history-scroll');
    if (!scrollEl) return;

    const query = (state.txSearchQuery || '').trim().toLowerCase().replace(/ё/g, 'е');
    const filtered = (state.transactions || []).filter((tx) => {
      if (state.txFilterLast4 && tx.card_last4 !== state.txFilterLast4) {
        return false;
      }
      if (!query) return true;
      const recipient = String(tx.merchant_or_recipient || '').toLowerCase().replace(/ё/g, 'е');
      const amountStr = String(Math.trunc(Math.abs(Number(tx.amount_tiyin || 0)) / 100));
      const last4 = String(tx.card_last4 || '');
      return recipient.includes(query) || amountStr.includes(query) || last4.includes(query);
    });

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'tx-empty-state';
      empty.textContent = query
        ? `По запросу «${state.txSearchQuery.trim()}» операций не найдено`
        : 'Нет операций для выбранной карты';
      scrollEl.replaceChildren(empty);
      return;
    }

    const groups = new Map();
    filtered.forEach((tx) => {
      const label = formatTxDateGroup(tx.occurred_at);
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(tx);
    });

    const fragment = document.createDocumentFragment();
    groups.forEach((items, label) => {
      const block = document.createElement('div');
      block.className = 'tx-group-block';

      const dateLabel = document.createElement('div');
      dateLabel.className = 'tx-group-date-label';
      dateLabel.textContent = label;

      const cardsGroup = document.createElement('div');
      cardsGroup.className = 'tx-cards-group';

      items.forEach((tx) => {
        const isIn = String(tx.direction || '').toUpperCase() === 'IN';
        const card = document.createElement('div');
        card.className = 'tx-history-card';

        const avatar = buildTxAvatarEl(tx.merchant_or_recipient, 'tx-card-avatar-wrap');

        const info = document.createElement('div');
        info.className = 'tx-card-info';
        const title = document.createElement('div');
        title.className = 'tx-card-title';
        title.textContent = tx.merchant_or_recipient || 'Операция';

        const statusRow = document.createElement('div');
        statusRow.className = 'tx-card-status';
        const statusSpan = document.createElement('span');
        statusSpan.textContent = `${isIn ? 'Received' : 'Paid'} · •••• ${tx.card_last4 || ''}`;
        statusRow.append(statusSpan, createImgEl('assets/figma/alarm_clock.svg', 'alarm-clock-icon'));

        info.append(title, statusRow);

        const amt = document.createElement('div');
        amt.className = `tx-card-amount ${isIn ? 'inflow' : 'outflow'}`;
        amt.textContent = formatSignedTxAmount(tx);

        card.append(avatar, info, amt);
        cardsGroup.appendChild(card);
      });

      block.append(dateLabel, cardsGroup);
      fragment.appendChild(block);
    });

    scrollEl.replaceChildren(fragment);
  }

  function showToast(msg) {
    const toast = document.getElementById('wallet-toast');
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.remove('hidden');
    clearTimeout(toast._hideTimer);
    toast._hideTimer = setTimeout(() => {
      toast.classList.add('hidden');
    }, 2800);
  }

  // Запись последнего запроса для контекста A2UI (disambiguation и т.п.)
  let lastCommandText = '';
  const a2uiStore = window.TingeA2UI ? new window.TingeA2UI.A2UiSurfaceStore() : null;

  // Свайп жестами через TingeGestures (/gestures: 1:1 pointer tracking, rubber-band, momentum)
  function setupGestures() {
    const pocket = document.getElementById('stacked-cards-pocket');
    if (pocket && window.TingeGestures) {
      window.TingeGestures.attachCardStackGestures({
        pocketEl: pocket,
        onNext: () => selectCard(state.activeCardIndex + 1),
        onPrev: () => selectCard(state.activeCardIndex - 1),
        onTapActive: (tapTarget) => {
          const cardItem =
            tapTarget instanceof Element ? tapTarget.closest('.stacked-card-item') : null;
          if (cardItem && cardItem.dataset.cardIndex !== undefined) {
            const idx = Number(cardItem.dataset.cardIndex);
            if (Number.isInteger(idx) && idx !== state.activeCardIndex) {
              selectCard(idx);
              return;
            }
          }
          trigger25sBalanceReveal();
        }
      });
    }

    // Прокрутка колесом мыши над картами
    if (pocket) {
      let wheelLock = false;
      pocket.addEventListener('wheel', (e) => {
        e.preventDefault();
        if (wheelLock) return;
        wheelLock = true;
        if (e.deltaY > 0 || e.deltaX > 0) {
          selectCard(state.activeCardIndex + 1);
        } else {
          selectCard(state.activeCardIndex - 1);
        }
        setTimeout(() => { wheelLock = false; }, 320);
      }, { passive: false });
    }

    // Свайп тоста вверх для мгновенного закрытия
    const toast = document.getElementById('wallet-toast');
    if (toast && window.TingeGestures) {
      window.TingeGestures.attachSwipeToDismiss({
        el: toast,
        axis: 'y',
        direction: -1,
        onDismiss: () => {
          clearTimeout(toast._hideTimer);
          toast.classList.add('hidden');
        }
      });
    }
  }

  // Отправка перевода на экране Pay
  let sendPaymentInFlight = false;
  async function handleSendPayment() {
    if (sendPaymentInFlight) return;
    const active = getActiveCard();
    const contact = state.contacts[state.selectedContactIndex] || state.contacts[0];
    const rawDigits = Number(state.payAmountDigits || '0');
    if (!Number.isFinite(rawDigits) || rawDigits <= 0) {
      showToast('Введите сумму больше 0');
      return;
    }
    const amountTiyin =
      state.currencyMode === 'UZS'
        ? Math.trunc(rawDigits) * 100
        : Math.round((rawDigits / 100) * UZS_PER_USD * 100);
    const amountUsd =
      state.currencyMode === 'UZS' ? (amountTiyin / 100) / UZS_PER_USD : rawDigits / 100;
    const formattedAmount = formatMoney(amountUsd, amountTiyin);
    const noteEl = document.getElementById('pay-note-input');
    const note = noteEl ? noteEl.value.trim() : '';
    const sendBtn = document.getElementById('btn-send-payment');

    if (state.isOnline) {
      sendPaymentInFlight = true;
      if (sendBtn) sendBtn.disabled = true;
      try {
        const res = await fetch('/api/transfer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source_card_id: active.id,
            contact_id: contact.id,
            amount_tiyin: amountTiyin,
            note: note
          })
        });
        const data = await res.json();
        if (!res.ok) {
          showToast(data.error || 'Ошибка платежа');
          return;
        }
        if (noteEl) noteEl.value = '';
        await syncServerState();
        renderWallet();
        switchScreen('wallet');
        trigger25sBalanceReveal();
        showToast(`✅ Перевод ${formattedAmount} для ${contact.displayName} выполнен`);
        return;
      } catch (_e) {
        showToast('Ошибка связи с сервером ArgonCore — перевод отменён');
        return;
      } finally {
        sendPaymentInFlight = false;
        if (sendBtn) sendBtn.disabled = false;
      }
    }

    // Локальное обновление (только офлайн-режим)
    active.balanceTiyin = Math.max(0, (active.balanceTiyin || 0) - amountTiyin);
    active.balanceUsd = (active.balanceTiyin / 100) / UZS_PER_USD;
    state.totalBalanceTiyin = Math.max(0, (state.totalBalanceTiyin || 0) - amountTiyin);
    state.totalBalanceUsd = (state.totalBalanceTiyin / 100) / UZS_PER_USD;
    state.transactions.unshift({
      id: `offline-tx-${Date.now()}`,
      card_last4: active.last4,
      direction: 'OUT',
      amount_tiyin: amountTiyin,
      currency: 'UZS',
      category: 'TRANSFER',
      merchant_or_recipient: contact.displayName,
      status: 'COMPLETED',
      occurred_at: Math.floor(Date.now() / 1000)
    });
    if (noteEl) noteEl.value = '';
    switchScreen('wallet');
    trigger25sBalanceReveal();
    showToast(`✅ Перевод ${formattedAmount} для ${contact.displayName} выполнен`);
  }

  function bindEvents() {
    setupGestures();

    // Переключение валюты UZS / USD
    document.getElementById('btn-currency-toggle')?.addEventListener('click', () => {
      const prevMode = state.currencyMode;
      const curNum = Number(state.payAmountDigits || '0');
      state.currencyMode = prevMode === 'UZS' ? 'USD' : 'UZS';
      if (Number.isFinite(curNum) && curNum > 0) {
        if (prevMode === 'UZS') {
          const cents = Math.max(1, Math.round((curNum / UZS_PER_USD) * 100));
          state.payAmountDigits = String(cents).slice(0, 8);
        } else {
          const uzs = Math.max(100, Math.round((curNum / 100) * UZS_PER_USD));
          state.payAmountDigits = String(uzs).slice(0, 8);
        }
      }
      syncCurrencyUiLabels();
      renderWallet();
      renderPayScreen();
      renderTransactionsScreen();
    });

    // Навигация
    document.querySelectorAll('[data-nav-target]').forEach((btn) => {
      btn.addEventListener('click', () => switchScreen(btn.dataset.navTarget));
    });

    document.querySelectorAll('[data-tab-screen]').forEach((tab) => {
      tab.addEventListener('click', () => switchScreen(tab.dataset.tabScreen));
    });

    document.querySelectorAll('.btn-back-to-wallet').forEach((btn) => {
      btn.addEventListener('click', () => switchScreen('wallet'));
    });

    document.querySelectorAll('.swatch-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectCard(Number(btn.dataset.cardIdx));
      });
    });

    // Кнопка поиска на экране Wallet -> открывает Transactions с фокусом на поиск
    document.getElementById('btn-wallet-search')?.addEventListener('click', () => {
      switchScreen('transactions');
      const wrap = document.getElementById('tx-search-input-wrap');
      wrap?.classList.remove('hidden');
      document.getElementById('tx-filter-search-input')?.focus();
    });

    // Быстрые 3 круглые кнопки на Wallet (↗, QR, ↘)
    document.getElementById('btn-action-deposit')?.addEventListener('click', () => {
      showToast('↗ Входящее пополнение карты готово');
    });
    document.getElementById('btn-action-scan')?.addEventListener('click', () => {
      showToast('⛶ Сканер QR-кода активен');
    });
    document.getElementById('btn-action-withdraw')?.addEventListener('click', () => switchScreen('pay'));
    document.getElementById('btn-view-all-tx')?.addEventListener('click', () => switchScreen('transactions'));

    // Тап по балансу повторно запускает 2.5-секундный показ
    document.getElementById('wallet-balance-amount')?.addEventListener('click', trigger25sBalanceReveal);

    // Pay: смена карты списания
    document.getElementById('btn-pay-select-card')?.addEventListener('click', () => {
      selectCard(state.activeCardIndex + 1);
    });

    // Pay: смена получателя (кнопка Change и иконка получателей в шапке)
    const cycleRecipient = () => {
      if (state.contacts.length === 0) return;
      state.selectedContactIndex = (state.selectedContactIndex + 1) % state.contacts.length;
      renderPayScreen();
    };
    document.getElementById('btn-change-recipient')?.addEventListener('click', cycleRecipient);
    document.getElementById('btn-pay-users-icon')?.addEventListener('click', () => {
      cycleRecipient();
      const contact = state.contacts[state.selectedContactIndex];
      if (contact) showToast(`Получатель: ${contact.displayName}`);
    });

    // Pay: цифровая клавиатура
    document.querySelectorAll('.keypad-btn[data-digit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = btn.dataset.digit;
        if (state.payAmountDigits.length < 8) {
          state.payAmountDigits = (state.payAmountDigits === '0' ? '' : state.payAmountDigits) + d;
          renderPayScreen();
        }
      });
    });

    document.getElementById('btn-keypad-delete')?.addEventListener('click', () => {
      state.payAmountDigits = state.payAmountDigits.slice(0, -1) || '0';
      renderPayScreen();
    });

    document.getElementById('btn-send-payment')?.addEventListener('click', handleSendPayment);

    // Transactions: живой поиск по получателю/сумме/last4
    document.getElementById('btn-toggle-search-tx')?.addEventListener('click', () => {
      const wrap = document.getElementById('tx-search-input-wrap');
      const isHidden = wrap?.classList.toggle('hidden');
      const searchInp = document.getElementById('tx-filter-search-input');
      if (isHidden && searchInp) {
        searchInp.value = '';
        state.txSearchQuery = '';
        renderTransactionsScreen();
      } else {
        searchInp?.focus();
      }
    });

    document.getElementById('tx-filter-search-input')?.addEventListener('input', (e) => {
      state.txSearchQuery = e.target.value || '';
      renderTransactionsScreen();
    });

    // Переключение фильтра по карте: Все -> активная карта -> следующая карта -> ... -> Все
    document.getElementById('btn-tx-filter-card')?.addEventListener('click', () => {
      const active = getActiveCard();
      if (!state.txFilterLast4) {
        state.txFilterLast4 = active.last4;
      } else {
        const nextIdx = (state.activeCardIndex + 1) % state.cards.length;
        if (nextIdx === 0) {
          state.txFilterLast4 = null;
        } else {
          selectCard(nextIdx);
          state.txFilterLast4 = getActiveCard().last4;
        }
      }
      renderTransactionsScreen();
    });

    // AI Assistant + Bottom Sheet Gestures + A2UI Surface Renderer
    const backdropEl = document.getElementById('assistant-modal-backdrop');
    const sheetEl = backdropEl?.querySelector('.assistant-bottom-sheet');

    const openAssistant = () => {
      if (sheetEl) {
        sheetEl.classList.remove('is-dragging');
        sheetEl.style.transform = '';
      }
      if (backdropEl) {
        backdropEl.classList.remove('is-dragging', 'hidden');
        backdropEl.style.backgroundColor = '';
      }
      document.getElementById('assistant-text-input')?.focus();
    };
    const closeAssistant = () => {
      if (sheetEl) {
        sheetEl.classList.remove('is-dragging');
        sheetEl.style.transform = '';
      }
      if (backdropEl) {
        backdropEl.classList.remove('is-dragging');
        backdropEl.style.backgroundColor = '';
        backdropEl.classList.add('hidden');
      }
    };

    if (backdropEl && sheetEl && window.TingeGestures) {
      window.TingeGestures.attachBottomSheetGestures({
        backdropEl,
        sheetEl,
        onDismiss: closeAssistant
      });
    }

    // Закрытие модалки кликом по затемнённому фону или клавишей Escape
    backdropEl?.addEventListener('click', (e) => {
      if (e.target === backdropEl) closeAssistant();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && backdropEl && !backdropEl.classList.contains('hidden')) {
        closeAssistant();
      }
    });

    document.getElementById('btn-open-assistant-dock')?.addEventListener('click', openAssistant);
    document.getElementById('btn-close-assistant')?.addEventListener('click', closeAssistant);

    document.querySelectorAll('.cmd-pill-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const inp = document.getElementById('assistant-text-input');
        if (inp) {
          inp.value = chip.dataset.preset || '';
          inp.focus();
        }
      });
    });

    const handleA2UiUserAction = async (clientEvent, buttonEl) => {
      const area = document.getElementById('assistant-response-area');
      if (!clientEvent || !clientEvent.userAction) return;

      const userAction = clientEvent.userAction;
      if (userAction.name === 'select_contact') {
        const active = getActiveCard();
        userAction.context.source_card_id = active.id;
        if (lastCommandText) {
          userAction.context.raw_command_ru = lastCommandText;
        }
      }

      if (buttonEl) buttonEl.disabled = true;

      try {
        const res = await fetch('/api/a2ui/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userAction })
        });
        const data = await res.json();
        if (!res.ok) {
          if (buttonEl) buttonEl.disabled = false;
          showToast(data.error || 'Ошибка выполнения действия A2UI');
          return;
        }

        if (userAction.name === 'feedback_up' || userAction.name === 'feedback_down') {
          if (buttonEl) buttonEl.classList.add('active');
          showToast('Спасибо за оценку!');
          return;
        }

        if (Array.isArray(data.a2ui_messages) && a2uiStore && window.TingeA2UI && area) {
          a2uiStore.applyMessages(data.a2ui_messages);
          window.TingeA2UI.renderSurface(
            a2uiStore,
            userAction.surfaceId || 'assistant_proposal',
            area,
            handleA2UiUserAction
          );
        }

        if (data.kind === 'EXECUTED') {
          await syncServerState();
          renderWallet();
          closeAssistant();
          trigger25sBalanceReveal();
          showToast('✅ Команда исполнена в защищённом ядре ArgonCore');
        } else if (data.kind === 'BILL_SCHEDULE_SAVED') {
          await syncServerState();
          showToast('✅ Напоминание об автоплатеже сохранено');
        } else if (data.kind === 'CANCELLED') {
          showToast('Платёж отменён');
        }
      } catch (_err) {
        if (buttonEl) buttonEl.disabled = false;
        showToast('Ошибка связи с сервером ArgonCore');
      }
    };

    let executeCmdInFlight = false;
    const executeAssistantCommand = async () => {
      if (executeCmdInFlight) return;
      const inp = document.getElementById('assistant-text-input');
      const area = document.getElementById('assistant-response-area');
      const execBtn = document.getElementById('btn-execute-cmd');
      const active = getActiveCard();
      if (!inp || !area) return;

      const cmdText = inp.value.trim();
      if (!cmdText) return;
      lastCommandText = cmdText;

      executeCmdInFlight = true;
      if (execBtn) execBtn.disabled = true;
      area.classList.remove('hidden');
      area.textContent = 'Обработка команды...';

      try {
        if (state.isOnline) {
          try {
            const res = await fetch('/api/command', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                source_card_id: active.id,
                command_ru: cmdText
              })
            });
            const data = await res.json();
            if (res.ok && Array.isArray(data.a2ui_messages) && a2uiStore && window.TingeA2UI) {
              a2uiStore.deleteSurface('assistant_proposal');
              a2uiStore.applyMessages(data.a2ui_messages);
              window.TingeA2UI.renderSurface(
                a2uiStore,
                'assistant_proposal',
                area,
                handleA2UiUserAction
              );
            } else {
              const textWrap = document.createElement('div');
              textWrap.textContent = data.summary_ru || data.error || '';
              area.replaceChildren(textWrap);
            }
          } catch (_e) {
            if (a2uiStore && window.TingeA2UI) {
              a2uiStore.deleteSurface('assistant_proposal');
              a2uiStore.applyMessages(
                window.TingeA2UI.buildOfflineProposalMessages('assistant_proposal', cmdText)
              );
              window.TingeA2UI.renderSurface(
                a2uiStore,
                'assistant_proposal',
                area,
                handleA2UiUserAction
              );
            } else {
              area.textContent = `Команда «${cmdText}» выполнена локально`;
            }
          }
        } else if (a2uiStore && window.TingeA2UI) {
          a2uiStore.deleteSurface('assistant_proposal');
          a2uiStore.applyMessages(
            window.TingeA2UI.buildOfflineProposalMessages('assistant_proposal', cmdText)
          );
          window.TingeA2UI.renderSurface(
            a2uiStore,
            'assistant_proposal',
            area,
            handleA2UiUserAction
          );
        } else {
          area.textContent = `Команда «${cmdText}» проверена и принята`;
        }
      } finally {
        executeCmdInFlight = false;
        if (execBtn) execBtn.disabled = false;
      }
    };

    document.getElementById('btn-execute-cmd')?.addEventListener('click', executeAssistantCommand);
    document.getElementById('assistant-text-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        executeAssistantCommand();
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    syncCurrencyUiLabels();
    updatePrivacyAndDemoIndicators();
    syncServerState();
    selectCard(0);
  });
})();
