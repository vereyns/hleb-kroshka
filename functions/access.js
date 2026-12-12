const {HttpsError} = require('firebase-functions/v2/https');
const {getFirestore} = require('firebase-admin/firestore');

function fail(code, message) {
  throw new HttpsError(code, message);
}

function requireAuth(request) {
  if (!request.auth) fail('unauthenticated', 'Войдите в аккаунт.');
  return request.auth;
}

function requireDirector(request) {
  const auth = requireAuth(request);
  if (auth.token.role !== 'director') fail('permission-denied', 'Требуется роль директора.');
  return auth;
}

function identifier(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) {
    fail('invalid-argument', 'Некорректный идентификатор.');
  }
  return value;
}

function integer(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function text(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    fail('invalid-argument', 'Проверьте текстовое поле.');
  }
  return value.trim();
}

async function requireBranchAccess(auth, branch, transaction) {
  if (auth.token.role === 'director') return;
  const ref = getFirestore().collection('staff').doc(auth.uid);
  const member = transaction ? await transaction.get(ref) : await ref.get();
  if (member.get('active') !== true || member.get('branch') !== branch) {
    fail('permission-denied', 'Нет доступа к филиалу.');
  }
}

module.exports = {fail, requireAuth, requireDirector, requireBranchAccess, identifier, integer, text};
