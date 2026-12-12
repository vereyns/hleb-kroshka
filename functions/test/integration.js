const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {createServer} = require('node:http');
const {initializeApp} = require('firebase-admin/app');
const {getAuth} = require('firebase-admin/auth');
const {getFirestore} = require('firebase-admin/firestore');

const projectId = 'demo-hleb-kroshka';
if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  throw new Error('Run using Firebase emulators:exec with the demo project');
}
initializeApp({projectId});
const db = getFirestore();
const firestore = 'http://' + process.env.FIRESTORE_EMULATOR_HOST +
  '/v1/projects/' + projectId + '/databases/(default)/documents';
const accounts = 'http://' + process.env.FIREBASE_AUTH_EMULATOR_HOST +
  '/identitytoolkit.googleapis.com/v1/accounts:';
const functions = 'http://127.0.0.1:5101/' + projectId + '/us-central1/';
const paymentEntries = new Map();
const refundEntries = new Map();
const operations = new Map();

async function paymentFixture(request, response) {
  response.setHeader('content-type', 'application/json');
  if (request.headers.authorization !== 'Basic ' + Buffer.from('emulator:unused-emulator').toString('base64')) {
    response.writeHead(401);
    response.end('{}');
    return;
  }
  const [, , type, id] = request.url.split('/');
  const records = type === 'payments' ? paymentEntries : refundEntries;
  if (request.method === 'GET') {
    const record = records.get(id);
    response.writeHead(record ? 200 : 404);
    response.end(JSON.stringify(record || {}));
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  const key = request.headers['idempotence-key'];
  assert.equal(key?.length, 64);
  if (!operations.has(key)) {
    const record = {id: randomUUID(), status: 'pending', ...body};
    if (type === 'payments') {
      assert.equal(body.amount.currency, 'RUB');
      assert.equal(body.capture, true);
      assert.equal(body.confirmation.return_url, 'https://example.test/return');
      record.paid = false;
      record.confirmation = {confirmation_url: 'https://example.test/test-payment'};
    } else assert.ok(paymentEntries.has(body.payment_id));
    records.set(record.id, record);
    operations.set(key, record);
  }
  response.end(JSON.stringify(operations.get(key)));
}

async function post(url, data, account) {
  const headers = {'Content-Type': 'application/json'};
  if (account) headers.Authorization = 'Bearer ' + account.idToken;
  const response = await fetch(url, {method: 'POST', headers, body: JSON.stringify(data)});
  const body = await response.text();
  return {status: response.status, body: /^[{[]/.test(body) ? JSON.parse(body) : body};
}

async function account(role, existing) {
  const credentials = existing?.credentials || {
    email: randomUUID() + '@example.test', password: 'emulator-account', returnSecureToken: true,
  };
  if (!existing) {
    const signup = await post(accounts + 'signUp?key=emulator', credentials);
    assert.equal(signup.status, 200);
    if (role === 'unverified') return {...signup.body, credentials};
    const uid = signup.body.localId;
    await getAuth().updateUser(uid, {emailVerified: true});
    if (role) await getAuth().setCustomUserClaims(uid, {role});
  }
  const login = await post(accounts + 'signInWithPassword?key=emulator', credentials);
  assert.equal(login.status, 200);
  return {...login.body, credentials};
}

function call(name, data, auth) {
  return post(functions + name, {data}, auth);
}

async function ok(name, data, auth) {
  const result = await call(name, data, auth);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body.result;
}

function read(path, account, method = 'GET') {
  return fetch(firestore + '/' + path, {method, headers: account ? {Authorization: 'Bearer ' + account.idToken} : {}});
}

function ordersFor(auth, field, value) {
  const filter = field ? {where: {fieldFilter: {
    field: {fieldPath: field}, op: 'EQUAL', value: {stringValue: value},
  }}} : {};
  return post(firestore + ':runQuery', {structuredQuery: {
    from: [{collectionId: 'orders'}], orderBy: [{field: {fieldPath: 'createdAt'}, direction: 'DESCENDING'}],
    limit: 100, ...filter,
  }}, auth);
}

async function verify() {
  const [customer, outsider, staff, director, unverified] = await Promise.all([
    account(), account(), account(), account('director'), account('unverified'),
  ]);
  assert.equal((await call('saveBranch', {}, customer)).status, 403);
  const location = {branch: 'east', name: 'Восток', pickupAddress: 'Москва, Улица 1', deliveryEnabled: true, deliveryFee: 20000};
  await ok('saveBranch', location, director);
  await ok('saveBranch', {...location, branch: 'west', name: 'Запад'}, director);
  await ok('setRole', {uid: staff.localId, role: 'staff', branch: 'east'}, director);
  assert.equal((await call('setRole', {uid: outsider.localId, role: 'director'}, director)).status, 400);
  const product = {branch: 'east', product: 'rye', name: 'Ржаной хлеб', price: 12505};
  await ok('saveProduct', product, director);
  const stock = {branch: 'east', product: 'rye', delta: 3, requestId: 'initial-stock'};
  await ok('adjustStock', stock, staff);
  await ok('adjustStock', stock, staff);
  assert.equal((await call('adjustStock', {...stock, branch: 'west'}, staff)).status, 403);
  const item = db.doc('branches/east/products/rye');
  assert.equal((await item.get()).get('stock'), 3);
  assert.equal((await read('branches/east/products/rye')).status, 200);

  const data = {branch: 'east', items: [{product: 'rye', qty: 2}],
    method: 'pickup', phone: '+79991234567', payment: 'cash', expectedTotal: 25010};
  const order = (requestId, extra = {}) => ({...data, ...extra, requestId});
  assert.equal((await call('createOrder', order('auth'), null)).status, 401);
  assert.equal((await call('createOrder', order('unverified'), unverified)).status, 400);
  assert.equal((await call('createOrder', order('bad-price', {expectedTotal: 1}), customer)).status, 400);
  const races = await Promise.all(['one', 'two'].map((key) => call('createOrder', order(key), customer)));
  assert.deepEqual(races.map((r) => r.status).sort(), [200, 400]);
  const winner = races[0].status === 200 ? 'one' : 'two';
  const cash = (await ok('createOrder', order(winner), customer)).id;
  assert.equal(cash, races.find((r) => r.status === 200).body.result.id);
  assert.equal((await call('createOrder', order(winner, {phone: '+79992223344'}), customer)).status, 409);
  assert.equal((await item.get()).get('stock'), 1);
  assert.equal((await read('orders/' + cash, customer)).status, 200);
  assert.equal((await read('orders/' + cash, staff)).status, 200);
  assert.equal((await read('orders/' + cash, outsider)).status, 403);
  assert.equal((await read('orders/' + cash, director, 'DELETE')).status, 403);
  assert.equal((await read('staff/' + staff.localId, outsider)).status, 403);
  assert.equal((await ordersFor(customer, 'uid', customer.localId)).status, 200);
  assert.equal((await ordersFor(customer, 'uid', outsider.localId)).status, 403);
  assert.equal((await ordersFor(staff, 'branch', 'east')).status, 200);
  assert.equal((await ordersFor(staff, 'branch', 'west')).status, 403);
  assert.equal((await ordersFor(staff)).status, 403);

  await ok('setRole', {uid: staff.localId, role: 'staff', branch: 'west'}, director);
  assert.equal((await read('orders/' + cash, staff)).status, 403);
  assert.equal((await call('changeStatus', {order: cash, status: 'cancelled'}, staff)).status, 403);
  await ok('setRole', {uid: staff.localId, role: 'staff', branch: 'east'}, director);
  for (let i = 0; i < 2; i++) await ok('changeStatus', {order: cash, status: 'cancelled'}, staff);
  assert.equal((await item.get()).get('stock'), 3);

  const pickup = (await ok('createOrder', order('cash-complete', {items: [{product: 'rye', qty: 1}], expectedTotal: 12505}), customer)).id;
  const change = (id, status, received = false) => ok('changeStatus', {order: id, status, received}, staff);
  for (const status of ['accepted', 'preparing', 'ready']) await change(pickup, status);
  assert.equal((await call('changeStatus', {order: pickup, status: 'completed'}, staff)).status, 400);
  await change(pickup, 'completed', true);
  await change(pickup, 'completed', true);

  const delivery = {payment: 'online', method: 'delivery', address: 'Москва, Улица 2', expectedTotal: 45010};
  assert.equal((await call('createOrder', order('online-off', delivery), customer)).status, 400);
  await db.doc('branches/east').update({onlineEnabled: true});
  const online = (await ok('createOrder', order('online', delivery), customer)).id;
  assert.equal((await call('startPayment', {order: online}, outsider)).status, 403);
  assert.equal((await call('changeStatus', {order: online, status: 'accepted'}, staff)).status, 400);
  const requests = await Promise.all([ok('startPayment', {order: online}, customer), ok('startPayment', {order: online}, customer)]);
  assert.deepEqual(requests.map((r) => r.status), ['pending', 'pending']);
  assert.ok(requests.every((r) => r.url === 'https://example.test/test-payment'));
  assert.equal(paymentEntries.size, 1);
  const [remote] = paymentEntries.values();
  const webhook = (event, id) => post(functions + 'yookassaWebhook', {event, object: {id, status: 'succeeded', paid: true}});
  assert.equal((await webhook('payment.succeeded', remote.id)).status, 200);
  assert.equal((await db.doc('orders/' + online).get()).get('paymentStatus'), 'pending');

  remote.status = 'succeeded';
  remote.paid = true;
  remote.amount.value = '450.11';
  assert.equal((await webhook('payment.succeeded', remote.id)).status, 503);
  assert.equal((await db.doc('orders/' + online).get()).get('paymentStatus'), 'pending');
  remote.amount.value = '450.10';
  assert.equal((await webhook('payment.succeeded', remote.id)).status, 200);
  assert.equal((await ok('syncPayment', {order: online}, customer)).status, 'paid');
  for (const status of ['accepted', 'preparing', 'ready', 'delivering', 'completed']) await change(online, status);
  assert.equal((await call('refundPayment', {order: online, requestId: 'refund-1'}, staff)).status, 403);
  const refunds = await Promise.all([ok('refundPayment', {order: online, requestId: 'refund-1'}, director),
    ok('refundPayment', {order: online, requestId: 'refund-2'}, director)]);
  assert.deepEqual(refunds.map((r) => r.status), ['refund_pending', 'refund_pending']);
  assert.equal(refundEntries.size, 1);
  const [refund] = refundEntries.values();
  assert.equal(refund.amount.value, '450.10');
  assert.equal(refund.payment_id, remote.id);

  refund.status = 'succeeded';
  assert.equal((await webhook('refund.succeeded', refund.id)).status, 200);
  assert.equal((await webhook('refund.succeeded', refund.id)).status, 200);
  assert.equal((await ok('syncPayment', {order: online}, customer)).status, 'refunded');
  const reports = await db.collection('branches/east/sales').get();
  assert.equal(reports.size, 1);
  assert.deepEqual(reports.docs[0].data(), {orders: 2, gross: 57515, units: 3, refunded: 45010});
  const sales = 'branches/east/sales/' + reports.docs[0].id;
  assert.equal((await read(sales, director)).status, 200);
  assert.equal((await read(sales, staff)).status, 403);
  assert.equal((await read('paymentOperations/' + online, director)).status, 403);

  await ok('setRole', {uid: staff.localId, role: 'customer'}, director);
  assert.equal((await read('orders/' + cash, staff)).status, 403);
  console.log('Firebase: roles, rules, multi-branch isolation, stock, pickup, delivery, YooKassa contract and analytics passed.');
}

const fixture = createServer((request, response) => {
  paymentFixture(request, response).catch((error) => {
    console.error(error);
    response.writeHead(500);
    response.end('{}');
  });
});
fixture.listen(5182, '127.0.0.1', () => verify()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => fixture.close()));
