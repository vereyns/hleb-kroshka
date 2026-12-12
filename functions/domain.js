const {createHash} = require('node:crypto');

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function rubAmount(minor) {
  if (!Number.isSafeInteger(minor) || minor <= 0) throw new RangeError('Invalid amount');
  return (BigInt(minor) / 100n).toString() + '.' + String(minor % 100).padStart(2, '0');
}

function matchesAmount(amount, minor) {
  return amount?.currency === 'RUB' && amount.value === rubAmount(minor);
}

function nextStatuses(order) {
  switch (order.status) {
    case 'new': return ['accepted', 'cancelled'];
    case 'accepted': return ['preparing', 'cancelled'];
    case 'preparing': return ['ready', 'cancelled'];
    case 'ready': return [order.method === 'delivery' ? 'delivering' : 'completed', 'cancelled'];
    case 'delivering': return ['completed'];
    default: return [];
  }
}

function businessDay(date) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}

module.exports = {digest, rubAmount, matchesAmount, nextStatuses, businessDay};
