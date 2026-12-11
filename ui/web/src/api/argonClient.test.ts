import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanIssuerLabel,
  getInitials,
  mapArgonBankId,
  mapArgonCardToWalletCard,
  mapArgonContactToRecipient,
  mapArgonNetwork,
  mapArgonTxToWalletTx,
  resolveNativeRequestTimeoutMs,
  tiyinToUzs,
  uzsToTiyin,
} from './argonClient.ts';

test('tiyinToUzs and uzsToTiyin convert accurately', () => {
  assert.equal(tiyinToUzs(845_000_000), 8_450_000);
  assert.equal(tiyinToUzs(50_000), 500);
  assert.equal(uzsToTiyin(500_000), 50_000_000);
});

test('mapArgonBankId and mapArgonNetwork resolve Uzbek banks and networks', () => {
  assert.equal(mapArgonBankId('Uzum Bank (TEST_DATA)', 'Visa'), 'uzum');
  assert.equal(mapArgonBankId('Kapitalbank (TEST_DATA)', 'Visa'), 'avo');
  assert.equal(mapArgonBankId('Monix (TEST_DATA)', 'Visa'), 'monix');
  assert.equal(mapArgonBankId('TBC Bank (TEST_DATA)', 'Humo'), 'tbc');
  assert.equal(mapArgonBankId('Tez Bank (TEST_DATA)', 'Visa'), 'tez');
  assert.equal(mapArgonBankId(null, 'Humo'), 'humo');
  assert.equal(mapArgonBankId(null, 'Uzcard'), 'uzcard');
  assert.equal(mapArgonNetwork('Mastercard'), 'mastercard');
  assert.equal(mapArgonNetwork('Humo'), 'humo');
});

test('cleanIssuerLabel strips TEST_DATA marker', () => {
  assert.equal(cleanIssuerLabel('Uzum Bank (TEST_DATA)', 'uzum'), 'Uzum Bank');
  assert.equal(cleanIssuerLabel(null, 'monix'), 'MONIX');
});

test('mapArgonCardToWalletCard and mapArgonContactToRecipient map DTOs', () => {
  const walletCard = mapArgonCardToWalletCard({
    id: 'c1',
    pan_masked: '4187 80•• •••• 4911',
    card_last4: '4911',
    network: 'Visa',
    issuer_name: 'Uzum Bank (TEST_DATA)',
    balance_tiyin: 845_000_000,
    is_default: true,
  });
  assert.equal(walletCard.bankId, 'uzum');
  assert.equal(walletCard.balanceUzs, 8_450_000);
  assert.equal(walletCard.label, 'Uzum Bank');
  assert.equal(walletCard.isDefault, true);

  const recipient = mapArgonContactToRecipient({
    id: 'ct1',
    display_name: 'Eva Novak',
    card_pan_masked: '9860 35•• •••• 0009',
    card_token: 'tok_eva',
    network: 'Humo',
    aliases_ru: ['ева'],
  });
  assert.equal(recipient.initials, 'EN');
  assert.equal(recipient.network, 'humo');
  assert.equal(getInitials('Папа'), 'ПА');
});

test('mapArgonTxToWalletTx classifies Сегодня, Вчера, Ранее and sign', () => {
  const cards = [
    mapArgonCardToWalletCard({
      id: 'c-uzum',
      pan_masked: '4187 80•• •••• 4911',
      card_last4: '4911',
      network: 'Visa',
      issuer_name: 'Uzum Bank (TEST_DATA)',
      balance_tiyin: 845_000_000,
      is_default: true,
    }),
  ];
  const nowSec = 1_765_400_000;
  const txToday = mapArgonTxToWalletTx(
    {
      id: 'tx-1',
      card_last4: '4911',
      direction: 'INFLOW',
      amount_tiyin: 75_000_000,
      currency: 'UZS',
      category: 'TRANSFER',
      merchant_or_recipient: 'Matteo Ricci',
      status: 'COMPLETED',
      occurred_at: nowSec - 60,
    },
    cards,
    nowSec,
  );
  assert.equal(txToday.group, 'Сегодня');
  assert.equal(txToday.amountUzs, 750_000);
  assert.equal(txToday.status, 'Получено');

  const txEarlier = mapArgonTxToWalletTx(
    {
      id: 'tx-2',
      card_last4: '4911',
      direction: 'OUTFLOW',
      amount_tiyin: 25_000_000,
      currency: 'UZS',
      category: 'GROCERIES',
      merchant_or_recipient: 'Korzinka',
      status: 'COMPLETED',
      occurred_at: nowSec - 86_400 * 3,
    },
    cards,
    nowSec,
  );
  assert.equal(txEarlier.group, 'Ранее');
  assert.equal(txEarlier.amountUzs, -250_000);
  assert.equal(txEarlier.brand, 'korzinka');
});

test('resolveNativeRequestTimeoutMs grants extended window for camera/model ops', () => {
  assert.equal(resolveNativeRequestTimeoutMs('/api/qr/scan'), 120_000);
  assert.equal(resolveNativeRequestTimeoutMs('/api/ocr/scan'), 120_000);
  assert.equal(resolveNativeRequestTimeoutMs('/api/models/test'), 120_000);
  assert.equal(resolveNativeRequestTimeoutMs('/api/ai/load'), 120_000);
  assert.equal(resolveNativeRequestTimeoutMs('/api/state'), 35_000);
});
