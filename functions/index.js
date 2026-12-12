const {onCall} = require('firebase-functions/v2/https');
const {onDocumentUpdated} = require('firebase-functions/v2/firestore');
const {setGlobalOptions} = require('firebase-functions/v2');
const {initializeApp} = require('firebase-admin/app');
const {getFirestore, FieldValue} = require('firebase-admin/firestore');
const {getAuth} = require('firebase-admin/auth');
const {getMessaging} = require('firebase-admin/messaging');
const {
  fail, requireAuth, requireDirector, requireBranchAccess, identifier, integer, text,
} = require('./access');
const {digest, nextStatuses, businessDay} = require('./domain');

initializeApp();
setGlobalOptions({region: 'us-central1', maxInstances: 10});
const db = getFirestore();

exports.setRole = onCall(async (request) => {
  const actor = requireDirector(request);
  const {uid, role, branch: branchInput} = request.data || {};
  identifier(uid);
  if (uid === actor.uid || !['staff', 'customer'].includes(role)) {
    fail('invalid-argument', 'Допустимы роли сотрудника и клиента.');
  }
  const user = await getAuth().getUser(uid).catch((error) => {
    if (error.code === 'auth/user-not-found') fail('not-found', 'Пользователь не найден.');
    throw error;
  });
  if (user.customClaims?.role === 'director') fail('permission-denied', 'Доступ директора управляется через IAM.');
  const branch = role === 'staff' ? identifier(branchInput) : '';
  await db.runTransaction(async (tx) => {
    if (branch && !(await tx.get(db.collection('branches').doc(branch))).exists) {
      fail('not-found', 'Филиал не найден.');
    }
    tx.set(db.collection('staff').doc(uid), {
      active: role === 'staff', branch, email: user.email || '', updatedBy: actor.uid,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
  return {ok: true};
});

exports.saveBranch = onCall(async (request) => {
  requireDirector(request);
  const {branch, name, pickupAddress, deliveryEnabled, deliveryFee} = request.data || {};
  if (typeof deliveryEnabled !== 'boolean' || !integer(deliveryFee, 0, 10000000)) {
    fail('invalid-argument', 'Проверьте тариф доставки.');
  }
  await db.collection('branches').doc(identifier(branch)).set({
    name: text(name, 120), pickupAddress: text(pickupAddress, 250), deliveryEnabled, deliveryFee,
  }, {merge: true});
  return {ok: true};
});

exports.saveProduct = onCall(async (request) => {
  requireDirector(request);
  const {branch, product, name, price, photoUrl = ''} = request.data || {};
  if (!integer(price, 1, 10000000) || typeof photoUrl !== 'string' ||
      (photoUrl && (!URL.canParse(photoUrl) || new URL(photoUrl).protocol !== 'https:' || photoUrl.length > 2000))) {
    fail('invalid-argument', 'Проверьте цену и HTTPS-ссылку на фото.');
  }
  const branchRef = db.collection('branches').doc(identifier(branch));
  const ref = branchRef.collection('products').doc(identifier(product));
  const fields = {name: text(name, 120), price, photoUrl};
  await db.runTransaction(async (tx) => {
    const [branchDoc, productDoc] = await tx.getAll(branchRef, ref);
    if (!branchDoc.exists) fail('not-found', 'Филиал не найден.');
    if (productDoc.exists) tx.update(ref, fields);
    else tx.create(ref, {...fields, stock: 0});
  });
  return {ok: true};
});

exports.adjustStock = onCall(async (request) => {
  const auth = requireAuth(request);
  const {branch, product, delta, requestId} = request.data || {};
  identifier(branch);
  if (!integer(delta, -10000, 10000) || delta === 0) fail('invalid-argument', 'Проверьте изменение остатка.');
  const ref = db.doc('branches/' + branch + '/products/' + identifier(product));
  const adjustment = db.collection('adjustments').doc(digest([auth.uid, identifier(requestId)]));
  await db.runTransaction(async (tx) => {
    await requireBranchAccess(auth, branch, tx);
    const [item, previous] = await tx.getAll(ref, adjustment);
    if (previous.exists) {
      if (previous.get('path') !== ref.path || previous.get('delta') !== delta) {
        fail('already-exists', 'Этот номер корректировки уже использован.');
      }
      return;
    }
    if (!item.exists) fail('not-found', 'Товар не найден.');
    const stock = item.get('stock') + delta;
    if (!integer(stock, 0, 1000000)) fail('failed-precondition', 'Недопустимый остаток.');
    tx.update(ref, {stock});
    tx.create(adjustment, {uid: auth.uid, path: ref.path, delta, createdAt: FieldValue.serverTimestamp()});
  });
  return {ok: true};
});

exports.createOrder = onCall(async (request) => {
  const auth = requireAuth(request);
  if (auth.token.email_verified !== true) fail('failed-precondition', 'Подтвердите адрес электронной почты.');
  const {branch, items, method, address: inputAddress, phone: inputPhone, requestId, payment, expectedTotal} = request.data || {};
  identifier(branch);
  identifier(requestId);
  if (!['pickup', 'delivery'].includes(method) || !['cash', 'online'].includes(payment) ||
      !Array.isArray(items) || items.length < 1 || items.length > 30 || !integer(expectedTotal, 1, 20000000000)) {
    fail('invalid-argument', 'Проверьте состав, сумму и способ получения заказа.');
  }
  const address = method === 'delivery' ? text(inputAddress, 500) : '';
  const phone = text(inputPhone, 24);
  if (!/^\+?[\d ()-]+$/.test(phone) || phone.replace(/\D/g, '').length < 7 ||
      (method === 'delivery' && address.length < 5)) fail('invalid-argument', 'Проверьте адрес и телефон.');
  const quantities = new Map();
  for (const item of items) {
    const product = identifier(item?.product);
    if (!integer(item.qty, 1, 50) || quantities.has(product)) fail('invalid-argument', 'Проверьте количество.');
    quantities.set(product, item.qty);
  }
  const lines = [...quantities].sort(([first], [second]) => first.localeCompare(second));
  const signature = digest([branch, lines, method, address, phone, payment, expectedTotal]);
  const ref = db.collection('orders').doc(digest([auth.uid, requestId]));
  const branchRef = db.collection('branches').doc(branch);
  return db.runTransaction(async (tx) => {
    const existing = await tx.get(ref);
    if (existing.exists) {
      if (existing.get('signature') !== signature) fail('already-exists', 'Этот номер заказа уже использован.');
      return {id: ref.id, total: existing.get('total')};
    }
    const location = await tx.get(branchRef);
    if (!location.exists) fail('not-found', 'Филиал не найден.');
    const fee = method === 'delivery' ? location.get('deliveryFee') : 0;
    if (method === 'delivery' && (location.get('deliveryEnabled') !== true || !integer(fee, 0, 10000000))) {
      fail('failed-precondition', 'Доставка из этого филиала недоступна.');
    }
    if (payment === 'online' && location.get('onlineEnabled') !== true) {
      fail('failed-precondition', 'Онлайн-оплата в этом филиале недоступна.');
    }
    const products = await tx.getAll(...lines.map(([product]) => branchRef.collection('products').doc(product)));
    let total = fee;
    const orderItems = products.map((snap) => {
      const product = snap.data();
      const qty = quantities.get(snap.id);
      if (!product || !integer(product.price, 1, 10000000) || !integer(product.stock, qty, Number.MAX_SAFE_INTEGER)) {
        fail('failed-precondition', 'Остатки изменились.');
      }
      total += product.price * qty;
      return {product: snap.id, name: product.name, price: product.price, qty};
    });
    if (total !== expectedTotal) fail('failed-precondition', 'Стоимость изменилась. Проверьте сумму.');
    products.forEach((snap) => tx.update(snap.ref, {stock: FieldValue.increment(-quantities.get(snap.id))}));
    tx.create(ref, {
      uid: auth.uid, signature, branch, items: orderItems, total, fee, currency: 'RUB', method,
      address: method === 'delivery' ? address : (location.get('pickupAddress') || ''), phone, payment,
      paymentStatus: 'due', status: 'new', createdAt: FieldValue.serverTimestamp(),
    });
    return {id: ref.id, total};
  });
});

exports.changeStatus = onCall(async (request) => {
  const auth = requireAuth(request);
  const {order: orderId, status, received} = request.data || {};
  const ref = db.collection('orders').doc(identifier(orderId));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) fail('not-found', 'Заказ не найден.');
    const order = snap.data();
    await requireBranchAccess(auth, order.branch, tx);
    if (order.status === status) return {ok: true};
    if (!nextStatuses(order).includes(status)) fail('failed-precondition', 'Недопустимый статус.');
    const online = order.payment === 'online';
    const paymentStatus = order.paymentStatus || 'due';
    if (online && status !== 'cancelled' && paymentStatus !== 'paid') {
      fail('failed-precondition', 'Дождитесь подтверждения онлайн-оплаты.');
    }
    if (status === 'completed' && !online && received !== true) {
      fail('failed-precondition', 'Подтвердите получение оплаты.');
    }
    if (status === 'cancelled' && online && !['due', 'void', 'refunded'].includes(paymentStatus)) {
      fail('failed-precondition', 'Сначала проверьте платёж или оформите возврат.');
    }
    const changes = {status, updatedAt: FieldValue.serverTimestamp()};
    if (status === 'cancelled') {
      for (const line of order.items) {
        tx.update(db.doc('branches/' + order.branch + '/products/' + line.product), {stock: FieldValue.increment(line.qty)});
      }
      if (!online || paymentStatus === 'due') changes.paymentStatus = 'void';
    }
    if (status === 'completed') {
      const day = businessDay(new Date());
      changes.paymentStatus = 'paid';
      changes.salesDay = day;
      tx.set(db.doc('branches/' + order.branch + '/sales/' + day), {
        orders: FieldValue.increment(1), gross: FieldValue.increment(order.total),
        units: FieldValue.increment(order.items.reduce((sum, item) => sum + item.qty, 0)),
      }, {merge: true});
    }
    tx.update(ref, changes);
    return {ok: true};
  });
});

exports.registerToken = onCall(async (request) => {
  const auth = requireAuth(request);
  const {token, enabled = true} = request.data || {};
  if (typeof token !== 'string' || token.length > 4096 || token.length < 10 || typeof enabled !== 'boolean') {
    fail('invalid-argument', 'Некорректное устройство.');
  }
  const ref = db.collection('devices').doc(digest(token));
  await db.runTransaction(async (tx) => {
    if (enabled) tx.set(ref, {token, uid: auth.uid});
    else if ((await tx.get(ref)).get('uid') === auth.uid) tx.delete(ref);
  });
  return {ok: true};
});

exports.notifyOrder = onDocumentUpdated('orders/{order}', async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!after || before?.status === after.status) return;
  const devices = await db.collection('devices').where('uid', '==', after.uid).limit(500).get();
  if (devices.empty) return;
  const result = await getMessaging().sendEachForMulticast({
    tokens: devices.docs.map((device) => device.get('token')),
    data: {type: 'order_status', uid: after.uid, order: event.params.order},
  });
  await Promise.all(result.responses.map(async (response, index) => {
    if (response.error?.code !== 'messaging/registration-token-not-registered') return;
    const stale = devices.docs[index];
    await db.runTransaction(async (tx) => {
      const latest = await tx.get(stale.ref);
      if (latest.updateTime?.isEqual(stale.updateTime)) tx.delete(stale.ref);
    });
  }));
});

Object.assign(exports, require('./payments'));
