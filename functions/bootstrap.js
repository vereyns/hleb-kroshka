// Run with Application Default Credentials and explicit project ID.
const {initializeApp, applicationDefault} = require('firebase-admin/app');
const {getAuth} = require('firebase-admin/auth');

async function main() {
  const [projectId, uid] = process.argv.slice(2);
  if (!projectId || !uid) throw new Error('node functions/bootstrap.js PROJECT_ID UID');
  initializeApp({credential: applicationDefault(), projectId});
  const auth = getAuth();
  const account = await auth.getUser(uid);
  await auth.setCustomUserClaims(uid, {...account.customClaims, role: 'director'});
  console.log('Director role assigned in ' + projectId);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
