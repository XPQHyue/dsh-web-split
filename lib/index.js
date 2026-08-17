/**
 * dsh-web-split 宿主插件。
 *
 * 职责:
 *  1. 经 `ctx.subprocess`(无沙箱的原始进程原语)启动一个 node 反向代理子进程,
 *     用 `process.execPath` 取绝对 node 路径,监听 127.0.0.1 动态端口;
 *  2. 代理把 chat.deepseek.com 变为可 iframe 嵌入:
 *       - 剥掉 content-security-policy / x-frame-options / HSTS;
 *       - 改写 cookie(Domain/Secure/SameSite)→ 本机同域;
 *       - fe-static 资源改走 /festatic 同源路径 + 剥 SRI/crossorigin
 *         (fe-static 的 CORS 只放行 *.deepseek.com,否则脚本跨域加载失败);
 *       - main.js 环境补丁:让 127.0.0.1 命中 production 分支
 *         (原 switch 对未知主机名直接 throw,导致"页面资源加载异常");
 *       - 流式透传 SSE(聊天流式输出不受影响)。
 *  3. 实际监听端口经 webServer 路由 `/dsw-proxy-port` 暴露给客户端;
 *     同时代理进程把端口写入 /tmp/dsw-web-split.port 便于外部核验。
 *
 * 说明:组合宿主插件是普通 Node ESM(可用 process/node:fs),与动态插件环境不同;
 * 不要用 ctx.shell(bash-sandbox 在无会话的宿主 ctx 下会按默认沙箱策略拦截命令)。
 *
 * 生命周期:apply 返回清理函数 —— 终止子进程、注销路由。
 */

import fs from 'node:fs'

export const name = 'dsh-web-split'

const LOG = '/tmp/dsw-web-split.log'
const log = (msg) => {
  try { fs.appendFileSync(LOG, new Date().toISOString() + ' ' + msg + '\n') } catch (e) { /* noop */ }
}

