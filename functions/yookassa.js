const {rubAmount, matchesAmount} = require('./domain');

function providerClient({shopId, secret, transport = fetch}) {
  const authorization = 'Basic ' + Buffer.from(shopId + ':' + secret).toString('base64');
  async function send(path, body, key) {
    const headers = {Authorization: authorization, Accept: 'application/json'};
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers['Idempotence-Key'] = key;
    }
    const response = await transport('https://api.yookassa.ru/v3/' + path, {
      method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('YooKassa HTTP ' + response.status);
    return response.json();
  }
  return {
    createPayment: ({id, total, returnUrl, key}) => send('payments', {
      amount: {value: rubAmount(total), currency: 'RUB'},
      capture: true,
      confirmation: {type: 'redirect', return_url: returnUrl},
      description: 'Хлеб & Крошка, заказ ' + id.slice(0, 12),
      metadata: {order_id: id},
    }, key),
    payment: (id) => send('payments/' + encodeURIComponent(id)),
    createRefund: ({paymentId, total, key}) => send('refunds', {
      payment_id: paymentId, amount: {value: rubAmount(total), currency: 'RUB'},
    }, key),
    refund: (id) => send('refunds/' + encodeURIComponent(id)),
  };
}

function providerId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
}

function checkPayment(remote, orderId, order, knownId) {
  if (!providerId(remote?.id) || (knownId && remote.id !== knownId) ||
      remote.metadata?.order_id !== orderId || !matchesAmount(remote.amount, order.total) ||
      (remote.status === 'succeeded' && remote.paid !== true) ||
      !['pending', 'succeeded', 'canceled'].includes(remote.status)) {
    throw new Error('YooKassa payment does not match the order');
  }
  return remote;
}

function checkRefund(remote, id, order, paymentId) {
  if (!providerId(remote?.id) || (id && remote.id !== id) || remote.payment_id !== paymentId ||
      !matchesAmount(remote.amount, order.total) || !['pending', 'succeeded', 'canceled'].includes(remote.status)) {
    throw new Error('YooKassa refund does not match the payment');
  }
  return remote;
}

module.exports = {providerClient, providerId, checkPayment, checkRefund};
