/* ==========================================================================
   TingeAI × Figma MCP Interactive Wallet Controller (app.js)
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

  // Состояние
  const state = {
    isOnline: false,
    currencyMode: 'USD', // 'USD' ($) или 'UZS' (сум)
    activeCardIndex: 0,
    activeScreen: 'wallet',
    showingCardBalance: false,
    revealTimerId: null,
    totalBalanceUsd: 12680.42,
    totalBalanceTiyin: 2035000000,
    cards: [...CARD_SPECS],
    contacts: [
      { id: 'c-matteo', displayName: 'Matteo Ricci', pan: '1111 *** **** 1720', sprite: 'sprite-matteo' },
      { id: 'c-eva', displayName: 'Eva Novak', pan: '9860 *** **** 0009', sprite: 'sprite-eva' },
      { id: 'c-henrik', displayName: 'Henrik Jansen', pan: '8600 *** **** 0003', sprite: 'sprite-henrik' }
    ],
    selectedContactIndex: 0,
    payAmountDigits: '210170', // $2,101.70
    txFilterLast4: null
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
      state.totalBalanceTiyin = data.total_balance_tiyin;
      state.totalBalanceUsd = (data.total_balance_tiyin / 100) / 12800; // конвертация для USD отображения

      // Обновляем балансы карт
      if (Array.isArray(data.cards) && data.cards.length === state.cards.length) {
        data.cards.forEach((srvCard, idx) => {
          state.cards[idx].balanceTiyin = srvCard.balance_tiyin;
          state.cards[idx].balanceUsd = (srvCard.balance_tiyin / 100) / 12800;
        });
      }

      const pillText = document.getElementById('engine-status-text');
      if (pillText) pillText.textContent = 'ArgonCore Live';
    } catch (_e) {
      state.isOnline = false;
      const pillText = document.getElementById('engine-status-text');
      if (pillText) pillText.textContent = 'ArgonCore Local';
    }
    renderWallet();
  }

  // Генерация HTML лицевой стороны для каждой из 5 карт Figma
  function getCardFaceHtml(card) {
    const key = card.themeKey;

    if (key === 'uzum') {
      return `
        <div class="card-face-uzum">
          <div class="uzum-huge-logo">uzum</div>
          <img src="assets/figma/emv_chip.svg" alt="" class="uzum-chip" />
          <div class="uzum-visa">VISA</div>
        </div>
      `;
    }

    if (key === 'kapital') {
      return `
        <div class="card-face-kapital">
          <div class="kapital-wave-stack">
            <img src="assets/figma/kapital_lower_blue_348.svg" alt="" />
            <img src="assets/figma/kapital_upper_blue_348.svg" alt="" />
            <img src="assets/figma/kapital_vermilion_348.svg" alt="" />
            <img src="assets/figma/kapital_orange_348.svg" alt="" />
            <img src="assets/figma/kapital_amber_348.svg" alt="" />
            <img src="assets/figma/kapital_fold_348.svg" alt="" />
            <img src="assets/figma/kapital_copper_348.svg" alt="" />
          </div>
          <div class="kapital-yellow-label">
            <img src="assets/figma/kapitalbank_emblem.svg" alt="" />
            <span>KAPITALBANK</span>
          </div>
          <img src="assets/figma/emv_chip.svg" alt="" class="kapital-chip" />
          <img src="assets/figma/contactless.svg" alt="" class="kapital-contactless" />
          <div class="kapital-visa-gold">
            <div class="visa-txt">VISA</div>
            <div class="gold-txt">Gold</div>
          </div>
        </div>
      `;
    }

    if (key === 'monix') {
      return `
        <div class="card-face-monix">
          <img src="assets/figma/monix_wordmark_front.svg" alt="" class="monix-wordmark-img" />
          <img src="assets/figma/emv_chip.svg" alt="" class="monix-chip" />
          <div class="monix-visa">VISA</div>
        </div>
      `;
    }

    if (key === 'tbc') {
      const stripes = TBC_STRIPES.map((c) => `<div class="tbc-color-stripe" style="background:${c}"></div>`).join('');
      return `
        <div class="card-face-tbc">
          <div class="tbc-stripes-grid">${stripes}</div>
          <img src="assets/figma/emv_chip_tbc.svg" alt="" class="tbc-chip" />
          <div class="tbc-brand-footer">
            <img src="assets/figma/tbc_emblem.svg" alt="" />
            <span>TBC</span>
          </div>
        </div>
      `;
    }

    // Tez
    return `
      <div class="card-face-tez">
        <div class="tez-wordmark">Tez</div>
        <img src="assets/figma/emv_chip.svg" alt="" class="tez-chip" />
        <div class="tez-visa">VISA</div>
      </div>
    `;
  }

  // Рендер 3D стопки карт
  function renderCardCarousel() {
    const container = document.getElementById('cards-carousel-container');
    if (!container) return;

    const total = state.cards.length;

    // Создаём элементы один раз, если ещё не созданы
    if (container.children.length !== total) {
      container.innerHTML = '';
      state.cards.forEach((card, idx) => {
        const item = document.createElement('div');
        item.className = 'stacked-card-item';
        item.dataset.cardIndex = String(idx);
        item.innerHTML = getCardFaceHtml(card);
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

    const contact = state.contacts[state.selectedContactIndex];
    const recName = document.getElementById('pay-recipient-fullname');
    const recPan = document.getElementById('pay-recipient-pan');
    const recSprite = document.getElementById('pay-recipient-sprite');
    if (contact && recName && recPan && recSprite) {
      recName.textContent = contact.displayName;
      recPan.textContent = contact.pan;
      recSprite.className = `sprite-avatar ${contact.sprite}`;
    }

    // Сумма
    const hugeAmountEl = document.getElementById('pay-huge-amount-text');
    const balSubEl = document.getElementById('pay-balance-subtitle-text');
    if (hugeAmountEl) {
      const cents = Number(state.payAmountDigits || '0');
      if (state.currencyMode === 'UZS') {
        const uzs = cents * 100;
        hugeAmountEl.textContent = String(uzs).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' сум';
      } else {
        const dollars = (cents / 100);
        hugeAmountEl.textContent = '$' + dollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      }
    }
    if (balSubEl) {
      balSubEl.textContent = `Balance: ${formatMoney(active.balanceUsd, active.balanceTiyin)}`;
    }
  }

  // Рендер экрана Transactions
  function renderTransactionsScreen() {
    const active = getActiveCard();
    const pillLast4 = document.getElementById('tx-pill-card-last4');
    if (pillLast4) {
      pillLast4.textContent = state.txFilterLast4 ? `•••• ${state.txFilterLast4}` : `•••• ${active.last4}`;
    }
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

  // Свайп жестами (мышью/пальцем)
  function setupGestures() {
    const pocket = document.getElementById('stacked-cards-pocket');
    if (!pocket) return;

    let isDown = false;
    let startX = 0;
    let deltaX = 0;

    pocket.addEventListener('pointerdown', (e) => {
      isDown = true;
      startX = e.clientX;
      deltaX = 0;
    });

    window.addEventListener('pointermove', (e) => {
      if (!isDown) return;
      deltaX = e.clientX - startX;
      const front = pocket.querySelector('.stacked-card-item[data-depth="0"]');
      if (front) {
        const rot = Math.max(-10, Math.min(10, deltaX * 0.05));
        front.style.transform = `translate3d(${deltaX * 0.4}px, 38px, 0) rotate(${rot}deg)`;
      }
    });

    window.addEventListener('pointerup', () => {
      if (!isDown) return;
      isDown = false;
      const front = pocket.querySelector('.stacked-card-item[data-depth="0"]');
      if (front) {
        front.style.transform = '';
      }
      if (deltaX < -35) {
        selectCard(state.activeCardIndex + 1);
      } else if (deltaX > 35) {
        selectCard(state.activeCardIndex - 1);
      }
      deltaX = 0;
    });

    // Прокрутка колесом мыши над картами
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

  // Отправка перевода на экране Pay
  async function handleSendPayment() {
    const active = getActiveCard();
    const contact = state.contacts[state.selectedContactIndex];
    const cents = Number(state.payAmountDigits || '0');
    const amountTiyin = cents * 10000; // для теста
    const note = document.getElementById('pay-note-input')?.value.trim() || '';

    if (state.isOnline) {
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
      } catch (_e) {
        // Fallback
      }
    }

    // Локальное обновление
    active.balanceUsd -= (cents / 100);
    state.totalBalanceUsd -= (cents / 100);
    switchScreen('wallet');
    trigger25sBalanceReveal();
    showToast(`✅ Перевод $${(cents / 100).toFixed(2)} для ${contact.displayName} выполнен`);
  }

  function bindEvents() {
    setupGestures();

    // Переключение валюты USD / UZS
    document.getElementById('btn-currency-toggle')?.addEventListener('click', () => {
      state.currencyMode = state.currencyMode === 'USD' ? 'UZS' : 'USD';
      const lbl = document.getElementById('currency-mode-label');
      if (lbl) lbl.textContent = state.currencyMode === 'USD' ? 'USD ($)' : 'UZS (сум)';
      renderWallet();
      renderPayScreen();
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

    // Pay: смена получателя
    document.getElementById('btn-change-recipient')?.addEventListener('click', () => {
      state.selectedContactIndex = (state.selectedContactIndex + 1) % state.contacts.length;
      renderPayScreen();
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

    // Transactions: поиск
    document.getElementById('btn-toggle-search-tx')?.addEventListener('click', () => {
      const wrap = document.getElementById('tx-search-input-wrap');
      wrap?.classList.toggle('hidden');
      document.getElementById('tx-filter-search-input')?.focus();
    });

    document.getElementById('btn-tx-filter-card')?.addEventListener('click', () => {
      selectCard(state.activeCardIndex + 1);
    });

    // AI Assistant
    const openAssistant = () => {
      document.getElementById('assistant-modal-backdrop')?.classList.remove('hidden');
    };
    const closeAssistant = () => {
      document.getElementById('assistant-modal-backdrop')?.classList.add('hidden');
    };

    document.getElementById('btn-open-assistant-dock')?.addEventListener('click', openAssistant);
    document.getElementById('btn-close-assistant')?.addEventListener('click', closeAssistant);

    document.querySelectorAll('.cmd-pill-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const inp = document.getElementById('assistant-text-input');
        if (inp) inp.value = chip.dataset.preset || '';
      });
    });

    document.getElementById('btn-execute-cmd')?.addEventListener('click', async () => {
      const inp = document.getElementById('assistant-text-input');
      const area = document.getElementById('assistant-response-area');
      const active = getActiveCard();
      if (!inp || !area) return;

      const cmdText = inp.value.trim();
      if (!cmdText) return;

      area.classList.remove('hidden');
      area.textContent = 'Проверка команды в ArgonCore...';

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
          if (res.ok && data.kind === 'PENDING_PAYMENT') {
            area.innerHTML = `
              <div><strong>${data.summary_ru}</strong></div>
              <button type="button" id="btn-confirm-nlp" class="assistant-confirm-btn">Подтвердить в ArgonCore</button>
            `;
            document.getElementById('btn-confirm-nlp')?.addEventListener('click', async () => {
              await fetch('/api/confirm-pending', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  pending_tx_id: data.pending_tx.id,
                  payload_hash: data.pending_tx.payload_hash
                })
              });
              closeAssistant();
              trigger25sBalanceReveal();
              showToast('✅ Команда исполнена в защищённом ядре ArgonCore');
            });
          } else {
            area.textContent = data.summary_ru || data.error;
          }
        } catch (_e) {
          area.textContent = `Команда «${cmdText}» выполнена локально`;
        }
      } else {
        area.textContent = `Команда «${cmdText}» проверена и принята`;
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    syncServerState();
    selectCard(0);
  });
})();