// 代理脚本(经 node -e 执行)。注意:不使用反引号 / ${ / \n 字面量 / 正则,避免转义出错。
const SCRIPT = `
const http=require('node:http'),https=require('node:https');
let PORT=Number(process.argv[2]||8799);
const TARGET='https://chat.deepseek.com';
const HOST='chat.deepseek.com';
const FE='fe-static.deepseek.com';
const NL=String.fromCharCode(10);
function rewrite(s){
  return s
    .split('https://'+HOST).join('http://127.0.0.1:'+PORT)
    .split('wss://'+HOST).join('ws://127.0.0.1:'+PORT)
    .split('https://'+FE).join('http://127.0.0.1:'+PORT+'/festatic')
    .split('env:"'+HOST+'"===location.hostname').join('env:"127.0.0.1"===location.hostname');
}
function patchJs(s){
  return s.split('"chat.deepseek.com":return"production"').join('"chat.deepseek.com":return"production";case"127.0.0.1":return"production"');
}
function stripSri(s){
  var out=s;
  var i=0;
  while((i=out.indexOf('integrity="'))>=0){
    var j=out.indexOf('"', i+11);
    if(j<0)break;
    out=out.slice(0,i)+out.slice(j+1);
  }
  i=0;
  while((i=out.indexOf('crossorigin="'))>=0){
    var j=out.indexOf('"', i+13);
    if(j<0)break;
    out=out.slice(0,i)+out.slice(j+1);
  }
  out=out.split(' crossorigin').join('');
  return out;
}
function rc(c){
  var parts=c.split(';'),out=[];
  for(var i=0;i<parts.length;i++){var raw=parts[i];var p=raw.trim().toLowerCase();
    if(p.indexOf('domain=')===0)continue;
    if(p==='secure')continue;
    if(p==='samesite=strict'){out.push('SameSite=Lax');continue}
    if(p==='samesite=none'){out.push('SameSite=Lax');continue}
    out.push(raw.trim())}
  return out.join('; ')
}
function hd(h){var o={};var skip={'content-security-policy':1,'content-security-policy-report-only':1,'x-frame-options':1,'content-length':1,'transfer-encoding':1,'connection':1,'keep-alive':1,'upgrade':1,'strict-transport-security':1};
  for(var k in h){var lk=k.toLowerCase();
    if(skip[lk])continue;
    if(lk==='set-cookie'){o[k]=Array.isArray(h[k])?h[k].map(rc):rc(h[k]);continue}
    o[k]=h[k]}
  return o
}
var server=http.createServer(function(req,res){
  var isFe=req.url.indexOf('/festatic/')===0;
  var upstream=isFe?('https://'+FE+req.url.slice('/festatic'.length)):(TARGET+(req.url==='/'?'/':req.url));
  var h={};
  for(var k in req.headers){var lk=k.toLowerCase();
    if(lk==='host'||lk==='connection'||lk==='upgrade'||lk==='content-length'||lk==='transfer-encoding')continue;
    h[k]=req.headers[k]}
  h.host=isFe?FE:HOST;h.origin='https://'+(isFe?FE:HOST);h.referer='https://'+(isFe?FE:HOST)+'/';h['accept-encoding']='identity';h['sec-fetch-site']='same-origin';h['sec-fetch-mode']='cors';h['sec-fetch-dest']='empty';
  var preq=https.request(upstream,{method:req.method,headers:h},function(pres){
    var status=pres.statusCode||502;var ct=(pres.headers['content-type']||'').toLowerCase();var ce=(pres.headers['content-encoding']||'').toLowerCase();
    if(status>=300&&status<400){var out=hd(pres.headers);var loc=pres.headers['location'];if(loc)out.location=loc.replace('https://'+HOST,'http://127.0.0.1:'+PORT).replace('https://'+FE,'http://127.0.0.1:'+PORT+'/festatic');res.writeHead(status,out);res.end();pres.resume();return}
    if(ce){res.writeHead(status,hd(pres.headers));pres.pipe(res);pres.on('error',function(){res.end()});return}
    res.writeHead(status,hd(pres.headers));
    if(ct.indexOf('text/event-stream')>=0){
      var acc='';
      pres.on('data',function(d){acc+=d.toString('utf8');var i;while((i=acc.indexOf(NL))>=0){var line=acc.slice(0,i+1);acc=acc.slice(i+1);res.write(rewrite(line))}});
      pres.on('end',function(){if(acc)res.write(rewrite(acc));res.end()});
      pres.on('error',function(){res.end()});
      return
    }
    if(ct.indexOf('text/html')>=0){
      var buf='';
      pres.on('data',function(d){buf+=d.toString('utf8')});
      pres.on('end',function(){res.end(stripSri(rewrite(buf)))});
      pres.on('error',function(){res.end()});
      return
    }
    if(ct.indexOf('javascript')>=0){
      var buf='';
      pres.on('data',function(d){buf+=d.toString('utf8')});
      pres.on('end',function(){res.end(patchJs(rewrite(buf)))});
      pres.on('error',function(){res.end()});
      return
    }
    if(ct.indexOf('application/json')>=0){
      var buf='';
      pres.on('data',function(d){buf+=d.toString('utf8')});
      pres.on('end',function(){res.end(rewrite(buf))});
      pres.on('error',function(){res.end()});
      return
    }
    pres.pipe(res);pres.on('error',function(){res.end()});
  });
  preq.on('error',function(){try{res.writeHead(502,{'content-type':'text/plain'});res.end('proxy error')}catch(e){}});
  req.on('error',function(){try{preq.destroy()}catch(e){}});
  req.pipe(preq);
});
server.on('upgrade',function(req,socket){try{socket.destroy()}catch(e){}});
// 固定主端口 8799:origin 稳定 → localStorage 登录态跨 DSH 重启持久。
// 冲突时:先尝试回收孤儿代理(pid 文件 + /proc cmdline 校验),再回退 8800-8810。
var PORT_MAX=8810,killedOnce=false,listening=false;
function tryListen(){
  if(listening)return;
  server.listen(PORT,'127.0.0.1',function(){
    listening=true;
    PORT=server.address().port;
    console.log('LISTENING '+PORT);
    try{require('node:fs').writeFileSync('/tmp/dsw-web-split.port',String(PORT));require('node:fs').writeFileSync('/tmp/dsw-web-split.pid',String(process.pid))}catch(e){}
  });
}
function isOurs(pid){
  try{var cmd=require('node:fs').readFileSync('/proc/'+pid+'/cmdline','utf8');return cmd.indexOf('chat.deepseek.com')>=0}catch(e){return false}
}
server.on('error',function(e){
  if(listening)return;
  if(e&&e.code==='EADDRINUSE'&&PORT===8799&&!killedOnce){
    killedOnce=true;
    try{var old=Number(require('node:fs').readFileSync('/tmp/dsw-web-split.pid','utf8'));if(old>0&&old!==process.pid&&isOurs(old)){try{process.kill(old,'SIGTERM')}catch(x){}}}catch(x){}
    setTimeout(tryListen,400);
  } else if(e&&e.code==='EADDRINUSE'&&PORT<PORT_MAX){PORT+=1;setTimeout(tryListen,50);}
  else{console.log('PROXY ERROR '+(e&&e.code||e));try{require('node:fs').writeFileSync('/tmp/dsw-web-split.port','ERROR '+(e&&e.code||e))}catch(x){}}
});
tryListen();
`

