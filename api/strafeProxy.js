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

module.exports = { strafeProxy, getTargetUrl };
