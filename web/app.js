import {initializeApp} from 'https://www.gstatic.com/firebasejs/11.2.0/firebase-app.js';
import {
  getAuth, signInWithEmailAndPassword, signOut, onIdTokenChanged, connectAuthEmulator,
  setPersistence, inMemoryPersistence,
} from 'https://www.gstatic.com/firebasejs/11.2.0/firebase-auth.js';
import {
  getFirestore, collection, onSnapshot, query, where, orderBy, documentId, limit, connectFirestoreEmulator,
} from 'https://www.gstatic.com/firebasejs/11.2.0/firebase-firestore.js';
import {
  getFunctions, httpsCallable, connectFunctionsEmulator,
} from 'https://www.gstatic.com/firebasejs/11.2.0/firebase-functions.js';
import {config} from './config.js';

const $ = (id) => document.getElementById(id);
const show = (message) => { $('message').textContent = message; };
const format = new Intl.NumberFormat('ru-RU', {style: 'currency', currency: 'RUB'});
const money = (minor) => format.format((minor || 0) / 100);
const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
});
function dayId(date) {
  const values = Object.fromEntries(dateFormatter.formatToParts(date).map(({type, value}) => [type, value]));
  return [values.year, values.month, values.day].join('-');
}
const statusLabels = {
  new: 'Принят', accepted: 'Подтверждён', preparing: 'Готовится', ready: 'Готов',
  delivering: 'У курьера', completed: 'Выдан', cancelled: 'Отменён',
  due: 'При получении / ожидает оплаты', pending: 'Проверяется', paid: 'Оплачен',
  refund_pending: 'Возврат обрабатывается', refunded: 'Возвращён', void: 'Платёж отменён',
};
const emulator = ['localhost', '127.0.0.1'].includes(location.hostname) &&
  new URLSearchParams(location.search).get('emulator') === '1';

if (emulator || config.projectId !== 'REPLACE') {
  initializePanel().catch(() => show('Не удалось запустить панель.'));
} else {
  $('login').hidden = true;
  show('Настройте Firebase Web в web/config.js.');
}

function element(tag, value) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}

function control(title, action) {
  const button = element('button', title);
  button.type = 'button';
  button.addEventListener('click', action);
  return button;
}

function minor(value) {
  const parts = /^([0-9]+)(?:\.([0-9]{1,2}))?$/.exec(value);
  if (!parts) throw new Error('Проверьте сумму в рублях.');
  return Number(parts[1]) * 100 + Number((parts[2] || '').padEnd(2, '0'));
}