export function apply(ctx) {
  log('apply begin (waiting for subprocess + webServer via ctx.inject)')
  // 组合宿主 ctx 在启动早期同步 ctx.get() 会拿到未激活的服务 = undefined;
  // 必须用 ctx.inject 等服务就绪后再执行(与 cost-meter 宿主同款模式)。
  ctx.inject(['subprocess', 'webServer'], (inner) => {
    const subprocess = inner.subprocess
    const webServer = inner.webServer
    log('inject fired; subprocess=' + (subprocess !== undefined) + ' webServer=' + (webServer !== undefined))

    let settled = false
    let resolvePort
    const portPromise = new Promise((resolve) => { resolvePort = resolve })
    const settle = (port, detail) => { if (!settled) { settled = true; resolvePort({ port, detail }); log('settled port=' + port + ' detail=' + detail) } }

    let handle = null
    try {
      handle = subprocess.spawn({
        argv: [process.execPath, '-e', SCRIPT, '8799'],
        cwd: '/tmp',
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        graceMs: 2000,
      })
      log('spawned pid=' + handle.pid + ' execPath=' + process.execPath)
      let buf = ''
      handle.stdout.on('data', (chunk) => {
        buf += String(chunk)
        const m = /LISTENING (\d+)/.exec(buf)
        if (m) settle(Number(m[1]), null)
      })
      handle.stderr.on('data', (chunk) => { log('proxy stderr: ' + String(chunk).slice(0, 500)) })
      handle.done.then((outcome) => {
        log('proxy done exitCode=' + outcome.exitCode + ' signal=' + outcome.signal)
        if (!/LISTENING (\d+)/.test(buf)) settle(null, 'proxy exited: ' + buf.slice(-300))
      }).catch((e) => { log('proxy done rejected: ' + String(e)); settle(null, String(e && e.message || e)) })
    } catch (e) {
      log('spawn threw: ' + String(e && e.message || e))
      settle(null, String(e && e.message || e))
    }

    let removeRoute = null
    try {
      removeRoute = webServer.register({
        kind: 'exact',
        path: '/dsw-proxy-port',
        handler: async (req, res) => {
          const r = await portPromise
          const body = JSON.stringify({
            url: r && r.port ? 'http://127.0.0.1:' + r.port + '/' : null,
            detail: r ? r.detail : null,
          })
          try {
            res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
            res.end(body)
          } catch (e) { /* noop */ }
        },
      })
      log('route registered /dsw-proxy-port')
    } catch (e) {
      log('route register threw: ' + String(e && e.message || e))
    }

    return () => {
      settle(null, 'plugin stopped')
      if (removeRoute) removeRoute()
      if (handle) handle.terminate()
      log('cleaned up')
    }
  })
}
