const {test} = require('node:test');
const assert = require('node:assert/strict');
const {rubAmount, matchesAmount, nextStatuses, businessDay} = require('../domain');
const {checkPayment, checkRefund} = require('../yookassa');

test('converts exact minor units to RUB and rejects other currencies', () => {
  assert.equal(rubAmount(12505), '125.05');
  assert.equal(rubAmount(1), '0.01');
  assert.throws(() => rubAmount(1.02), RangeError);
  assert.equal(matchesAmount({value: '1.00', currency: 'USD'}, 100), false);
});

test('rejects spoofed provider responses for another order, amount or payment', () => {
  const order = {total: 1300};
  const amount = {value: '13.00', currency: 'RUB'};
  const payment = {id: 'payment', metadata: {order_id: 'our-order'}, status: 'succeeded', paid: true, amount};
  assert.equal(checkPayment(payment, 'our-order', order, 'payment'), payment);
  assert.throws(() => checkPayment(payment, 'other-order', order, 'payment'));
  assert.throws(() => checkPayment({...payment, paid: false}, 'our-order', order, 'payment'));
  assert.throws(() => checkPayment({...payment, amount: {...amount, value: '12.99'}}, 'our-order', order, 'payment'));
  const refund = {id: 'refund', payment_id: 'payment', amount, status: 'succeeded'};
  assert.equal(checkRefund(refund, 'refund', order, 'payment'), refund);
  assert.throws(() => checkRefund({...refund, payment_id: 'other'}, 'refund', order, 'payment'));
});

test('delivery requires courier handoff and reports use Moscow dates', () => {
  assert.deepEqual(nextStatuses({status: 'ready', method: 'delivery'}), ['delivering', 'cancelled']);
  assert.deepEqual(nextStatuses({status: 'ready', method: 'pickup'}), ['completed', 'cancelled']);
  assert.deepEqual(nextStatuses({status: 'cancelled'}), []);
  assert.equal(businessDay(new Date('2026-12-11T21:15:00Z')), '2026-12-12');
});
