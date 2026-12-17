// 抖音互关好友在线记录 · 公开版后端（Cloudflare Worker + KV）
// 只存用户上传的在线记录 JSON（好友昵称/头像/在线时段），不存任何抖音登录凭证。
// 接口：PUT /api/data?id=<随机ID> 上传；GET /api/data?id=<随机ID> 读取；GET /?id=<随机ID> 看板页。
const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_BYTES = 512 * 1024;

const SEC_HEADERS = { "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, SEC_HEADERS)
  });
}
// 简易限流（单实例内存计数，尽力而为）：防刷 KV 写额度
const rateMap = new Map();
function rateLimited(request, kind, limit) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const key = kind + ":" + ip + ":" + Math.floor(Date.now() / 60000);
  const n = (rateMap.get(key) || 0) + 1;
  rateMap.set(key, n);
  if (rateMap.size > 5000) rateMap.clear();
  return n > limit;
}
function cleanAvatar(v) {
  const a = String(v || "").slice(0, 500);
  return /^https:\/\/[A-Za-z0-9.-]+\//.test(a) ? a : "";
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/data") {
      const id = url.searchParams.get("id") || "";
      if (!ID_RE.test(id)) return json({ error: "bad id" }, 400);
      if (request.method === "DELETE") {
        if (rateLimited(request, "del", 10)) return json({ error: "rate limited" }, 429);
        await env.DOUYIN_KV.delete("data:" + id);
        return json({ ok: true, deleted: true });
      }
      if (request.method === "PUT" || request.method === "POST") {
        if (rateLimited(request, "put", 30)) return json({ error: "rate limited" }, 429);
        const text = await request.text();
        if (text.length > MAX_BYTES) return json({ error: "too large" }, 413);
        let data;
        try { data = JSON.parse(text); } catch (e) { return json({ error: "bad json" }, 400); }
        if (!data || typeof data !== "object" || !Array.isArray(data.sessions) || !Array.isArray(data.friends)) {
          return json({ error: "bad payload" }, 400);
        }
        // 只保留看板需要的字段，杜绝误传凭证类字段落库
        const clean = {
          updatedAt: Date.now(),
          friends: data.friends.slice(0, 200).map(f => ({ name: String((f && f.name) || "?").slice(0, 60), avatar: cleanAvatar(f && f.avatar) })),
          onlineNow: (Array.isArray(data.onlineNow) ? data.onlineNow : []).slice(0, 200).map(s => String(s).slice(0, 120)),
          sessions: data.sessions.slice(0, 3000).map(s => ({
            name: String((s && s.name) || "?").slice(0, 60),
            start: Number(s && s.start) || 0,
            end: Number(s && s.end) || 0,
            ongoing: !!(s && s.ongoing)
          })).filter(s => s.start && s.end && s.end >= s.start)
        };
        await env.DOUYIN_KV.put("data:" + id, JSON.stringify(clean), { expirationTtl: 180 * 24 * 3600 });
        return json({ ok: true });
      }
      if (request.method === "GET") {
        if (rateLimited(request, "get", 120)) return json({ error: "rate limited" }, 429);
        const v = await env.DOUYIN_KV.get("data:" + id);
        if (!v) return json({ error: "not found" }, 404);
        return new Response(v, { headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, SEC_HEADERS) });
      }
      return json({ error: "method" }, 405);
    }

    if (url.pathname === "/about") {
      return new Response(ABOUT_HTML, { headers: Object.assign({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" }, SEC_HEADERS) });
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new Response(DASHBOARD_HTML, { headers: Object.assign({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache",
        "Content-Security-Policy": "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'" }, SEC_HEADERS) });
    }
    return json({ error: "not found" }, 404);
  }
};

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<script>
  ['gesturestart','gesturechange','gestureend'].forEach(function(t){
    document.addEventListener(t,function(e){e.preventDefault()},{passive:false});
  });
  document.addEventListener('touchmove',function(e){
    if(e.touches.length>1)e.preventDefault();
  },{passive:false});
</script>
<title>抖音互关好友在线记录</title>
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="抖音在线记录">
<style>
  :root{--bg:#0b0d12;--card:#161a23;--card2:#1d2230;--text:#eef1f6;--muted:#8b93a7;--green:#34c759;--pink:#fe2c55;--line:#262c3d}
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{touch-action:pan-x pan-y}
  body{background:var(--bg);color:var(--text);font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;padding:20px 16px 40px;max-width:720px;margin:0 auto}
  h1{font-size:22px;font-weight:700}
  .sub{color:var(--muted);font-size:13px;margin-top:6px}
  .online{display:flex;flex-wrap:wrap;gap:8px;margin-top:18px}
  .chip2{background:var(--card);border:1px solid var(--line);border-radius:999px;padding:8px 14px;font-size:14px;display:flex;align-items:center;gap:7px}
  .dot{width:9px;height:9px;border-radius:50%;background:#4a5165;flex:none}
  .dot.on{background:var(--green);box-shadow:0 0 8px var(--green)}
  .day{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:18px 16px 8px;margin-top:16px}
  .day h2{font-size:16px;margin-bottom:6px}
  .person{padding:12px 0;border-top:1px solid var(--line)}
  .person:first-of-type{border-top:0}
  .av{width:40px;height:40px;border-radius:50%;object-fit:cover;background:#1d2230;flex:none}
  .avwrap{position:relative;flex:none}
  .avwrap .dot{position:absolute;right:-1px;bottom:-1px;border:2px solid var(--card)}
  .chip2 .av{width:18px;height:18px}
  .datenav{display:flex;align-items:center;justify-content:space-between;margin:0 0 12px}
  .datenav button{background:#1d2230;color:var(--text);border:1px solid var(--line);border-radius:10px;padding:8px 14px;font-size:14px}
  .datenav button:disabled{opacity:.35}
  .datenav .dl{font-size:17px;font-weight:700}
  .prow{display:flex;align-items:center;gap:8px;padding:12px 2px;cursor:pointer}
  .prow .nm{font-size:17px;font-weight:600}
  .prow .st{font-size:12px;color:var(--muted)}
  .prow .st.on{color:#34c759}
  .prow .tt{margin-left:auto;color:var(--muted);font-size:14px}
  .prow .tt b{color:var(--text)}
  .prow .arr{color:var(--muted);transition:transform .2s}
  .person.open .arr{transform:rotate(90deg)}
  .pbody{display:none}
  .person.open .pbody{display:block}
  .more{display:block;width:100%;margin-top:4px;padding:9px;border-radius:11px;border:1px solid #34c759;background:#173c26;color:#34c759;font-size:14px;font-weight:600}
  .sessions{margin-top:8px;color:var(--muted);font-size:13px;line-height:1.9}
  .sessions b{color:var(--text);font-weight:500}
  .schip{display:inline-block;background:#1d2230;border:1px solid var(--line);border-radius:9px;padding:3px 9px;margin:0 6px 6px 0}
  .empty{color:var(--muted);text-align:center;padding:40px 0;font-size:14px;line-height:1.8}
  .foot{color:#565f75;font-size:12px;text-align:center;margin-top:24px;line-height:1.8}
</style>
</head>
<body>
<h1>抖音互关好友在线记录</h1>
<button id="rfBtn" onclick="doRefresh()" style="float:right;background:#1d2230;color:#eef1f6;border:1px solid #262c3d;border-radius:10px;padding:8px 14px;font-size:14px">⟳ 刷新</button>
<div class="sub" id="updated">加载中…</div>
<div class="online" id="online"></div>
<div id="days"></div>
<div class="foot">每 1 分钟轮询 · 在线判定为最近活跃 ≤5 分钟 · 时长误差约 ±几分钟<br>把本页添加到主屏幕，以后点图标就能看<br><a href="#" onclick="deleteData();return false" style="color:#8b93a7">删除我的全部记录</a></div>
<script>
function pad(n){return String(n).padStart(2,'0')}
function hm(ts){var d=new Date(ts);return pad(d.getHours())+':'+pad(d.getMinutes())}
function dur(sec){sec=Math.max(0,Math.round(sec));var h=Math.floor(sec/3600),m=Math.floor(sec%3600/60);return h>0?h+'小时'+m+'分钟':m+'分钟'}
function dayKey(ts){var d=new Date(ts);return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())}
function esc(s){return String(s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
var ID=new URLSearchParams(location.search).get('id')||localStorage.getItem('douyin_pub_id')||'';
if(ID)localStorage.setItem('douyin_pub_id',ID);
async function deleteData(){if(!ID)return;if(!confirm('确定删除你的全部在线记录吗？删了不能恢复。'))return;try{var r=await fetch('/api/data?id='+encodeURIComponent(ID),{method:'DELETE'});if(r.ok){localStorage.removeItem('douyin_pub_id');document.getElementById('updated').textContent='已删除。插件还在运行的话，1 分钟后会重新生成记录；想彻底停用请关掉插件。';document.getElementById('online').innerHTML='';document.getElementById('days').innerHTML=''}else alert('删除失败，稍后再试')}catch(e){alert('删除失败，稍后再试')}}
async function doRefresh(){var b=document.getElementById('rfBtn');b.textContent='刷新中…';b.disabled=true;await load();b.textContent='✓ 已刷新';setTimeout(function(){b.textContent='⟳ 刷新';b.disabled=false},1200)}
async function load(){
  if(!ID){document.getElementById('updated').textContent='链接里缺少专属 ID，请从插件通知点进来';return}
  try{
    var r=await fetch('/api/data?id='+encodeURIComponent(ID));
    if(r.status===404){document.getElementById('updated').textContent='还没有数据：确认插件已打开、已扫码登录抖音网页版，等 1 分钟再刷新';return}
    if(!r.ok)throw new Error(r.status);
    render(await r.json());
  }catch(e){document.getElementById('updated').textContent='数据加载失败（'+e.message+'），稍后再试'}
}
function clockSVG(segs,dayStart){
  var C=130,R=88,W=15;
  function arc(start,end){
    var a0=((start-dayStart)/86400000)*Math.PI*2-Math.PI/2;
    var a1=((end-dayStart)/86400000)*Math.PI*2-Math.PI/2;
    if(a1-a0<0.02)a1=a0+0.02;
    var x0=C+Math.cos(a0)*R,y0=C+Math.sin(a0)*R,x1=C+Math.cos(a1)*R,y1=C+Math.sin(a1)*R;
    var large=(a1-a0)>Math.PI?1:0;
    return 'M'+x0.toFixed(1)+' '+y0.toFixed(1)+' A'+R+' '+R+' 0 '+large+' 1 '+x1.toFixed(1)+' '+y1.toFixed(1);
  }
  var ticks='';
  for(var h=0;h<24;h++){
    var a=(h/24)*Math.PI*2-Math.PI/2,big=h%6===0;
    var r1=R+W/2+3,r2=r1+(big?7:4);
    ticks+='<line x1="'+(C+Math.cos(a)*r1).toFixed(1)+'" y1="'+(C+Math.sin(a)*r1).toFixed(1)+'" x2="'+(C+Math.cos(a)*r2).toFixed(1)+'" y2="'+(C+Math.sin(a)*r2).toFixed(1)+'" stroke="'+(big?'#c8cedc':'#4a5165')+'" stroke-width="'+(big?2:1)+'"/>';
    var lr=R+W/2+20,lx=C+Math.cos(a)*lr,ly=C+Math.sin(a)*lr;
    var lab=big?String(h).padStart(2,'0')+':00':String(h);
    ticks+='<text x="'+lx.toFixed(1)+'" y="'+(ly+4).toFixed(1)+'" fill="'+(big?'#eef1f6':'#8b93a7')+'" font-size="'+(big?12:10)+'" '+(big?'font-weight="700"':'')+' text-anchor="middle">'+lab+'</text>';
  }
  var total=segs.reduce(function(s,e){return s+e.end-e.start},0)/1000;
  var arcs=segs.map(function(e){return '<path d="'+arc(e.start,e.end)+'" fill="none" stroke="#34c759" stroke-width="'+W+'"/>'}).join('');
  return '<div style="display:flex;justify-content:center"><svg viewBox="0 0 260 260" style="width:78%;max-width:300px">'+
    '<circle cx="'+C+'" cy="'+C+'" r="'+R+'" fill="none" stroke="#1d2230" stroke-width="'+W+'"/>'+ticks+arcs+
    '<text x="'+C+'" y="'+(C-4)+'" fill="#eef1f6" font-size="24" font-weight="700" text-anchor="middle">'+dur(total)+'</text>'+
    '<text x="'+C+'" y="'+(C+19)+'" fill="#8b93a7" font-size="11" text-anchor="middle">共 '+segs.length+' 次 · 00:00 → 24:00</text></svg></div>';
}
function render(data){window.__lastData=data;
  document.getElementById('updated').textContent='数据更新于 '+new Date(data.updatedAt).toLocaleString('zh-CN',{hour12:false});
  var onlineNames=(data.onlineNow||[]).map(function(s){return s.split('（')[0]});
  var friendList=(data.friends||[]).map(function(f){return typeof f==='string'?{name:f,avatar:''}:f});
  window.__avatars={};friendList.forEach(function(f){if(f.avatar)window.__avatars[f.name]=f.avatar});
  document.getElementById('online').innerHTML=friendList.map(function(f){
    var on=onlineNames.indexOf(f.name)>=0;
    return '<span class="chip2">'+(f.avatar?'<img class="av" src="'+esc(f.avatar)+'" alt="">':'<span class="dot'+(on?' on':'')+'"></span>')+esc(f.name)+(on?' · 在线':'')+'</span>';
  }).join('');
  var byName={};
  (data.sessions||[]).slice().sort(function(a,b){return a.start-b.start}).forEach(function(e){
    var arr=byName[e.name]=byName[e.name]||[];var last=arr[arr.length-1];
    if(last&&e.start-last.end<=600000){last.end=Math.max(last.end,e.end);last.ongoing=last.ongoing||e.ongoing}
    else arr.push({name:e.name,start:e.start,end:e.end,ongoing:!!e.ongoing});
  });
  var days={};
  Object.keys(byName).forEach(function(n){byName[n].forEach(function(e){
    var cur=e.start;
    while(cur<e.end){
      var d=new Date(cur);var mid=new Date(d.getFullYear(),d.getMonth(),d.getDate()+1).getTime();
      var segEnd=Math.min(e.end,mid);var dk=dayKey(cur);
      days[dk]=days[dk]||{};(days[dk][e.name]=days[dk][e.name]||[]).push({start:cur,end:segEnd,ongoing:e.ongoing&&segEnd===e.end});
      cur=segEnd;
    }
  })});
  var keys=Object.keys(days).sort().reverse();
  if(!keys.length){document.getElementById('days').innerHTML='<div class="empty">暂无记录<br>有人上线又下线后这里会出现</div>';return}
  if(window.__dayIdx==null||window.__dayIdx>=keys.length)window.__dayIdx=0;
  var dk0=keys[window.__dayIdx];var pp=dk0.split('-');
  var nav='<div class="datenav"><button '+(window.__dayIdx>=keys.length-1?'disabled':'')+' onclick="window.__dayIdx++;render(window.__lastData)">‹ 前一天</button>'+
    '<span class="dl">'+(+pp[1])+'月'+(+pp[2])+'日</span>'+
    '<button '+(window.__dayIdx<=0?'disabled':'')+' onclick="window.__dayIdx--;render(window.__lastData)">后一天 ›</button></div>';
  var names=Object.keys(days[dk0]).sort(function(a,b){
    function t(n){return days[dk0][n].reduce(function(s,e){return s+e.end-e.start},0)}
    return t(b)-t(a)});
  var dayStart=new Date(dk0+'T00:00:00').getTime();
  document.getElementById('days').innerHTML=nav+'<section class="day"><h2>'+(+pp[1])+'月'+(+pp[2])+'日</h2>'+names.map(function(name){
    var segs=days[dk0][name].sort(function(a,b){return a.start-b.start});
    var total=segs.reduce(function(s,e){return s+e.end-e.start},0)/1000;
    var live=segs.some(function(e){return e.ongoing});
    function chip(e){return '<span class="schip"><b>'+hm(e.start)+'</b> → '+(e.ongoing?'<b>在线中</b>':'<b>'+hm(e.end)+'</b>')+'（'+dur((e.end-e.start)/1000)+'）</span>'}
    var list=segs.length>8
      ? segs.slice(0,8).map(chip).join('')+'<span class="rest" hidden>'+segs.slice(8).map(chip).join('')+'</span><button class="more" onclick="var r=this.previousElementSibling;var open=r.hidden;r.hidden=!open;this.textContent=open?\\'收起\\':\\'展开全部 '+segs.length+' 次\\'">展开全部 '+segs.length+' 次</button>'
      : segs.map(chip).join('');
    var av=window.__avatars&&window.__avatars[name];
    return '<div class="person"><div class="prow" onclick="this.parentElement.classList.toggle(\\'open\\')">'+
      (av?'<span class="avwrap"><img class="av" src="'+esc(av)+'" alt=""><span class="dot'+(live?' on':'')+'"></span></span>':'<span class="dot'+(live?' on':'')+'"></span>')+
      '<span><div class="nm">'+esc(name)+'</div><div class="st'+(live?' on':'')+'">'+(live?'在线中':'不在线')+'</div></span>'+
      '<span class="tt">合计 <b>'+dur(total)+'</b> · '+segs.length+'次</span><span class="arr">›</span></div>'+
      '<div class="pbody">'+clockSVG(segs,dayStart)+'<div class="sessions">'+list+'</div></div></div>';
  }).join('')+'</section>';
}
load();
document.addEventListener('visibilitychange',function(){if(!document.hidden)load()});
setInterval(load,120000);
</script>
</body>
</html>`;

const ABOUT_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>抖音互关好友在线记录</title>
<style>body{background:#0b0d12;color:#eef1f6;font-family:-apple-system,"PingFang SC",sans-serif;padding:24px 18px;max-width:640px;margin:0 auto;line-height:1.8}h1{font-size:22px}h2{font-size:17px;margin-top:22px}a{color:#fe2c55}.box{background:#161a23;border:1px solid #262c3d;border-radius:14px;padding:14px 16px;word-break:break-all}</style></head>
<body><h1>抖音互关好友在线记录</h1>
<p>记录你的抖音互关好友几点上线、看了多久、几点下线。抖音 App 不用开，Loon 开着就行。</p>
<h2>三步用上</h2><p>1. 在 Loon 里装插件，打开开关<br>2. 浏览器打开 douyin.com（自动桌面版），用抖音 App 扫码登录，点「消息」停半分钟<br>3. 收到「已就绪」通知，点开就是看板，建议添加到主屏幕</p>
<h2>插件链接</h2><div class="box">https://raw.githubusercontent.com/abduallahkhan981-ai/douyin-online-loon/main/DouyinOnlinePublic.plugin</div>
<h2>隐私</h2><p>抖音登录凭证只存你手机本地，不上传。后端只存好友昵称、头像和在线时段。看板链接带你的专属 ID，别外发。记录 180 天自动过期，看板底部可一键删除。</p>
<p><a href="https://github.com/abduallahkhan981-ai/douyin-online-loon/blob/main/README.md">详细教程和常见问题</a></p>
</body></html>`;
