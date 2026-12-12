const {onCall, onRequest, HttpsError} = require('firebase-functions/v2/https');
const {defineSecret, defineString} = require('firebase-functions/params');
const {getFirestore, FieldValue} = require('firebase-admin/firestore');
const {fail, requireAuth, requireDirector, identifier} = require('./access');
const {digest} = require('./domain');
const {providerClient, providerId, checkPayment, checkRefund} = require('./yookassa');

const shopId = defineString('YOOKASSA_SHOP_ID', {default: ''});
const returnUrl = defineString('YOOKASSA_RETURN_URL', {default: ''});
const secret = defineSecret('YOOKASSA_SECRET_KEY');
const options = {secrets: [secret]};
const db = getFirestore();
const maxRetryAge = 23 * 60 * 60 * 1000;

function gateway() {
  const destination = returnUrl.value();
  if (!shopId.value() || !URL.canParse(destination) || new URL(destination).protocol !== 'https:' ||
      !process.env.YOOKASSA_SECRET_KEY) {
    fail('failed-precondition', 'ЮKassa не настроена.');
  }
  return providerClient({shopId: shopId.value(), secret: secret.value()});
}

function orderRef(orderId) {
  return db.collection('orders').doc(identifier(orderId));
}

function operation(ref) {
  return db.collection('paymentOperations').doc(ref.id);
}

function providerRef(kind, id) {
  return db.collection('providerRefs').doc(kind + '_' + id);
}

function getOrder(snap, auth, directorAllowed = false) {
  if (!snap.exists) fail('not-found', 'Заказ не найден.');
  const order = snap.data();
  if (order.uid !== auth.uid && !(directorAllowed && auth.token.role === 'director')) {
    fail('permission-denied', 'Нет доступа к заказу.');
  }
  if (order.payment !== 'online' || order.currency !== 'RUB') fail('failed-precondition', 'Заказ не оплачивается онлайн.');
  return order;
}

async function applyPayment(ref, remote, requireBound = false) {
  const op = operation(ref);
  return db.runTransaction(async (tx) => {
    const [orderSnap, operationSnap] = await tx.getAll(ref, op);
    const order = orderSnap.data();
    const recorded = operationSnap.data();
    if (!order || !recorded?.paymentStarted || (requireBound && recorded.paymentId !== remote.id)) {
      fail('failed-precondition', 'Не найдено соответствие платежа.');
    }
    checkPayment(remote, ref.id, order, recorded.paymentId);
    if (!recorded.paymentId) {
      tx.set(op, {paymentId: remote.id}, {merge: true});
      tx.create(providerRef('payment', remote.id), {order: ref.id});
    }
    if (order.paymentStatus !== 'pending') return order.paymentStatus;
    const state = {pending: 'pending', succeeded: 'paid', canceled: 'void'}[remote.status];
    if (state !== order.paymentStatus) tx.update(ref, {paymentStatus: state, updatedAt: FieldValue.serverTimestamp()});
    return state;
  });
}

async function applyRefund(ref, remote, sequence, requireBound = false) {
  const op = operation(ref);
  return db.runTransaction(async (tx) => {
    const [orderSnap, operationSnap] = await tx.getAll(ref, op);
    const order = orderSnap.data();
    const recorded = operationSnap.data();
    if (!order || !recorded?.refundStarted || recorded.refundSequence !== sequence ||
        (requireBound && recorded.refundId !== remote.id)) return order?.paymentStatus;
    checkRefund(remote, recorded.refundId, order, recorded.paymentId);
    if (!recorded.refundId) {
      tx.set(op, {refundId: remote.id}, {merge: true});
      tx.create(providerRef('refund', remote.id), {order: ref.id, sequence});
    }
    if (order.paymentStatus !== 'refund_pending') return order.paymentStatus;
    if (remote.status === 'pending') return order.paymentStatus;
    const state = remote.status === 'succeeded' ? 'refunded' : 'paid';
    tx.update(ref, {paymentStatus: state, updatedAt: FieldValue.serverTimestamp()});
    if (state === 'refunded' && order.salesDay) {
      tx.set(db.doc('branches/' + order.branch + '/sales/' + order.salesDay), {
        refunded: FieldValue.increment(order.total),
      }, {merge: true});
    }
    return state;
  });
}

async function guarded(work) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    if (error.message?.startsWith('YooKassa ')) console.error(error.message);
    else console.error('Payment operation failed', error.code || error.name);
    fail('unavailable', 'Не удалось сверить платёж. Повторите проверку позже.');
  }
}

