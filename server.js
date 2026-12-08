const http=require('http'),fs=require('fs'),path=require('path');
const PORT=process.env.PORT||3000;
const SYSTEM=process.env.SYSTEM_PROMPT||'Kamu adalah arvirmdn ai, asisten AI milik arvirmdnid. Jawab dengan ramah, singkat, dan jelas. Pakai bahasa yang dipakai pengguna (default Bahasa Indonesia).';

// Penyedia AI dari Railway Variables: GROQ_API_KEY dan/atau GEMINI_API_KEY
function providers(){
  const o={};
  if(process.env.GROQ_API_KEY) o.groq={url:'https://api.groq.com/openai/v1/chat/completions',key:process.env.GROQ_API_KEY,model:process.env.GROQ_MODEL||'llama-3.3-70b-versatile'};
  if(process.env.GEMINI_API_KEY) o.gemini={url:'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',key:process.env.GEMINI_API_KEY,model:process.env.GEMINI_MODEL||'gemini-2.5-flash'};
  return o;
}

// Batas pemakaian: per IP (20 pesan / 10 menit) dan total harian
const hits=new Map();let day=new Date().toDateString(),total=0;
const DAILY=+process.env.DAILY_LIMIT||500;
function limited(ip){
  const now=Date.now(),a=(hits.get(ip)||[]).filter(t=>now-t<600000);
  if(a.length>=20){hits.set(ip,a);return 'Kamu terlalu cepat, coba lagi beberapa menit lagi.';}
  if(new Date().toDateString()!==day){day=new Date().toDateString();total=0;}
  if(total>=DAILY) return 'Kuota AI hari ini sudah habis, coba lagi besok.';
  a.push(now);hits.set(ip,a);total++;return null;
}
setInterval(()=>hits.clear(),3600000).unref();

function json(res,code,obj){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(obj));}

async function chat(req,res){
  const all=providers(),names=Object.keys(all);
  if(!names.length) return json(res,500,{error:'AI belum diaktifkan. Isi GROQ_API_KEY atau GEMINI_API_KEY di Railway Variables.'});
  const ip=(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim();
  let body='';
  for await(const c of req){body+=c;if(body.length>20000) return json(res,413,{error:'Pesan terlalu besar.'});}
  let msgs,want;
  try{const j=JSON.parse(body);msgs=j.messages;want=j.provider}catch{return json(res,400,{error:'Format salah.'})}
  if(want&&!all[want]) return json(res,400,{error:'Mode '+want+' belum diaktifkan di server.'});
  const p=all[want||names[0]];
  if(!Array.isArray(msgs)) return json(res,400,{error:'Format salah.'});
  msgs=msgs.filter(m=>m&&(m.role==='user'||m.role==='assistant')&&typeof m.content==='string')
           .map(m=>({role:m.role,content:m.content.slice(0,1000)})).slice(-10);
  if(!msgs.length||msgs[msgs.length-1].role!=='user') return json(res,400,{error:'Pesan kosong.'});
  const lim=limited(ip);if(lim) return json(res,429,{error:lim});
  try{
    const r=await fetch(p.url,{method:'POST',signal:AbortSignal.timeout(30000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+p.key},
      body:JSON.stringify({model:p.model,max_tokens:600,messages:[{role:'system',content:SYSTEM},...msgs]})});
    if(!r.ok){console.error('AI error',r.status,(await r.text()).slice(0,300));
      return json(res,502,{error:r.status===429?'AI sedang sibuk, coba lagi sebentar.':'AI sedang bermasalah, coba lagi nanti.'});}
    const d=await r.json();
    json(res,200,{reply:(d.choices?.[0]?.message?.content||'').trim()||'(tidak ada jawaban)'});
  }catch(e){console.error(e);json(res,502,{error:'AI tidak merespons, coba lagi.'});}
}

http.createServer((req,res)=>{
  const url=req.url.split('?')[0];
  if(url==='/api/chat'&&req.method==='POST') return chat(req,res);
  if(url==='/api/providers') return json(res,200,{available:Object.keys(providers())});
  // hanya index.html yang disajikan, file server tidak ikut terbuka
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache, no-store, must-revalidate'});
  fs.createReadStream(path.join(__dirname,'index.html')).pipe(res);
}).listen(PORT,'0.0.0.0');
