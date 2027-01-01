// CloudFront viewer-request function for the static Lahilo site.
// The site has no server, so the API answers here that AI is off.

var PRIVACY = ['/privacy', '/account/privacy-policy', '/account/request-android-account-deletion'];

function reply(status, description, type, body, extra) {
  var headers = {
    'content-type': { value: type },
    'cache-control': { value: 'no-store' },
    'x-content-type-options': { value: 'nosniff' },
    'strict-transport-security': { value: 'max-age=31536000' },
  };
  if (extra) headers.location = { value: extra };
  return { statusCode: status, statusDescription: description, headers: headers, body: { encoding: 'text', data: body } };
}

function json(status, description, body) {
  return reply(status, description, 'application/json', JSON.stringify(body));
}

function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri === '/api/ai/status') return json(200, 'OK', { mode: 'off', needsCode: false, remaining: 0, imports: false });
  if (uri === '/api' || uri.indexOf('/api/') === 0) return json(404, 'Not Found', { error: 'Not found' });
  if (uri.indexOf('/.well-known/') === 0) return reply(404, 'Not Found', 'text/plain', 'Not found');
  if (uri === '/') {
    request.uri = '/index.html';
    return request;
  }
  var path = uri.length > 1 && uri.charAt(uri.length - 1) === '/' ? uri.slice(0, -1) : uri;
  if (PRIVACY.indexOf(path) !== -1) {
    request.uri = '/privacy.html';
    return request;
  }
  // The app routes after '#', so any other path without an extension is an old link.
  if (uri.slice(uri.lastIndexOf('/') + 1).indexOf('.') === -1) return reply(302, 'Found', 'text/plain', '', '/');
  return request;
}
