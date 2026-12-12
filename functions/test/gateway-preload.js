// Loaded only by the demo integration runner. Production always calls the real API.
const realFetch = globalThis.fetch;
globalThis.fetch = function (input, options) {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin !== 'https://api.yookassa.ru') return realFetch(input, options);
  if (process.env.GCLOUD_PROJECT !== 'demo-hleb-kroshka' || process.env.FUNCTIONS_EMULATOR !== 'true') {
    throw new Error('Test payment transport can only run in the demo emulator');
  }
  return realFetch('http://127.0.0.1:5182' + url.pathname, options);
};
