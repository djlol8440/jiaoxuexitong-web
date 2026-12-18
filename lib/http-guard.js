'use strict';
// Shared request boundary: reject malformed URLs, cross-site requests and login floods.
module.exports = function createGuard() {
  const attempts = new Map();
  return function guard(req, res) {
    const reject = (code, message) => { res.writeHead(code, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify({ok:false,error:message})); return false; };
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','SAMEORIGIN');
    res.setHeader('Referrer-Policy','same-origin');
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname); }
    catch { return reject(400,'请求地址格式错误'); }
    const origin = req.headers.origin;
    if (origin) { try { if(new URL(origin).host !== req.headers.host) return reject(403,'拒绝跨域请求'); } catch { return reject(403,'来源无效'); } }
    if(req.method==='POST' && ['/api/auth','/api/login','/api/admin/login'].includes(pathname)) {
      const now=Date.now(), ip=req.socket.remoteAddress || 'unknown';
      for(const [key,value] of attempts) if(value.until<=now) attempts.delete(key);
      const entry=attempts.get(ip) || {count:0,until:now+60000};
      if(entry.count>=20) { res.setHeader('Retry-After',String(Math.ceil((entry.until-now)/1000)));return reject(429,'尝试过于频繁，请稍后重试'); }
      entry.count++;attempts.set(ip,entry);
    }
    return true;
  };
};
