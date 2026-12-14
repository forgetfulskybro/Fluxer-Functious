const http = require('http');
const { URL } = require('url');

// The Strafe bot runs in the same Docker network. Its service name comes from
// the Dokploy app "Strafe Functious".
const DEFAULT_TARGET = 'http://strafe-functious-vf6wnd:4001';

function getTargetUrl() {
  const raw = (process.env.STRAFE_API_TARGET || DEFAULT_TARGET).trim();
  try {
    return new URL(raw);
  } catch {
    return new URL(DEFAULT_TARGET);
  }
}

function sendError(res, status, message) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const body = JSON.stringify({ error: message });
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('content-length', Buffer.byteLength(body));
  res.end(body);
}

// Keeps the /strafe prefix. The Strafe API mounts every route twice, with and
// without the prefix, so no path rewrite is needed.
function strafeProxy(req, res) {
  const target = getTargetUrl();
  const headers = { ...req.headers, host: target.host };

  const upstream = http.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || 80,
      method: req.method,
      path: req.originalUrl || req.url,
      headers,
    },
    (up) => {
      res.writeHead(up.statusCode || 502, up.headers);
      up.pipe(res);
    }
  );

  upstream.setTimeout(15000, () => {
    upstream.destroy(new Error('timeout'));
  });

  upstream.on('error', (err) => {
    console.error('[StrafeProxy] ::', err.message);
    sendError(res, 502, 'Strafe bot unreachable');
  });

  req.pipe(upstream);
}

function rawHeadersBlock(rawHeaders) {
  let out = '';
  for (let i = 0; i < rawHeaders.length; i += 2) {
    out += `${rawHeaders[i]}: ${rawHeaders[i + 1]}\r\n`;
  }
  return out;
}

// Forwards a WebSocket upgrade to the Strafe bot, e.g. /strafe/health/ws.
function proxyStrafeUpgrade(req, socket) {
  const target = getTargetUrl();

  const upstream = http.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || 80,
    method: req.method,
    path: req.url,
    headers: { ...req.headers, host: target.host },
  });

  upstream.on('upgrade', (upRes, upSocket, upHead) => {
    if (socket.destroyed) {
      upSocket.destroy();
      return;
    }
    socket.write(
      `HTTP/1.1 101 ${upRes.statusMessage || 'Switching Protocols'}\r\n` +
        rawHeadersBlock(upRes.rawHeaders) +
        '\r\n'
    );
    if (upHead && upHead.length) socket.write(upHead);

    upSocket.on('error', () => socket.destroy());
    socket.on('error', () => upSocket.destroy());
    upSocket.on('close', () => socket.destroy());
    socket.on('close', () => upSocket.destroy());

    upSocket.pipe(socket);
    socket.pipe(upSocket);
  });

  upstream.on('response', (upRes) => {
    if (socket.destroyed) return;
    socket.write(
      `HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage}\r\n` +
        rawHeadersBlock(upRes.rawHeaders) +
        '\r\n'
    );
    upRes.pipe(socket);
  });

  upstream.on('error', (err) => {
    console.error('[StrafeProxy] :: WS', err.message);
    socket.destroy();
  });

  upstream.end();
}

module.exports = { strafeProxy, proxyStrafeUpgrade, getTargetUrl };
