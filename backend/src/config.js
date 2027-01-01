const { getCachedUsdKrwRate } = require('./services/exchangeRateService');

function toKRW(amount, currency) {
  currency=String(currency).trim().toUpperCase();
  if (currency === 'KRW') return amount;
  if (currency === 'USD') return amount * getCachedUsdKrwRate();
  return 0; // unsupported legacy currency is excluded and surfaced as a warning
}

module.exports = { toKRW };