async function initializePanel() {
  const app = initializeApp(emulator ? {projectId: 'demo-hleb-kroshka', apiKey: 'emulator'} : config);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const fn = getFunctions(app);
  if (emulator) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9199');
    connectFirestoreEmulator(db, '127.0.0.1', 8180);
    connectFunctionsEmulator(fn, '127.0.0.1', 5101);
  }
  await setPersistence(auth, inMemoryPersistence);

  const directorSubscriptions = [];
  const branchSubscriptions = [];
  const branchSelect = $('location');
  const branchForm = $('branch-form').elements;
  const staffForm = $('staff-form').elements;
  const productForm = $('product-form').elements;
  let branches = [];
  let members = [];
  let authorized = false;
  let activeUser;

  function stop(subscriptions) {
    subscriptions.splice(0).forEach((unsubscribe) => unsubscribe());
  }

  async function run(button, task, success = 'Сохранено.') {
    button.disabled = true;
    try {
      await task();
      if (success) show(success);
    } catch (error) {
      show(error.message || 'Не удалось выполнить операцию.');
    } finally {
      button.disabled = false;
    }
  }

  function bindForm(id, action, success) {
    const form = $(id);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      run(form.querySelector('button'), action, success);
    });
  }

  async function call(name, data) {
    if (!authorized) throw new Error('Требуется роль директора.');
    return (await httpsCallable(fn, name)(data)).data;
  }

  function branchSelected() {
    if (!branchSelect.value) throw new Error('Выберите филиал.');
    return branchSelect.value;
  }

  bindForm('login', async () => {
    const fields = $('login').elements;
    try { await signInWithEmailAndPassword(auth, fields.email.value.trim(), fields.password.value); }
    catch { throw new Error('Проверьте почту и пароль.'); }
    finally { fields.password.value = ''; }
  }, '');
  $('login').querySelector('button').disabled = false;
  $('logout').addEventListener('click', () => signOut(auth).catch(() => show('Не удалось выйти.')));
  bindForm('branch-form', () => call('saveBranch', {
    branch: branchForm.branch.value.trim(), name: branchForm.name.value,
    pickupAddress: branchForm.pickupAddress.value,
    deliveryEnabled: branchForm.deliveryEnabled.checked, deliveryFee: minor(branchForm.deliveryFee.value),
  }));
  bindForm('staff-form', () => call('setRole', {
    uid: staffForm.uid.value.trim(), role: staffForm.role.value,
    branch: staffForm.role.value === 'staff' ? branchSelected() : '',
  }));
  bindForm('product-form', () => call('saveProduct', {
    branch: branchSelected(), product: productForm.product.value.trim(), name: productForm.name.value,
    price: minor(productForm.price.value), photoUrl: productForm.photoUrl.value.trim(),
  }));

  function renderMembers() {
    const list = $('staff-list');
    list.replaceChildren();
    for (const member of members.filter((person) => person.branch === branchSelect.value && person.active)) {
      const row = element('li', member.email || member.uid);
      row.append(document.createElement('br'), control('Изменить доступ', () => {
        staffForm.uid.value = member.uid;
        staffForm.uid.focus();
      }));
      list.append(row);
    }
  }

  function renderOrders(snap) {
    const container = $('orders');
    container.replaceChildren();
    if (snap.empty) container.append(element('p', 'Заказов пока нет.'));
    for (const doc of snap.docs) {
      const order = doc.data();
      const row = document.createElement('article');
      row.append(element('h3', '№' + doc.id.slice(-8) + ' · ' + (statusLabels[order.status] || 'Статус неизвестен')));
      row.append(element('p', money(order.total) + ' · ' + (statusLabels[order.paymentStatus] || 'Не сверено')));
      row.append(element('p', [order.method === 'delivery' ? 'Доставка' : 'Самовывоз', order.address, order.phone].filter(Boolean).join(' · ')));
      const lines = (order.items || []).map((item) => item.name + ' × ' + item.qty);
      row.append(element('p', lines.join(', ')));
      const next = {
        new: ['accepted', 'cancelled'], accepted: ['preparing', 'cancelled'],
        preparing: ['ready', 'cancelled'], ready: [order.method === 'delivery' ? 'delivering' : 'completed', 'cancelled'],
        delivering: ['completed'],
      }[order.status] || [];
      for (const status of next) {
        const receive = status === 'completed' && order.payment !== 'online';
        row.append(control(statusLabels[status], (event) => {
          if (!window.confirm(receive ? 'Выдать заказ и подтвердить получение оплаты?' : 'Изменить статус заказа?')) return;
          run(event.currentTarget, () => call('changeStatus', {order: doc.id, status, received: receive}));
        }));
      }
      if (order.payment === 'online' && ['pending', 'refund_pending'].includes(order.paymentStatus)) {
        row.append(control('Сверить платёж', (event) => run(event.currentTarget, () => call('syncPayment', {order: doc.id}),
          'Сверка выполнена. Статус обновится в списке.')));
      }
      if (order.payment === 'online' && ['paid', 'refund_pending'].includes(order.paymentStatus) && order.status !== 'delivering') {
        row.append(control('Полный возврат', (event) => {
          if (!window.confirm('Провести полный возврат на сумму ' + money(order.total) + '?')) return;
          run(event.currentTarget, () => call('refundPayment', {order: doc.id, requestId: crypto.randomUUID()}),
            'Запрос возврата обработан. Проверьте статус заказа.');
        }));
      }
      container.append(row);
    }
  }

  function renderSales(docs) {
    const rows = $('sales');
    rows.replaceChildren();
    const total = {orders: 0, gross: 0, refunded: 0};
    for (const doc of docs) {
      const {orders = 0, units = 0, gross = 0, refunded = 0} = doc.data();
      total.orders += orders;
      total.gross += gross;
      total.refunded += refunded;
      const row = document.createElement('tr');
      for (const cell of [doc.id, orders, units, money(gross), money(refunded)]) row.append(element('td', cell));
      rows.append(row);
    }
    $('count').textContent = total.orders;
    $('gross').textContent = money(total.gross);
    $('refunds').textContent = money(total.refunded);
    $('net').textContent = money(total.gross - total.refunded);
  }

  function watchBranch() {
    stop(branchSubscriptions);
    renderSales([]);
    renderMembers();
    $('orders').replaceChildren();
    $('product-list').replaceChildren();
    const branch = branches.find((item) => item.id === branchSelect.value);
    branchForm.branch.value = branch?.id || '';
    branchForm.name.value = branch?.name || '';
    branchForm.pickupAddress.value = branch?.pickupAddress || '';
    branchForm.deliveryEnabled.checked = branch?.deliveryEnabled === true;
    branchForm.deliveryFee.value = (branch?.deliveryFee || 0) / 100;
    $('online').textContent = branch?.onlineEnabled === true ? 'Онлайн-оплата включена' : 'Онлайн-оплата выключена';
    $('product-form').reset();
    if (!branch) return;

    const start = new Date(Date.now() - (Number($('period').value) - 1) * 86400000);
    const firstDay = dayId(start);
    const lastDay = dayId(new Date());
    branchSubscriptions.push(onSnapshot(query(collection(db, 'branches', branch.id, 'sales'),
      where(documentId(), '>=', firstDay), where(documentId(), '<=', lastDay),
      orderBy(documentId()), limit(90)),
    (snap) => renderSales([...snap.docs].reverse()), (error) => show(error.message)));
    branchSubscriptions.push(onSnapshot(query(collection(db, 'orders'), where('branch', '==', branch.id),
      orderBy('createdAt', 'desc'), limit(100)), renderOrders, (error) => show(error.message)));
    branchSubscriptions.push(onSnapshot(query(collection(db, 'branches', branch.id, 'products'), limit(200)), (snap) => {
      const list = $('product-list');
      list.replaceChildren();
      for (const doc of snap.docs) {
        const product = doc.data();
        const row = element('li', product.name + ' · ' + money(product.price) + ' · ' + product.stock + ' шт.');
        row.append(document.createElement('br'), control('Редактировать', () => {
          productForm.product.value = doc.id;
          productForm.name.value = product.name;
          productForm.price.value = product.price / 100;
          productForm.photoUrl.value = product.photoUrl || '';
          productForm.name.focus();
        }));
        list.append(row);
      }
    }, (error) => show(error.message)));
  }

  branchSelect.addEventListener('change', watchBranch);
  $('period').addEventListener('change', watchBranch);
  onIdTokenChanged(auth, async (user) => {
    activeUser = user;
    authorized = false;
    stop(directorSubscriptions);
    stop(branchSubscriptions);
    $('panel').hidden = true;
    $('login').hidden = Boolean(user);
    $('logout').hidden = !user;
    $('orders').replaceChildren();
    $('staff-list').replaceChildren();
    $('product-list').replaceChildren();
    branches = [];
    members = [];
    if (!user) return;
    try {
      const token = await user.getIdTokenResult();
      if (activeUser !== user) return;
      if (token.claims.role !== 'director') {
        show('Требуется роль директора.');
        return;
      }
    } catch {
      show('Не удалось проверить роль.');
      return;
    }
    authorized = true;
    $('panel').hidden = false;
    directorSubscriptions.push(onSnapshot(query(collection(db, 'branches'), limit(100)), (snap) => {
      branches = snap.docs.map((doc) => ({...doc.data(), id: doc.id})).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
      const previous = branchSelect.value;
      branchSelect.replaceChildren(...branches.map((branch) => new Option(branch.name, branch.id)));
      if (branches.some((branch) => branch.id === previous)) branchSelect.value = previous;
      watchBranch();
    }, (error) => show(error.message)));
    directorSubscriptions.push(onSnapshot(query(collection(db, 'staff'), where('active', '==', true), limit(200)), (snap) => {
      members = snap.docs.map((doc) => ({...doc.data(), uid: doc.id}));
      renderMembers();
    }, (error) => show(error.message)));
  });
}
