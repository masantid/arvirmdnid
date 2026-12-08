const http=require('http'),fs=require('fs'),path=require('path');
const types={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml'};
http.createServer((req,res)=>{
  let p=path.join(__dirname,req.url.split('?')[0]==='/'?'index.html':req.url.split('?')[0]);
  if(!p.startsWith(__dirname)||!fs.existsSync(p)||fs.statSync(p).isDirectory())p=path.join(__dirname,'index.html');
  res.writeHead(200,{'Content-Type':types[path.extname(p)]||'application/octet-stream','Cache-Control':'no-cache, no-store, must-revalidate'});
  fs.createReadStream(p).pipe(res);
}).listen(process.env.PORT||3000,'0.0.0.0');