exports.startPayment = onCall(options, async (request) => {
  const auth = requireAuth(request);
  const ref = orderRef(request.data?.order);
  const op = operation(ref);
  return guarded(async () => {
    const {order, recorded, provider} = await db.runTransaction(async (tx) => {
      const [snap, existing] = await tx.getAll(ref, op);
      const order = getOrder(snap, auth);
      if (order.status !== 'new' || !['due', 'pending'].includes(order.paymentStatus)) {
        return {order, recorded: null};
      }
      const provider = gateway();
      const recorded = existing.data() || {};
      if (!recorded.paymentStarted) {
        recorded.paymentStarted = Date.now();
        tx.set(op, {paymentStarted: recorded.paymentStarted}, {merge: true});
        tx.update(ref, {paymentStatus: 'pending', updatedAt: FieldValue.serverTimestamp()});
      }
      return {order, recorded, provider};
    });
    if (!recorded) return {status: order.paymentStatus};
    if (!recorded.paymentId && Date.now() - recorded.paymentStarted > maxRetryAge) {
      fail('failed-precondition', 'Платёж требует ручной сверки. Новый платёж не создан.');
    }
    const remote = recorded.paymentId ? await provider.payment(recorded.paymentId) :
      await provider.createPayment({id: ref.id, total: order.total, returnUrl: returnUrl.value(), key: ref.id});
    const status = await applyPayment(ref, remote);
    const url = remote.confirmation?.confirmation_url;
    return status === 'pending' && typeof url === 'string' && URL.canParse(url) && new URL(url).protocol === 'https:'
      ? {status, url} : {status};
  });
});

exports.syncPayment = onCall(options, async (request) => {
  const auth = requireAuth(request);
  const ref = orderRef(request.data?.order);
  return guarded(async () => {
    const [snap, opSnap] = await db.getAll(ref, operation(ref));
    const order = getOrder(snap, auth, true);
    const recorded = opSnap.data();
    if (order.paymentStatus === 'refund_pending' && recorded?.refundId) {
      const refund = await gateway().refund(recorded.refundId);
      return {status: await applyRefund(ref, refund, recorded.refundSequence, true)};
    }
    if (order.paymentStatus === 'pending' && recorded?.paymentId) {
      return {status: await applyPayment(ref, await gateway().payment(recorded.paymentId), true)};
    }
    return {status: order.paymentStatus};
  });
});

exports.refundPayment = onCall(options, async (request) => {
  const auth = requireDirector(request);
  const ref = orderRef(request.data?.order);
  const op = operation(ref);
  const requestId = identifier(request.data?.requestId);
  return guarded(async () => {
    const {order, recorded, provider} = await db.runTransaction(async (tx) => {
      const [snap, operationSnap] = await tx.getAll(ref, op);
      const order = getOrder(snap, auth, true);
      const recorded = operationSnap.data();
      if (order.paymentStatus === 'refunded' || (order.paymentStatus === 'paid' && recorded?.refundRequest === requestId)) {
        return {order, recorded: null};
      }
      if (order.status === 'delivering') fail('failed-precondition', 'Завершите доставку перед возвратом.');
      if (!recorded?.paymentId || !['paid', 'refund_pending'].includes(order.paymentStatus)) {
        fail('failed-precondition', 'Нет подтверждённого платежа для возврата.');
      }
      const provider = gateway();
      if (order.paymentStatus === 'paid') {
        Object.assign(recorded, {
          refundStarted: Date.now(), refundSequence: (recorded.refundSequence || 0) + 1,
          refundId: null, refundRequest: requestId,
        });
        tx.set(op, recorded);
        tx.update(ref, {paymentStatus: 'refund_pending', updatedAt: FieldValue.serverTimestamp()});
      }
      return {order, recorded, provider};
    });
    if (!recorded) return {status: order.paymentStatus};
    if (!recorded.refundId && Date.now() - recorded.refundStarted > maxRetryAge) {
      fail('failed-precondition', 'Возврат требует ручной сверки.');
    }
    const payment = checkPayment(await provider.payment(recorded.paymentId), ref.id, order, recorded.paymentId);
    if (payment.status !== 'succeeded') fail('failed-precondition', 'Платёж ещё не подтверждён.');
    const remote = recorded.refundId ? await provider.refund(recorded.refundId) :
      await provider.createRefund({paymentId: recorded.paymentId, total: order.total,
        key: digest([ref.id, 'refund', recorded.refundSequence])});
    return {status: await applyRefund(ref, remote, recorded.refundSequence)};
  });
});

exports.yookassaWebhook = onRequest(options, async (request, response) => {
  if (request.method !== 'POST') return response.sendStatus(405);
  const {event, object} = request.body || {};
  const kinds = {'payment.succeeded': 'payment', 'payment.canceled': 'payment', 'refund.succeeded': 'refund'};
  const kind = Object.hasOwn(kinds, event) ? kinds[event] : null;
  if (!kind || !providerId(object?.id)) return response.sendStatus(400);
  try {
    const mapped = await providerRef(kind, object.id).get();
    if (!mapped.exists) return response.sendStatus(200);
    const ref = orderRef(mapped.get('order'));
    const provider = gateway();
    // The notification only selects the resource. All money and status fields come from the API.
    if (kind === 'payment') await applyPayment(ref, await provider.payment(object.id), true);
    else await applyRefund(ref, await provider.refund(object.id), mapped.get('sequence'), true);
    return response.sendStatus(200);
  } catch (error) {
    console.error('YooKassa reconciliation failed', error.code || error.name);
    return response.sendStatus(503);
  }
});
