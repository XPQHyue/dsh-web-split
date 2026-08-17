/**
 * dsh-web-split 宿主插件。
 *
 * 职责:
 *  1. 经 `ctx.shell`(bash 通道)启动一个 node 子进程反向代理,监听
 *     127.0.0.1 上的一个动态端口(heredoc 传脚本,零转义问题);
 *  2. 代理把 chat.deepseek.com 变为可 iframe 嵌入:
 *       - 剥掉 content-security-policy / x-frame-options / HSTS;
 *       - 改写 cookie(Domain/Secure/SameSite)→ 本机同域;
 *       - fe-static 资源改走 /festatic 同源路径 + 剥 SRI/crossorigin
 *         (fe-static 的 CORS 只放行 *.deepseek.com,否则脚本跨域加载失败);
 *       - main.js 环境补丁:让 127.0.0.1 命中 production 分支
 *         (原 switch 对未知主机名直接 throw,导致"页面资源加载异常");
 *       - 流式透传 SSE(聊天流式输出不受影响)。
 *  3. 实际监听端口经 webServer 路由 `/dsw-proxy-port` 暴露给客户端
 *     (客户端 fetch 同源路径即可,无需 Typert RPC)。
 *
 * 生命周期:apply 返回清理函数 —— 杀掉代理子进程、停止轮询、注销路由。
 */

export const name = 'dsh-web-split'

// 代理脚本(嵌入 heredoc,经 node - 从 stdin 执行)。
// 注意:脚本内不使用反引号 / ${ / \n 字面量 / 正则,避免多层转义出错。
const SCRIPT = `
const http=require('node:http'),https=require('node:https');
let PORT=Number(process.argv[2]||0);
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
server.listen(PORT,'127.0.0.1',function(){PORT=server.address().port;console.log('LISTENING '+PORT)});
`

export function apply(ctx) {
  const shell = ctx.get('shell')
  const timer = ctx.get('timer')
  const webServer = ctx.get('webServer')
  if (shell === undefined || timer === undefined || webServer === undefined) return

  let settled = false
  let resolvePort
  const portPromise = new Promise((resolve) => { resolvePort = resolve })
  const settle = (port, detail) => { if (!settled) { settled = true; resolvePort({ port, detail }) } }

  let proc = null
  let poll = null
  try {
    const command = "node - 0 <<'DSEOF'\n" + SCRIPT + "\nDSEOF"
    const spec = shell.resolve({ command, workdir: '/tmp' })
    proc = shell.start(spec)
    let buf = ''
    poll = timer.interval(() => {
      try {
        const read = proc.readOutput()
        buf += read.delta
        const m = /LISTENING (\d+)/.exec(buf)
        if (m) settle(Number(m[1]), null)
        else if (proc.status !== 'running') settle(null, 'proxy exited: ' + buf.slice(-300))
      } catch (e) { settle(null, String(e && e.message || e)) }
    }, 250)
    proc.done.then(() => {
      try { if (!/LISTENING (\d+)/.test(buf)) settle(null, 'proxy exited early: ' + buf.slice(-300)) } catch (e) { /* noop */ }
    }).catch(() => { /* noop */ })
  } catch (e) {
    settle(null, String(e && e.message || e))
  }

  // 暴露代理地址给客户端:同源路由,客户端 fetch('/dsw-proxy-port') 即得。
  const removeRoute = webServer.register({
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

  return () => {
    settle(null, 'plugin stopped')
    if (poll) poll()
    if (proc) proc.kill()
    removeRoute()
  }
}
