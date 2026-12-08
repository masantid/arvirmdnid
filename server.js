const http=require('http'),fs=require('fs'),path=require('path');
const PORT=process.env.PORT||3000;
const SYSTEM=process.env.SYSTEM_PROMPT||'Kamu adalah arvirmdn ai, asisten AI milik arvirmdnid. Jawab dengan ramah, singkat, dan jelas. Pakai bahasa yang dipakai pengguna (default Bahasa Indonesia).';

const clean=v=>String(v).trim().replace(/^["']|["']$/g,'');
// Penyedia AI: Gemini (kunci di Railway Variables: GEMINI_API_KEY)
function providers(){
  const o={};
  if(process.env.GEMINI_API_KEY) o.gemini={url:'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',key:clean(process.env.GEMINI_API_KEY),model:process.env.GEMINI_MODEL||'gemini-3.5-flash-lite'};
  return o;
}

// Batas pemakaian: per IP (20 pesan / 10 menit) dan total harian
const hits=new Map(),imgHits=new Map();let day=new Date().toDateString(),total=0;
const DAILY=+process.env.DAILY_LIMIT||500;
function limited(ip,img){
  if(img){const n=Date.now(),b=(imgHits.get(ip)||[]).filter(t=>n-t<600000);if(b.length>=6){imgHits.set(ip,b);return 'Batas kirim gambar tercapai, coba lagi beberapa menit lagi.';}b.push(n);imgHits.set(ip,b);}
  const now=Date.now(),a=(hits.get(ip)||[]).filter(t=>now-t<600000);
  if(a.length>=20){hits.set(ip,a);return 'Kamu terlalu cepat, coba lagi beberapa menit lagi.';}
  if(new Date().toDateString()!==day){day=new Date().toDateString();total=0;}
  if(total>=DAILY) return 'Kuota AI hari ini sudah habis, coba lagi besok.';
  a.push(now);hits.set(ip,a);total++;return null;
}
setInterval(()=>{hits.clear();imgHits.clear()},3600000).unref();

function json(res,code,obj){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(obj));}

async function chat(req,res){
  const all=providers(),names=Object.keys(all);
  if(!names.length) return json(res,500,{error:'AI belum diaktifkan. Isi GEMINI_API_KEY di Railway Variables.'});
  const ip=(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim();
  let body='';
  for await(const c of req){body+=c;if(body.length>1600000) return json(res,413,{error:'Pesan atau gambar terlalu besar.'});}
  let msgs,want;
  try{const j=JSON.parse(body);msgs=j.messages;want=j.provider}catch{return json(res,400,{error:'Format salah.'})}
  if(want&&!all[want]) return json(res,400,{error:'Mode '+want+' belum diaktifkan di server.'});
  const p=all[want||names[0]];
  if(!Array.isArray(msgs)) return json(res,400,{error:'Format salah.'});
  const IMG=/^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+\/=]+$/;
  msgs=msgs.filter(m=>m&&(m.role==='user'||m.role==='assistant')&&typeof m.content==='string')
           .map(m=>({role:m.role,content:m.content.slice(0,1000),image:typeof m.image==='string'?m.image:null})).slice(-10);
  if(!msgs.length||msgs[msgs.length-1].role!=='user') return json(res,400,{error:'Pesan kosong.'});
  const last=msgs[msgs.length-1];
  if(last.image&&(last.image.length>1200000||!IMG.test(last.image))) return json(res,400,{error:'Format atau ukuran gambar tidak didukung.'});
  const hasImg=!!last.image;
  // gambar hanya dikirim untuk pesan terakhir; pesan lama cukup teks (hemat kuota)
  const apiMsgs=msgs.map((m,i)=>(i===msgs.length-1&&m.image)
    ?{role:'user',content:[{type:'text',text:m.content},{type:'image_url',image_url:{url:m.image}}]}
    :{role:m.role,content:m.content});
  const lim=limited(ip,hasImg);if(lim) return json(res,429,{error:lim});
  try{
    const r=await fetch(p.url,{method:'POST',signal:AbortSignal.timeout(30000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+p.key},
      body:JSON.stringify({model:p.model,max_tokens:600,messages:[{role:'system',content:SYSTEM},...apiMsgs]})});
    if(!r.ok){
      const t=(await r.text()).slice(0,300);console.error('AI error',want||names[0],r.status,t);
      const msg={401:'API key tidak valid. Cek lagi key di Railway Variables.',403:'API key ditolak atau tidak punya akses.',
        404:'Model tidak ditemukan. Isi GEMINI_MODEL dengan nama model yang masih aktif.',
        400:'Permintaan ditolak penyedia AI (kemungkinan nama model salah).',429:'AI sedang sibuk atau kuota gratis habis, coba lagi sebentar.'}[r.status]||('AI sedang bermasalah (kode '+r.status+'), coba lagi nanti.');
      return json(res,502,{error:msg+(process.env.DEBUG?' ['+r.status+'] '+t:'')});}
    const d=await r.json();
    json(res,200,{reply:(d.choices?.[0]?.message?.content||'').trim()||'(tidak ada jawaban)'});
  }catch(e){console.error(e);json(res,502,{error:'AI tidak merespons, coba lagi.'});}
}


async function diagnose(res){
  const all=providers(),out={v:6,providers:Object.keys(all),tests:{}};
  for(const [n,p] of Object.entries(all)){
    try{
      const r=await fetch(p.url,{method:'POST',signal:AbortSignal.timeout(20000),headers:{'Content-Type':'application/json',Authorization:'Bearer '+p.key},
        body:JSON.stringify({model:p.model,max_tokens:20,messages:[{role:'user',content:'Say hi'}]})});
      const t=await r.text();out.tests[n]={model:p.model,status:r.status,body:t.slice(0,400)};
      if(!r.ok){try{const m=await fetch(p.url.replace('/chat/completions','/models'),{headers:{Authorization:'Bearer '+p.key},signal:AbortSignal.timeout(15000)});
        const j=await m.json();out.tests[n].models=(j.data||[]).map(x=>x.id).slice(0,40);}catch(e){out.tests[n].models='gagal: '+e.message}}
    }catch(e){out.tests[n]={model:p.model,error:String(e.cause&&e.cause.code||e.message)}}
  }
  json(res,200,out);
}

http.createServer((req,res)=>{
  const url=req.url.split('?')[0];
  if(url==='/api/chat'&&req.method==='POST') return chat(req,res);
  if(url==='/api/test'&&process.env.DEBUG) return diagnose(res);
  if(url==='/api/providers') return json(res,200,{available:Object.keys(providers()),v:6});
  // hanya index.html yang disajikan, file server tidak ikut terbuka
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache, no-store, must-revalidate'});
  fs.createReadStream(path.join(__dirname,'index.html')).pipe(res);
}).listen(PORT,'0.0.0.0');
