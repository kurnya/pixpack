// @ts-nocheck
// UI Pixpack. Proyek, folder, dan file nyata di disk lewat api.js. Akan dipecah bertahap menjadi modul.
import * as api from './api.js';
const $=id=>document.getElementById(id);
const esc=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const size=b=>!b?'0 KB':b>1048576?(b/1048576).toFixed(2)+' MB':Math.max(1,Math.round(b/1024))+' KB';
const ext=n=>n.split('.').pop().toLowerCase();
const IC={pen:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-4-4L4 16v4Zm9.5-13.5 4 4"/></svg>',eye:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>',del:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7h15M10 7V4.8h4V7m-7.5 0 .8 12.2c.1 1 .9 1.8 1.9 1.8h5.6c1 0 1.8-.8 1.9-1.8L17.5 7M10.2 11v6m3.6-6v6"/></svg>'};
const folderIcon='<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h3.6l2 2h7.4A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z" opacity=".55"/></svg>';
const treeIcon='<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M3.5 2 6.5 5l-3 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const clean=s=>s.replace(/[\\/:*?"<>|]/g,'').trim();
const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
const baseName=p=>p.replace(/[\\/]+$/,'').split(/[\\/]/).pop();
const parentDir=p=>p.replace(/[\\/]+$/,'').replace(/[\\/][^\\/]*$/,'');
let driveRoots=[];
const underRoot=p=>driveRoots.some(r=>p.toLowerCase().startsWith(r.toLowerCase()));
const isDrivePath=p=>/^[A-Za-z]:\\(My Drive|Drive Saya|Shared drives|Drive bersama|Google Drive)(\\|$)/i.test(p)||/\\Google Drive(\\|$)/i.test(p)||underRoot(p);

/* ---------- penyimpanan pengaturan dan daftar proyek ---------- */
const KEY='pixpack-state';
const saved=(()=>{try{return JSON.parse(localStorage.getItem(KEY)||'{}')}catch{return{}}})();
const settings=Object.assign({drive:'G:\\My Drive',local:'D:\\Proyek'},saved.settings);
const mkProject=(name,root,id)=>({id:id||String(Date.now())+Math.random().toString(36).slice(2,6),name,root:root.replace(/[\\/]+$/,''),drive:isDrivePath(root),folders:[],files:[],openMap:{},dims:{},loaded:false,error:''});
const projects=(saved.projects||[]).map(p=>mkProject(p.name,p.root,p.id));
if(!api.isTauri&&!projects.length&&!localStorage.getItem(KEY))projects.push(mkProject('Toko Kopi','D:\\Contoh\\Toko Kopi'));
let P=projects.find(p=>p.id===saved.last)||projects[0]||null;
function persist(){try{localStorage.setItem(KEY,JSON.stringify({projects:projects.map(p=>({id:p.id,name:p.name,root:p.root})),settings,last:P&&P.id}))}catch{}}

/* ---------- model folder: id = jalur relatif ('a/b'), akar = null ---------- */
const abs=(proj,rel)=>rel?proj.root+'\\'+rel.replace(/\//g,'\\'):proj.root;
const relOf=(proj,a)=>{a=a.replace(/\//g,'\\');return a.toLowerCase().startsWith((proj.root+'\\').toLowerCase())?a.slice(proj.root.length+1).replace(/\\/g,'/'):null};
const rootOf=(proj=P)=>proj._root||(proj._root={id:null,isRoot:true,name:'',get open(){return true},set open(v){}});
const byId=(proj,id)=>id===null?rootOf(proj):proj.folders.find(f=>f.id===id);
const kids=(pid,proj=P)=>proj.folders.filter(f=>f.parent===pid);
const chain=(f,proj=P)=>{const c=[];while(f&&!f.isRoot){c.unshift(f);f=f.parent===null?null:proj.folders.find(x=>x.id===f.parent)}return c};
const fpath=(f,sep=' / ',proj=P)=>chain(f,proj).map(x=>x.name).join(sep);
const subtree=(f,proj=P)=>{const out=[f];for(const k of kids(f.id,proj))out.push(...subtree(k,proj));return out};
const depth=f=>chain(f).length-1;
const ordered=(proj=P)=>{const out=[];const walk=pid=>kids(pid,proj).forEach(f=>{out.push(f);walk(f.id)});walk(null);return out};
const parentRel=rel=>rel.includes('/')?rel.slice(0,rel.lastIndexOf('/')):null;
const remapKeys=(proj,from,to)=>{const m=proj.openMap;for(const k of Object.keys(m))if(k===from||k.startsWith(from+'/')){m[to+k.slice(from.length)]=m[k];delete m[k]}};

let destUser=null,F=P?rootOf(P):null,sel=new Set(),fmt='webp',busy=false,prog=null,editing=null,rendering=false;
// ---- mode hapus latar ----
let mode='convert',models=[],dl=null,madeCut=new Set(),madeUp=new Map(),eng=null;
const up=Object.assign({kind:'photo',scale:'4x'},(()=>{try{return JSON.parse(localStorage.getItem('pixpack-up'))||{}}catch{return{}}})());
const saveUp=()=>{try{localStorage.setItem('pixpack-up',JSON.stringify(up))}catch{}};
const isUp=()=>mode==='upscale';
let cur=null,cancelReq=false,fedit=null;const wstate=new Map();
const pctTxt=x=>Math.round(x*100)+'%';
const chipHtml=id=>{const s=wstate.get(id);return `<div class="sub"><span class="chip ${s}">${s==='work'?'<i class="csp"></i><span class="rs">Memproses</span>':s==='done'?'✓ Selesai':'Gagal'}</span></div>`};
function paintRun(){const r=$('prog');if(!r)return;if(!prog){r.hidden=true;return}
 r.hidden=false;const fp=cur&&cur.fp!=null?cur.fp:0,all=Math.min(1,(prog.done+fp)/prog.n);
 $('rname').textContent=cancelReq?'Membatalkan…':cur?cur.name:prog.label+' '+prog.batch+' file';$('cancel').disabled=cancelReq;$('cancel').textContent=cancelReq?'Membatalkan…':'Batal';
 $('rpct').textContent=pctTxt(all);$('rfill').style.width=(all*100)+'%';r.setAttribute('aria-valuenow',Math.round(all*100));
 $('rsub').textContent=(cur||prog.batch===1?`File ${Math.min(prog.done+1,prog.n)} dari ${prog.n}`:`File ${prog.done+1}–${Math.min(prog.done+prog.batch,prog.n)} dari ${prog.n}`)+(cur&&cur.step?` · ${cur.step}`:'')+(cur&&cur.fp!=null?` · ${pctTxt(cur.fp)}`:'')}
function setChip(id,txt){const el=document.querySelector(`.row[data-drag="${CSS.escape(id)}"] .rs`);if(el)el.textContent=txt}
const startRun=(n,label)=>{prog={i:0,n,done:0,batch:n,label};cur=null;cancelReq=false;api.cancelWork(false);wstate.clear()};
const endRun=()=>{const c=cancelReq;prog=null;cur=null;cancelReq=false;wstate.clear();return c};
const engReady=()=>!!(eng&&eng.have);
const SCALES=[{k:'2x',label:'2×',n:2},{k:'4x',label:'4×',n:4},{k:'8x',label:'8×',n:8},{k:'2k',label:'2K',px:2048,sub:'2048 px'},{k:'4k',label:'4K',px:3840,sub:'3840 px'}];
const MAXMP=150,WEBPMAX=16383;
const curScale=()=>SCALES.find(s=>s.k===up.scale)||SCALES[1];
const dimsOf=f=>{const m=/(\d+)\s*×\s*(\d+)/.exec((P.dims||{})[f.id]||'');return m?[+m[1],+m[2]]:null};
function planUp(w,h,sc,tgt){
 const s=sc.n?sc.n:sc.px/Math.max(w,h);
 if(s<=1.0001)return{skip:`sudah ${sc.label} atau lebih`};
 const w2=Math.round(w*s),h2=Math.round(h*s),mp=w2*h2/1e6,passes=Math.max(1,Math.ceil(Math.log(s)/Math.log(4)-1e-9));
 if(mp>MAXMP)return{err:`hasil ${Math.round(mp)} MP, melebihi batas ${MAXMP} MP`};
 if(tgt==='webp'&&Math.max(w2,h2)>WEBPMAX)return{err:`melebihi batas WebP ${WEBPMAX} px, pilih PNG`};
 return{w2,h2,mp,passes,s}}
const mpTxt=mp=>mp<1?mp.toFixed(1)+' MP':Math.round(mp*10)/10+' MP';
const cut=Object.assign({model:'fast',bg:'transparent',color:'#f6c945',feather:2,crop:false},(()=>{try{return JSON.parse(localStorage.getItem('pixpack-cut'))||{}}catch{return{}}})());
const saveCut=()=>{try{localStorage.setItem('pixpack-cut',JSON.stringify(cut))}catch{}};
const isCut=()=>mode==='cutout';
const fmtOk=k=>!(isCut()&&cut.bg==='transparent'&&(k==='jpg'||k==='bmp'))&&!(isUp()&&k==='ico');
const curModel=()=>models.find(m=>m.id===cut.model);
const modelReady=()=>{const m=curModel();return !!(m&&m.have)};
const mb=b=>Math.round(b/1048576)+' MB';
function paintFormats(){
 if(!fmtOk(fmt))fmt='png';
 $('fmts').innerHTML=Object.entries(FORMATS).map(([k,v])=>`<button data-m="${k}" class="${k===fmt?'on':''}" aria-pressed="${k===fmt}" ${fmtOk(k)?'':'disabled title="Tidak mendukung latar transparan"'}>${v.label}</button>`).join('');
 $('fmtHint').textContent=isCut()||isUp()?'':FORMATS[fmt].hint;$('fmtHint').hidden=isCut()||isUp();$('qWrap').hidden=!FORMATS[fmt].q}
function paintModel(){
 const box=$('model');if(!box)return;
 if(!models.length){box.innerHTML='<span class="mut">Memuat daftar model…</span>';return}
 const m=curModel()||models[0],down=dl&&dl.id===m.id;
 const sel=`<select id="mdlSel" aria-label="Model hapus latar" ${busy||dl?'disabled':''}>${models.map(x=>`<option value="${esc(x.id)}" ${x.id===m.id?'selected':''}>${esc(x.label)}${x.have?'':` (${mb(x.bytes)})`}</option>`).join('')}</select>`;
 let st;
 if(down){const pct=dl.total?Math.round(dl.done/dl.total*100):0;st=`<div class="mrow"><span>Mengunduh… ${dl.total?mb(dl.done)+' dari '+mb(dl.total):''}</span><b>${pct}%</b></div><progress max="1" value="${dl.total?dl.done/dl.total:0}"></progress>`}
 else if(m.have)st=`<div class="mrow"><span class="ok">✓ Siap dipakai, bisa tanpa internet</span><button data-mrm ${busy||dl?'disabled':''}>Hapus model</button></div>`;
 else st=`<div class="mrow"><span class="mut">Belum diunduh, ${mb(m.bytes)}. Cukup sekali.</span><button class="primary" data-mdl ${busy||dl?'disabled':''}>Unduh</button></div>`;
 box.innerHTML=sel+st;box.title=m.hint}
function paintUp(){
 const box=$('engine');if(!box)return;
 if(!eng){box.innerHTML='<span class="mut">Memeriksa mesin upscale…</span>'}
 else{const down=dl&&dl.id==='engine';let st;
  if(down){const pct=dl.total?Math.round(dl.done/dl.total*100):0;st=`<div class="mrow"><span>Mengunduh…</span><b>${pct}%</b></div><progress max="1" value="${dl.total?dl.done/dl.total:0}"></progress>`}
  else if(eng.have)st=`<div class="mrow"><span class="ok">✓ Siap dipakai</span><button data-erm ${busy||dl?'disabled':''}>Hapus</button></div>`;
  else st=`<div class="mrow"><span class="mut">Belum diunduh, ${mb(eng.bytes)}</span><button class="primary" data-edl ${busy||dl?'disabled':''}>Unduh</button></div>`;
  box.innerHTML=st;box.title='Berjalan di GPU lewat Vulkan. Tanpa GPU yang cocok, otomatis memakai prosesor (lebih lambat).'}
 document.querySelectorAll('input[name=upkind]').forEach(r=>r.checked=r.value===up.kind);
 $('scales').innerHTML=SCALES.map(s=>`<button data-sc="${s.k}" class="${s.k===up.scale?'on':''}" aria-pressed="${s.k===up.scale}" ${busy?'disabled':''}>${s.label}<small>${s.sub||'lipat'}</small></button>`).join('');
 const sc=curScale(),picked=P?P.files.filter(f=>sel.has(f.id)):[];
 if(!picked.length){$('upest').innerHTML='<span class="note">Centang file di daftar untuk melihat ukuran hasilnya.</span>';return}
 let ok=0,skip=0,bad=[],first=null;
 for(const f of picked){const d=dimsOf(f);if(!d){continue}const p=planUp(d[0],d[1],sc,fmt);if(p.skip)skip++;else if(p.err)bad.push(`${f.name}: ${p.err}`);else{ok++;if(!first)first={f,d,p}}}
 let h='';
 if(first)h+=`<div class="big"><span>${first.d[0]} × ${first.d[1]}</span><span class="arrow">→</span><b>${first.p.w2} × ${first.p.h2}</b><span>(${mpTxt(first.p.mp)})</span></div>${first.p.passes>1?`<div class="note">${first.p.passes} tahap, lebih lama</div>`:''}`;
 if(skip)h+=`<div class="note">${skip} file dilewati, sudah ${sc.label} atau lebih.</div>`;
 if(bad.length)h+=`<div class="warn">${bad.length} file tidak bisa diproses. ${esc(bad[0])}</div>`;
 if(!first&&!skip&&!bad.length)h='<span class="note">Menghitung ukuran…</span>';
 $('upest').innerHTML=h}
function paintMode(){
 const c=isCut(),u=isUp();
 $('rm').hidden=!c;$('up').hidden=!u;$('ptitle').textContent=u?'Upscale':c?'Hapus latar':'Konversi';
 $('maxw').closest('label').hidden=u;
 document.querySelectorAll('input[name=mode]').forEach(r=>r.checked=r.value===mode);
 document.querySelectorAll('input[name=bg]').forEach(r=>r.checked=r.value===cut.bg);
 $('colorrow').hidden=cut.bg!=='color';$('bgcolor').value=cut.color;$('feather').value=cut.feather;$('fv').textContent=cut.feather;$('crop').checked=cut.crop;
 $('suffix').placeholder=u?'-'+up.scale:c?'-tanpa-latar':'-web';
 ['bgcolor','feather','crop'].forEach(k=>$(k).disabled=busy);$('modes').inert=busy;$('bgopt').inert=busy;
 paintFormats();paintModel();if(u)paintUp();paintRun()}
async function loadEngine(){try{eng=await api.upscaleEngine()}catch(e){eng={have:false,bytes:45474481};say(msg(e),'err')}render()}
async function loadModels(){try{models=await api.modelsList()}catch(e){models=[];say(msg(e),'err')}render()}


async function refresh(proj=P){if(!proj)return;
 try{const r=await api.scan(proj.root);proj.error='';
  proj.folders=r.folders.map(rel=>({id:rel,name:rel.split('/').pop(),parent:parentRel(rel),get open(){return proj.openMap[rel]!==false},set open(v){proj.openMap[rel]=v}}));
  proj.files=r.files.map(x=>({id:x.rel,name:x.rel.split('/').pop(),folder:parentRel(x.rel),size:x.size,url:api.thumb(abs(proj,x.rel))}));
 }catch(e){proj.error=String(e&&e.message||e);proj.folders=[];proj.files=[]}
 proj.loaded=true;
 if(proj===P){const ids=new Set(proj.files.map(f=>f.id));sel=new Set([...sel].filter(i=>ids.has(i)));F=byId(proj,F?F.id:null)||rootOf(proj)}
 render()}

/* ---------- pesan status ---------- */
let flashT,actT;function say(t,tone='ok',act){const e=$('status');e.textContent=t;e.className='foot '+tone+' flash';clearTimeout(flashT);clearTimeout(actT);flashT=setTimeout(()=>e.classList.remove('flash'),700);
if(act){const b=document.createElement('button');b.className='undo';b.textContent=act.label;b.onclick=()=>{b.remove();act.fn()};e.append(b);actT=setTimeout(()=>b.remove(),8000)}}
const msg=e=>String(e&&e.message||e);

const FORMATS={webp:{label:'WebP',q:true,hint:'Kecil dan tetap mendukung transparansi.'},jpg:{label:'JPG',q:true,hint:'Cocok untuk foto. Area transparan menjadi putih.'},png:{label:'PNG',hint:'Tanpa penurunan kualitas, file lebih besar.'},ico:{label:'ICO',hint:'Ikon situs, maksimal 256 px.'},bmp:{label:'BMP',hint:'Tanpa kompresi, file paling besar.'}};

const inFolder=()=>P?P.files.filter(f=>f.folder===F.id):[];
const shown=()=>inFolder().filter(f=>f.name.toLowerCase().includes($('q').value.toLowerCase()));
const sum=a=>a.reduce((s,f)=>s+f.size,0);
const dimText=f=>P.dims[f.id]?P.dims[f.id]:'…';

function render(){rendering=true;try{_render()}finally{rendering=false}focusEdit();focusFileEdit();if(F&&F!==lastF){lastF=F;const on=document.querySelector('#folders .item.on');if(on)on.scrollIntoView({block:'nearest'})}}
let lastF=null;
function _render(){
const none=!P;
$('path').textContent=none?'Belum ada proyek':F.isRoot?P.root:`${P.root}\\${fpath(F,'\\')}`;
$('syncText').textContent=none?'':P.drive?'☁ Di Google Drive':'🖥 Hanya di komputer ini';
$('fhead').classList.toggle('on',!!(F&&F.isRoot));
$('projects').innerHTML=projects.map(p=>`<button class="item ${p===P?'on':''}" data-p="${esc(p.id)}" title="${esc(p.root)}" ${busy&&p!==P?'disabled':''}><i class="drv" title="${p.drive?'Google Drive':'Komputer ini'}" aria-label="${p.drive?'Google Drive':'Komputer ini'}">${p.drive?'☁':'🖥'}</i><span>${esc(p.name)}</span><small>${p.loaded?p.files.length:'…'}</small></button>`).join('');
const bn=$('banner'),cols=$('cols'),list=$('list');
const dis=['add','q','newF','renF','delF','renP','mvP','delP','go','quality','maxw','suffix','dest','delSrc','move','delFiles','clearSel','all'];
if(none){
 $('title').textContent='Pixpack';$('summary').textContent='Belum ada proyek';$('crumbs').hidden=true;cols.hidden=true;$('selbar').hidden=true;bn.hidden=true;
 $('folders').innerHTML='';$('store').innerHTML='<b>Mulai di sini</b>Proyek adalah folder di komputer atau Google Drive Anda.';
 list.innerHTML=`<div class="empty"><b>Belum ada proyek</b>Buat folder proyek baru, atau hubungkan folder yang sudah ada di komputer atau Google Drive.<span style="display:flex;gap:8px"><button class="primary" data-newp>Proyek baru</button><button data-linkp>Hubungkan folder yang ada</button></span></div>`;list.removeAttribute('aria-busy');
 $('convFor').textContent='Buat proyek dulu untuk mulai.';$('total').hidden=true;$('go').textContent='Pilih file dulu';
 dis.forEach(k=>$(k).disabled=true);$('newP').disabled=false;$('set').disabled=false;
 paintMode();
 return}
chain(F).slice(0,-1).forEach(a=>a.open=true);
const counts={};P.files.forEach(f=>counts[f.folder]=(counts[f.folder]||0)+1);
const editBox=(dp,label)=>`<div class="item editing">${folderIcon}<input class="fin" data-fin spellcheck="false" autocomplete="off" aria-label="${label}" value="${esc(editing.value)}" ${editing.err?'aria-invalid="true"':''}></div>`;
const errRow=dp=>`<p class="ferr" style="--d:${dp}" data-ferr ${editing.err?'':'hidden'}>${esc(editing.err||'')}</p>`;
const newRow=pid=>{if(!editing||editing.mode!=='new'||editing.parent!==pid)return'';const dp=pid==null?0:depth(byId(P,pid))+1;return`<div class="trow" style="--d:${dp}"><i class="tog"></i>${editBox(dp,'Nama folder baru')}</div>${errRow(dp)}`};
const tree=pid=>newRow(pid)+kids(pid).map(f=>{const ks=kids(f.id),dp=depth(f),adding=editing&&editing.mode==='new'&&editing.parent===f.id,ren=editing&&editing.mode==='ren'&&editing.fid===f.id,hasKids=ks.length||adding;return`<div class="tnode" role="treeitem" aria-expanded="${hasKids?f.open:''}"><div class="trow" style="--d:${dp}">${hasKids?`<button class="tog ${f.open?'open':''}" data-tog="${esc(f.id)}" aria-label="${f.open?'Ciutkan':'Bentangkan'} ${esc(f.name)}">${treeIcon}</button>`:'<i class="tog"></i>'}${ren?editBox(dp,'Nama baru untuk '+f.name):`<button class="item ${f===F?'on':''}" data-f="${esc(f.id)}" draggable="${!busy&&!editing}" data-fdrag="${esc(f.id)}" ${busy&&f!==F?'disabled':''} ${f===F?'aria-current="true"':''} title="${esc(fpath(f))} (F2 untuk ganti nama)">${folderIcon}<span>${esc(f.name)}</span><small>${counts[f.id]||0}</small></button>`}</div>${ren?errRow(dp):''}${hasKids&&f.open?`<div role="group">${tree(f.id)}</div>`:''}</div>`}).join('');
$('folders').innerHTML=tree(null);
$('store').innerHTML=(P.drive?`<b>☁ Google Drive</b>`:`<b>🖥 Komputer ini</b>`)+`<code>${esc(P.root)}</code>${size(sum(P.files))}${P.drive?'. Sinkron dan akses offline diatur oleh Google Drive for desktop.':', tidak disinkronkan'}<button class="mv" data-move>Pindahkan proyek…</button>`;
const here=inFolder(),files=shown(),max=Math.max(1,...here.map(f=>f.size));
$('title').textContent=F.isRoot?P.name:F.name;
const ch=F.isRoot?[]:chain(F);$('crumbs').innerHTML=`<button data-root>${esc(P.name)}</button><span aria-hidden="true">›</span>`+ch.slice(0,-1).map(a=>`<button data-f="${esc(a.id)}">${esc(a.name)}</button><span aria-hidden="true">›</span>`).join('');$('crumbs').hidden=!!F.isRoot;
const subs=kids(F.id);$('summary').textContent=!P.loaded?'Memuat…':[subs.length?`${subs.length} folder`:'',here.length?`${here.length} gambar, ${size(sum(here))}`:''].filter(Boolean).join(', ')||'Belum ada isi';
cols.hidden=!P.loaded||(!files.length&&!subs.length);
if(!P.loaded){list.setAttribute('aria-busy','true')}else{list.removeAttribute('aria-busy');
 const q=$('q').value;
 list.innerHTML=(files.length||(subs.length&&!q))?(q?'':subs.map(fo=>{const st=subtree(fo),nf=P.files.filter(x=>st.some(t=>t.id===x.folder)),nk=kids(fo.id).length;return`<div class="row frow" data-open="${esc(fo.id)}" data-fdrop="${esc(fo.id)}" draggable="${!busy}" data-fdrag="${esc(fo.id)}" tabindex="0" role="button" aria-label="Buka folder ${esc(fo.name)}"><span></span><div class="file"><div class="fthumb">${folderIcon}</div><div><div class="name">${esc(fo.name)}</div><div class="sub"><span class="info">${[nk?nk+' folder':'',nf.length+' gambar'].filter(Boolean).join(', ')}</span></div></div></div><span></span><span class="dim"></span><div class="size">${size(sum(nf))}</div><div class="rowacts"><span class="go">Buka ›</span></div></div>`}).join(''))+files.map(f=>{const e=ext(f.name);
  return`<div class="row ${sel.has(f.id)?'on':''} ${wstate.get(f.id)==='work'?'working':''}" draggable="${!busy}" data-drag="${esc(f.id)}"><input type="checkbox" data-s="${esc(f.id)}" ${sel.has(f.id)?'checked':''} ${busy?'disabled':''} aria-label="Pilih ${esc(f.name)}"><div class="file"><div class="thumb"><img src="${esc(f.url)}" data-img="${esc(f.id)}" loading="lazy" decoding="async" alt=""></div><div>${fedit&&fedit.id===f.id?`<div class="rn"><input class="rin" data-rin spellcheck="false" autocomplete="off" aria-label="Nama baru untuk ${esc(f.name)}" value="${esc(fedit.value)}"><span class="rext">.${esc(extOf(f.name))}</span></div><p class="ferr rerr" data-rerr ${fedit.err?'':'hidden'}>${esc(fedit.err||'')}</p>`:`<div class="name" title="${esc(f.name)}" data-name="${esc(f.id)}">${esc(f.name)}</div>`}${wstate.has(f.id)?chipHtml(f.id):madeCut.has(f.id)?'<div class="sub"><span class="badge">Latar dihapus</span></div>':madeUp.has(f.id)?`<div class="sub"><span class="badge up">${esc(madeUp.get(f.id))}</span></div>`:''}</div></div><span><span class="tag ${esc(e)}">${esc(e.toUpperCase())}</span></span><span class="dim">${esc(dimText(f))}</span><div class="size">${size(f.size)}<div class="weight"><i style="width:${Math.max(3,f.size/max*100)}%"></i></div></div><div class="rowacts"><button class="ib" data-rn="${esc(f.id)}" ${busy?'disabled':''} title="Ganti nama (F2)" aria-label="Ganti nama ${esc(f.name)}">${IC.pen}</button><button class="ib" data-v="${esc(f.id)}" title="Lihat" aria-label="Lihat ${esc(f.name)}">${IC.eye}</button><button class="ib del" data-del="${esc(f.id)}" ${busy?'disabled':''} title="Hapus" aria-label="Hapus ${esc(f.name)}">${IC.del}</button></div></div>`}).join('')
 :q?`<div class="empty"><b>Tidak ada file dengan nama itu</b>Coba kata lain atau kosongkan pencarian.</div>`:`<div class="empty"><b>${F.isRoot?'Proyek ini masih kosong':'Folder ini masih kosong'}</b>Tambahkan gambar, atau buat subfolder untuk merapikannya.<span style="display:flex;gap:8px"><button class="primary" data-add>Tambah gambar</button><button data-newsub>Buat subfolder</button></span></div>`}
const n=sel.size;
$('selbar').hidden=!n;$('selCount').textContent=`${n} file dipilih`;
$('move').innerHTML='<button><selectedcontent></selectedcontent></button><option value="none" selected>Pindahkan ke folder…</option>'+(F.isRoot?'':`<option value="root">${folderIcon}<span>Tingkat atas proyek</span></option>`)+ordered().filter(f=>f!==F).map(f=>`<option value="${esc(f.id)}" style="padding-left:${10+depth(f)*16}px">${folderIcon}<span>${esc(f.name)}</span><small>${depth(f)?esc(fpath(f)):''}</small></option>`).join('');
$('dest').innerHTML='<button><selectedcontent></selectedcontent></button>'+`<option value="root">${folderIcon}<span>${esc(P.name)}</span><small>${counts[null]||0} file</small></option>`+ordered().map(f=>`<option value="${esc(f.id)}" style="padding-left:${10+depth(f)*16}px">${folderIcon}<span>${esc(depth(f)?fpath(f):f.name)}</span><small>${counts[f.id]||0} file</small></option>`).join('');
const want=destUser&&(destUser==='root'||P.folders.some(f=>f.id===destUser))?destUser:(F.isRoot?'root':F.id);$('dest').value=want;
const picked=P.files.filter(f=>sel.has(f.id));
$('convFor').textContent=n?`${n} file dipilih, ${size(sum(picked))}`:'Centang file di daftar untuk mulai.';
const verb=isUp()?'Upscale':isCut()?'Memproses':'Mengonversi';
$('go').disabled=!n||busy||(isCut()&&(!modelReady()||!!dl))||(isUp()&&(!engReady()||!!dl));
$('go').classList.toggle('busyb',!!prog);$('go').textContent=prog?`${verb} ${prog.i} dari ${prog.n}…`:!n?'Pilih file dulu':isUp()?(engReady()?`Upscale ${n} file ke ${curScale().label}`:'Unduh mesin dulu'):isCut()?(modelReady()?`Hapus latar ${n} file`:'Unduh model dulu'):`Konversi ${n} file ke ${FORMATS[fmt].label}`;
['add','q','newP','renP','mvP','newF','renF','set','quality','maxw','suffix','dest','delSrc','move','delFiles','clearSel'].forEach(k=>$(k).disabled=busy);$('fmts').inert=busy;$('list').dataset.drop='';
const ns=files.filter(f=>sel.has(f.id)).length;$('all').checked=files.length>0&&ns===files.length;$('all').indeterminate=ns>0&&ns<files.length;$('all').disabled=!files.length||busy;
$('delP').disabled=busy;$('delF').disabled=F.isRoot||busy;$('renF').disabled=F.isRoot||busy;$('renF').title=F.isRoot?'Pilih folder dulu untuk mengganti nama':'Ganti nama folder (F2)';$('delF').title=F.isRoot?'Pilih folder dulu untuk menghapus':'Hapus folder';
if(P.error){bn.className='banner warn';bn.innerHTML=`<p>${esc(P.error)}</p><button data-retry>Coba lagi</button>`;bn.hidden=false}else bn.hidden=true;
paintMode()}

// dimensi dibaca dari gambar yang sudah dimuat (tanpa membaca isi file dari sisi Rust)
document.addEventListener('load',e=>{const i=e.target;if(!P||!i.matches||!i.matches('img[data-img]'))return;const t=i.naturalWidth+' × '+i.naturalHeight;P.dims[i.dataset.img]=t;const d=i.closest('.row')&&i.closest('.row').querySelector('.dim');if(d)d.textContent=t},true);

/* ---------- dialog ---------- */
function ask(title,body,ok,fn,danger){const d=$('dlg');d.className='';d.innerHTML=`<h3>${esc(title)}</h3><form>${body}<p class="perr" role="alert"></p><div class="dacts"><button type="button" data-x>Batal</button><button class="${danger?'danger':'primary'}">${esc(ok)}</button></div></form>`;
d.querySelector('[data-x]').onclick=()=>d.close();
const form=d.querySelector('form'),err=d.querySelector('.perr'),okb=d.querySelector('.dacts button:last-child');
form.onsubmit=async e=>{e.preventDefault();if(okb.disabled)return;okb.disabled=true;let r;try{r=await fn(new FormData(form))}catch(x){r=msg(x)}okb.disabled=false;if(typeof r==='string'){err.textContent=r;const n=form.querySelector('[name=n]');if(n){n.setAttribute('aria-invalid','true');n.focus()}return}if(r!==false){d.close();render()}};
form.addEventListener('input',()=>{err.textContent='';form.querySelectorAll('[aria-invalid]').forEach(x=>x.removeAttribute('aria-invalid'))});d.showModal();return d}
const nameField=v=>`<input type="text" name="n" maxlength="60" value="${esc(v)}" aria-label="Nama" placeholder="Nama">`;
const chooseDir=async(start,title)=>{try{return await api.pickDir(start,title)}catch(e){say(msg(e),'err');return null}};

function addProject(name,root){const p=mkProject(name,root);projects.push(p);P=p;F=rootOf(p);sel.clear();$('q').value='';persist();render();refresh(p);return p}
/* ---------- Google Drive for desktop ---------- */
let gd={state:'unknown'};
function setGd(info,pick){gd=info;driveRoots=info.root?[info.root.replace(/[\\/]+$/,'')+'\\']:[];if(info.state==='ready'&&info.path&&(pick||!underRoot(settings.drive)))settings.drive=info.path;
 let ch=false;projects.forEach(p=>{const d=isDrivePath(p.root);if(p.drive!==d){p.drive=d;ch=true}});if(ch)persist()}
async function loadDrive(){try{setGd(await api.driveStatus())}catch{setGd({state:'missing'})}}
const GSTEPS=[['download','Unduh installer','Dari situs resmi Google'],['install','Pasang Drive for desktop','Klik Ya saat Windows meminta izin.'],['signin','Masuk ke akun Google','Masuk di jendela Google Drive yang terbuka.'],['ready','Siap dipakai','']];
function driveWizard(done){
 const d=$('dlg2');d.className='';let cur=0,pct=0,fail='',path='',running=true,off=()=>{};
 const paint=()=>{const idx=cur;d.innerHTML=`<h3>Hubungkan Google Drive</h3><ol class="gsteps">${GSTEPS.map(([k,t,s],i)=>{const st=fail&&i===idx?'err':i<idx||(i===idx&&k==='ready')?'done':i===idx?'on':'';
  const sub=fail&&i===idx?fail:k==='ready'&&i===idx?esc(path):i===idx||(i>idx&&s)?s:'';
  return`<li class="${st}"><i class="gi"></i><div><b>${t}</b>${sub?`<small>${sub}</small>`:''}${k==='download'&&i===idx&&!fail?`<div class="gbar"><i style="width:${pct}%"></i></div>`:''}</div></li>`}).join('')}</ol>
 <div class="dacts">${cur===3?'<button type="button" class="primary" data-ok>Pakai Google Drive</button>':fail?'<a class="lnk" href="https://www.google.com/drive/download/" target="_blank" rel="noopener">Unduh manual</a><button type="button" data-x>Tutup</button><button type="button" class="primary" data-retry>Coba lagi</button>':'<button type="button" data-x>Batal</button>'}</div>`;
  const x=d.querySelector('[data-x]');if(x)x.onclick=()=>{api.driveCancel();off();d.close()};
  const ok=d.querySelector('[data-ok]');if(ok)ok.onclick=()=>{d.close();done&&done()};
  const rt=d.querySelector('[data-retry]');if(rt)rt.onclick=start};
 const start=async()=>{cur=0;pct=0;fail='';paint();off=await api.onDriveStep(e=>{if(e.step==='error'){fail=e.message||'Gagal.';paint();return}
   const i=GSTEPS.findIndex(s=>s[0]===e.step);if(i<0)return;cur=i;if(e.pct!=null)pct=e.pct;if(e.path){path=e.path;setGd({state:'ready',path:e.path,letter:e.letter,root:e.root},true)}paint()});
  try{await api.driveSetup()}catch(err){fail=msg(err);paint()}};
 d.onclose=()=>{off();render()};if(!d.open)d.showModal();start()}

function newProject(startLink){let parent=gd.state==='missing'?settings.local:settings.drive,linked=null;
const dl=ask('Proyek baru',`<div class="opt"><label><input type="radio" name="mode" value="new" ${startLink?'':'checked'}>Folder baru</label><label><input type="radio" name="mode" value="link" ${startLink?'checked':''}>Folder yang ada</label></div>
<div data-new style="display:grid;gap:10px"><div class="lbl">Simpan di</div><div class="opt"><label><input type="radio" name="loc" value="drive" ${gd.state=='missing'?'':'checked'}>☁ Google Drive</label><label><input type="radio" name="loc" value="local" ${gd.state=='missing'?'checked':''}>🖥 Komputer ini</label></div>
<div class="gcard" data-gcard hidden><div><b>Google Drive belum terhubung</b><small>Pixpack bisa memasangnya untuk Anda.</small></div><button type="button" class="primary" data-gconn>Hubungkan</button></div>
<div class="lbl">Nama proyek</div>${nameField('')}<div class="lbl">Folder awal</div><select name="t" aria-label="Folder awal"><button><selectedcontent></selectedcontent></button><option value="none"><span>Kosong:</span> <small>tanpa folder, isi sendiri</small></option><option value="sumber,hasil,logo"><span>Website:</span> <small>sumber, hasil, logo</small></option><option value="mentah,siap-unggah"><span>Media sosial:</span> <small>mentah, siap-unggah</small></option></select>
<div class="lbl">Lokasi</div><div class="locrow"><code data-loc></code><button type="button" data-pick>Ubah…</button></div></div>
<div data-link style="display:grid;gap:10px"><div class="lbl">Folder proyek</div><div class="locrow"><code data-lk>Belum dipilih</code><button type="button" data-pickl>Pilih folder…</button></div><div class="lbl">Nama proyek</div><input type="text" name="ln" maxlength="60" aria-label="Nama proyek" placeholder="Diambil dari nama folder"></div>
<p class="note" data-hint></p>`,'Buat proyek',async d=>{
 if(d.get('mode')==='link'){if(!linked)return'Pilih folder proyek dulu.';if(projects.some(p=>same(p.root,linked)))return'Folder itu sudah menjadi proyek.';addProject(clean(d.get('ln')||'')||baseName(linked),linked);say(`Folder ${linked} dihubungkan sebagai proyek.`);return}
 const n=clean(d.get('n')||'');if(!n)return'Tulis nama proyek dulu.';if(gd.state==='missing'&&d.get('loc')==='drive')return'Hubungkan Google Drive dulu, atau pilih Komputer ini.';const root=parent+'\\'+n;
 if(projects.some(p=>same(p.root,root)))return`Sudah ada proyek di ${root}. Pilih nama atau lokasi lain.`;
 const t=d.get('t');await api.makeDir(root);if(t&&t!=='none')for(const f of t.split(','))await api.makeDir(root+'\\'+f);
 addProject(n,root);say(`Proyek ${n} dibuat di ${root}.`)});
const f=dl.querySelector('form'),hint=dl.querySelector('[data-hint]'),loc=dl.querySelector('[data-loc]'),lk=dl.querySelector('[data-lk]');
const upd=e=>{if(e&&e.target.name==='loc')parent=f.loc.value==='drive'?settings.drive:settings.local;
 const link=f.mode.value==='link';const gm=gd.state==='missing'&&f.loc.value==='drive'&&!link;dl.querySelector('[data-gcard]').hidden=!gm;loc.parentElement.hidden=gm;loc.parentElement.previousElementSibling.hidden=gm;hint.hidden=gm;dl.querySelector('[data-new]').hidden=link;dl.querySelector('[data-link]').hidden=!link;dl.querySelector('.dacts .primary').textContent=link?'Hubungkan folder':'Buat proyek';
 loc.textContent=parent+'\\'+(clean(f.n.value)||'nama proyek');lk.textContent=linked||'Belum dipilih';
 hint.textContent=link?'Folder dipakai apa adanya. Subfolder dan gambar di dalamnya langsung terbaca. Tidak ada yang diubah atau dipindah.':isDrivePath(parent)?'Folder dibuat di dalam Google Drive, jadi disinkronkan oleh Google Drive for desktop.':'Folder dibuat di komputer ini dan tidak ikut tersinkron ke Drive.'};
f.onchange=upd;f.n.oninput=()=>upd();
dl.querySelector('[data-gconn]').onclick=()=>driveWizard(()=>{parent=settings.drive;f.loc.value='drive';upd()});
dl.querySelector('[data-pick]').onclick=async()=>{const p=await chooseDir(parent,'Pilih lokasi proyek');if(p){parent=p.replace(/[\\/]+$/,'');f.loc.value=isDrivePath(parent)?'drive':'local';upd()}};
dl.querySelector('[data-pickl]').onclick=async()=>{const p=await chooseDir(settings.drive,'Pilih folder proyek yang sudah ada');if(p){linked=p.replace(/[\\/]+$/,'');if(!f.ln.value)f.ln.placeholder=baseName(linked);upd()}};
upd()}
$('newP').onclick=()=>newProject(false);
$('renP').onclick=()=>ask('Ganti nama proyek',nameField(P.name)+'<p class="note">Nama folder proyek di disk ikut berubah.</p>','Simpan',async d=>{const n=clean(d.get('n'));if(!n)return'Nama proyek tidak boleh kosong.';if(n===P.name)return;const root=parentDir(P.root)+'\\'+n;if(projects.some(p=>p!==P&&same(p.root,root)))return`Sudah ada proyek di ${root}.`;await api.renamePath(P.root,root);P.name=n;P.root=root;P.drive=isDrivePath(root);persist();refresh(P);say(`Proyek diganti namanya menjadi ${n}.`)});
$('delP').onclick=()=>{const proj=P,nf=proj.files.length,nd=proj.folders.length;ask(`Hapus proyek "${proj.name}"?`,`<p>Folder proyek beserta isinya (${[nd?nd+' subfolder':'',nf+' gambar'].filter(Boolean).join(' dan ')}) dipindahkan ke Recycle Bin. Bisa dikembalikan dari sana.</p><code class="pathbox">${esc(proj.root)}</code>`,'Hapus proyek',async()=>{await api.trashPaths([proj.root]);say(`Proyek ${proj.name} dihapus. Foldernya dipindahkan ke Recycle Bin.`);projects.splice(projects.indexOf(proj),1);P=projects[0]||null;F=P?rootOf(P):null;sel.clear();$('total').hidden=true;persist()},true)};

/* ---------- folder: edit inline ---------- */
function nameErr(n,pid,except){if(!n)return'Nama folder tidak boleh kosong.';if(/[\\/:*?"<>|]/.test(n))return'Nama tidak boleh memuat \\ / : * ? " < > |';if(kids(pid).some(f=>f.id!==except&&f.name.toLowerCase()===n.toLowerCase()))return`Folder ${n} sudah ada di sini.`;return''}
function startNew(pid){if(busy||!P)return;const par=pid===null?null:byId(P,pid);if(par)par.open=true;editing={mode:'new',parent:pid??null,value:'',err:''};render()}
function startRen(f){if(busy||!f||f.isRoot)return;editing={mode:'ren',fid:f.id,value:f.name,err:'',fresh:true};render()}
function focusEdit(){const fi=document.querySelector('[data-fin]');if(!fi||document.activeElement===fi)return;fi.focus();if(editing.fresh){fi.setSelectionRange(0,fi.value.length);editing.fresh=false}else fi.setSelectionRange(fi.value.length,fi.value.length)}
async function commitEdit(force){const ed=editing;if(!ed)return;const raw=ed.value.trim(),f=ed.mode==='ren'?byId(P,ed.fid):null,pid=ed.mode==='new'?ed.parent:f.parent;
if(ed.mode==='ren'&&raw===f.name){editing=null;render();return}
const err=nameErr(raw,pid,f&&f.id);if(err){if(force||!raw){editing=null;render();return}ed.err=err;render();return}
editing=null;const proj=P;
try{if(ed.mode==='new'){const rel=(pid?pid+'/':'')+raw;await api.makeDir(abs(proj,rel));$('q').value='';sel.clear();if(pid){const par=byId(proj,pid);if(par)par.open=true}await refresh(proj);F=byId(proj,rel)||F;say(`Folder ${raw} dibuat.`)}
else{const rel=(f.parent?f.parent+'/':'')+raw;await api.renamePath(abs(proj,f.id),abs(proj,rel));const was=F&&!F.isRoot?F.id:null;remapKeys(proj,f.id,rel);if(was&&(was===f.id||was.startsWith(f.id+'/')))F={id:rel+was.slice(f.id.length)};await refresh(proj);say(`Nama folder diganti menjadi ${raw}.`)}}
catch(e){say(msg(e),'err');await refresh(proj)}render()}
$('folders').addEventListener('input',e=>{if(!e.target.matches('[data-fin]')||!editing)return;editing.value=e.target.value;const raw=e.target.value.trim(),f=editing.mode==='ren'?byId(P,editing.fid):null,pid=editing.mode==='new'?editing.parent:f.parent;
editing.err=raw&&!(f&&raw===f.name)?nameErr(raw,pid,f&&f.id):'';const er=$('folders').querySelector('[data-ferr]');if(er){er.textContent=editing.err;er.hidden=!editing.err}editing.err?e.target.setAttribute('aria-invalid','true'):e.target.removeAttribute('aria-invalid')});
$('folders').addEventListener('keydown',e=>{if(e.target.matches('[data-fin]')){if(e.key==='Enter'){e.preventDefault();commitEdit(false)}else if(e.key==='Escape'){e.preventDefault();editing=null;render()}return}
const it=e.target.closest('[data-f]');if(it&&e.key==='F2'){e.preventDefault();startRen(byId(P,it.dataset.f))}});
$('folders').addEventListener('focusout',e=>{if(rendering||!e.target.matches('[data-fin]'))return;if(editing)commitEdit(true)});
document.addEventListener('keydown',e=>{if(e.key==='F2'&&P&&!editing&&!fedit&&!e.target.closest('input,textarea,select,dialog')){e.preventDefault();const ids=[...sel];if(ids.length===1)startFileRen(P.files.find(f=>f.id===ids[0]));else startRen(F)}});
$('newF').onclick=e=>startNew(e.shiftKey?null:F.id);
$('renF').onclick=()=>startRen(F);
$('delF').onclick=()=>{const st=subtree(F),ids=new Set(st.map(x=>x.id)),nf=P.files.filter(x=>ids.has(x.folder)).length,ns=st.length-1,proj=P,fo=F;
ask(`Hapus folder "${F.name}"?`,`<p>${[ns?ns+' subfolder':'',nf+' file'].filter(Boolean).join(' dan ')} di dalamnya ikut dipindah ke Recycle Bin. Bisa dikembalikan dari sana.</p>`,'Hapus folder',async()=>{await api.trashPaths([abs(proj,fo.id)]);F=fo.parent===null?rootOf(proj):byId(proj,fo.parent);sel.clear();say(`Folder ${fpath(fo,' / ',proj)} dipindahkan ke Recycle Bin.`);await refresh(proj)},true)};

/* ---------- navigasi ---------- */
$('projects').onclick=e=>{const b=e.target.closest('[data-p]');if(!b||busy)return;destUser=null;P=projects.find(p=>p.id===b.dataset.p);F=rootOf(P);sel.clear();$('q').value='';$('total').hidden=true;persist();render();refresh(P)};
function selectRoot(){if(busy||!P||F.isRoot)return;destUser=null;F=rootOf();sel.clear();$('q').value='';render()}
function openFolder(fid){if(busy)return;destUser=null;F=byId(P,fid)||rootOf();sel.clear();$('q').value='';render()}
$('folders').onclick=e=>{const t=e.target.closest('[data-tog]');if(t){const f=byId(P,t.dataset.tog);f.open=!f.open;if(!f.open&&chain(F).includes(f)&&F!==f){F=f;sel.clear()}render();return}const b=e.target.closest('[data-f]');if(b)openFolder(b.dataset.f)};
$('crumbs').onclick=e=>{if(e.target.closest('[data-root]'))return selectRoot();const b=e.target.closest('[data-f]');if(b)openFolder(b.dataset.f)};
$('rootSel').onclick=()=>selectRoot();
{const sz=$('sizer'),body=document.querySelector('.body'),setW=w=>{w=Math.max(180,Math.min(440,Math.round(w)));body.style.setProperty('--sidew',w+'px');try{localStorage.setItem('gg-sidew',w)}catch{}};
try{const w=+localStorage.getItem('gg-sidew');if(w)body.style.setProperty('--sidew',w+'px')}catch{}
sz.addEventListener('pointerdown',e=>{e.preventDefault();sz.setPointerCapture(e.pointerId);sz.classList.add('on');document.body.classList.add('resizing');const x0=body.getBoundingClientRect().left;
const mv=ev=>setW(ev.clientX-x0),up=()=>{sz.classList.remove('on');document.body.classList.remove('resizing');sz.removeEventListener('pointermove',mv);sz.removeEventListener('pointerup',up)};sz.addEventListener('pointermove',mv);sz.addEventListener('pointerup',up)});
sz.addEventListener('dblclick',()=>{body.style.removeProperty('--sidew');try{localStorage.removeItem('gg-sidew')}catch{}});
sz.addEventListener('keydown',e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();setW($('side').offsetWidth+(e.key==='ArrowRight'?16:-16))}})}
document.querySelector('.side').addEventListener('click',e=>{if(!P)return;if(e.target.closest('button,input,.store,#projects,[data-f]'))return;if(e.target.closest('#fsec')||e.target.classList.contains('side'))selectRoot()});

/* ---------- ganti nama file ---------- */
const extOf=n=>{const i=n.lastIndexOf('.');return i>0?n.slice(i+1):''};
const stemOf=n=>{const i=n.lastIndexOf('.');return i>0?n.slice(0,i):n};
function fileNameErr(stem,f){if(!stem)return'Nama tidak boleh kosong.';if(/[\\/:*?"<>|]/.test(stem))return'Nama tidak boleh memuat \\ / : * ? " < > |';if(/[. ]$/.test(stem))return'Nama tidak boleh berakhir dengan titik atau spasi.';if(stem.length>200)return'Nama terlalu panjang.';
 const full=stem+'.'+extOf(f.name);if(P.files.some(x=>x.id!==f.id&&parentOfId(x.id)===parentOfId(f.id)&&x.name.toLowerCase()===full.toLowerCase()))return`${full} sudah ada di folder ini.`;return''}
const parentOfId=id=>id.includes('/')?id.slice(0,id.lastIndexOf('/')):'';
function startFileRen(f){if(busy||!f)return;fedit={id:f.id,value:stemOf(f.name),err:'',fresh:true};render()}
function focusFileEdit(){const i=document.querySelector('[data-rin]');if(!i||document.activeElement===i)return;i.focus();if(fedit.fresh){i.setSelectionRange(0,i.value.length);fedit.fresh=false}else i.setSelectionRange(i.value.length,i.value.length)}
async function commitFileRen(force){const ed=fedit;if(!ed)return;const proj=P,f=proj.files.find(x=>x.id===ed.id);if(!f){fedit=null;render();return}
 const stem=ed.value.trim();if(stem===stemOf(f.name)){fedit=null;render();return}
 const err=fileNameErr(stem,f);if(err){if(force||!stem){fedit=null;render();return}ed.err=err;render();return}
 fedit=null;const full=stem+'.'+extOf(f.name),dir=parentOfId(f.id),rel=(dir?dir+'/':'')+full;
 try{await api.renamePath(abs(proj,f.id),abs(proj,rel));if(sel.delete(f.id))sel.add(rel);if(madeCut.delete(f.id))madeCut.add(rel);if(madeUp.has(f.id)){madeUp.set(rel,madeUp.get(f.id));madeUp.delete(f.id)}if(proj.dims[f.id]){proj.dims[rel]=proj.dims[f.id];delete proj.dims[f.id]}await refresh(proj);say(`Nama file diganti menjadi ${full}.`)}
 catch(e){say(msg(e),'err');await refresh(proj)}render()}
$('list').addEventListener('input',e=>{if(!e.target.matches('[data-rin]')||!fedit)return;fedit.value=e.target.value;const f=P.files.find(x=>x.id===fedit.id),err=fileNameErr(e.target.value.trim(),f);fedit.err=err;const p=document.querySelector('[data-rerr]');if(p){p.textContent=err;p.hidden=!err}});
$('list').addEventListener('keydown',e=>{if(!e.target.matches('[data-rin]'))return;if(e.key==='Enter'){e.preventDefault();commitFileRen(false)}else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();fedit=null;render()}});
$('list').addEventListener('focusout',e=>{if(rendering||!e.target.matches('[data-rin]'))return;if(fedit)commitFileRen(true)});
$('list').addEventListener('dblclick',e=>{const n=e.target.closest('[data-name]');if(n&&!busy)startFileRen(P.files.find(f=>f.id===n.dataset.name))});
/* ---------- daftar file ---------- */
async function removeFiles(ids){const proj=P,gone=proj.files.filter(f=>ids.has(f.id));if(!gone.length)return;
try{await api.trashPaths(gone.map(f=>abs(proj,f.id)));say(gone.length===1?`${gone[0].name} dipindahkan ke Recycle Bin.`:`${gone.length} file dipindahkan ke Recycle Bin.`)}catch(e){say(msg(e),'err')}
ids.forEach(i=>sel.delete(i));await refresh(proj)}
$('list').onclick=e=>{const t=e.target;if(t.closest('[data-newp]'))return newProject(false);if(t.closest('[data-linkp]'))return newProject(true);
const fr=t.closest('[data-open]');if(fr){openFolder(fr.dataset.open);return}if(t.closest('[data-newsub]')){startNew(F.id);return}if(t.dataset.s){t.checked?sel.add(t.dataset.s):sel.delete(t.dataset.s);render()}
else if(t.closest('[data-rn]'))startFileRen(P.files.find(f=>f.id===t.closest('[data-rn]').dataset.rn));
else if(t.closest('[data-del]')){removeFiles(new Set([t.closest('[data-del]').dataset.del]))}
else if(t.closest('[data-v]'))view(P.files.find(f=>f.id===t.closest('[data-v]').dataset.v));
else if('add' in t.dataset)addFromDialog()};
$('all').onchange=e=>{shown().forEach(f=>e.target.checked?sel.add(f.id):sel.delete(f.id));render()};
$('list').onkeydown=e=>{const fr=e.target.closest('[data-open]');if(fr&&(e.key==='Enter'||e.key===' ')){e.preventDefault();openFolder(fr.dataset.open)}};
$('clearSel').onclick=()=>{sel.clear();render()};
$('q').oninput=()=>{sel.clear();render()};
$('banner').onclick=e=>{if(e.target.closest('[data-retry]'))refresh(P)};
async function moveFilesTo(ids,to){const proj=P,files=proj.files.filter(f=>ids.has(f.id)&&f.folder!==to);if(!files.length)return;
 try{await api.movePaths(files.map(f=>abs(proj,f.id)),abs(proj,to));say(`${files.length} file dipindahkan ke ${to===null?'tingkat atas proyek':fpath(byId(proj,to),' / ',proj)}.`)}catch(e){say(msg(e),'err')}
 sel.clear();await refresh(proj)}
$('move').onchange=e=>{const v=e.target.value;if(v==='none')return;moveFilesTo(new Set(sel),v==='root'?null:v)};
$('delFiles').onclick=()=>removeFiles(new Set(sel));
function view(f){const d=$('dlg');d.className='wide';
d.innerHTML=`<h3>${esc(f.name)}</h3><div class="cmp"><img src="${esc(f.url)}" alt="${esc(f.name)}"></div><p>${esc(P.dims[f.id]||'')}${P.dims[f.id]?', ':''}${size(f.size)}</p><p class="hint">${esc(abs(P,f.id))}</p><div class="dacts"><button data-x>Tutup</button></div>`;
d.querySelector('[data-x]').onclick=()=>d.close();d.showModal()}
async function addFromDialog(){let list;try{list=await api.pickImages()}catch(e){return say(msg(e),'err')}if(!list.length)return;const proj=P,target=F;
 try{const out=await api.copyFiles(list,target.isRoot?proj.root:abs(proj,target.id));say(`${out.length} gambar ditambahkan ke ${target.isRoot?proj.name:target.name}.`)}catch(e){say(msg(e),'err')}
 await refresh(proj)}
$('add').onclick=addFromDialog;

/* ---------- seret dan lepas (file dan folder di dalam aplikasi) ---------- */
let dragF=null;
const internal=e=>e.dataTransfer&&[...e.dataTransfer.types].some(t=>t==='application/x-pixpack'||t==='application/x-pixpack-folder');
async function moveFolder(fid,to){const proj=P,f=byId(proj,fid);if(!f)return;const st=subtree(f,proj);
if(to!==null&&st.some(x=>x.id===to))return say('Folder tidak bisa dipindah ke dalam dirinya sendiri atau subfoldernya.','err');
if(f.parent===to)return;if(kids(to,proj).some(x=>x.name.toLowerCase()===f.name.toLowerCase()))return say(`Sudah ada folder ${f.name} di tujuan itu. Ganti nama salah satunya dulu.`,'err');
const oldParent=f.parent,wasIn=F&&!F.isRoot&&(F.id===fid||F.id.startsWith(fid+'/'));
try{const out=await api.movePaths([abs(proj,fid)],abs(proj,to));const nr=relOf(proj,out[0]);remapKeys(proj,fid,nr);if(to!==null){proj.openMap[to]=true}
 if(wasIn)F={id:nr+F.id.slice(fid.length)};await refresh(proj);const target=to===null?null:byId(proj,to);
 say(`Folder ${f.name} dipindahkan ke ${target?fpath(target,' / ',proj):'tingkat atas proyek'}.`,'ok',{label:'Urungkan',fn:async()=>{try{await api.movePaths([out[0]],abs(proj,oldParent));say(`Folder ${f.name} dikembalikan ke tempat semula.`,'info')}catch(e){say(msg(e),'err')}if(wasIn)F=rootOf(proj);await refresh(proj)}})}
catch(e){say(msg(e),'err')}}
document.addEventListener('dragstart',e=>{const fd=e.target.closest&&e.target.closest('[data-fdrag]');if(fd){dragF=fd.dataset.fdrag;e.dataTransfer.setData('application/x-pixpack-folder',dragF);e.dataTransfer.effectAllowed='move';return}const r=e.target.closest&&e.target.closest('[data-drag]');if(!r)return;dragF=null;const idn=r.dataset.drag;if(!sel.has(idn)){sel.clear();sel.add(idn)}e.dataTransfer.setData('application/x-pixpack',[...sel].join('\n'));e.dataTransfer.effectAllowed='move'});
const dropTarget=e=>{if(!P||!e.target.closest)return null;const t=e.target.closest('#folders [data-f],[data-fdrop],#crumbs [data-f],#crumbs [data-root]')||e.target.closest('[data-rootdrop]');if(!t)return null;
if(dragF!==null){const to=t.matches('[data-rootdrop],[data-root]')?null:(t.dataset.f||t.dataset.fdrop);const f=byId(P,dragF);if(!f||f.parent===to||to===dragF||(to!==null&&subtree(f).some(x=>x.id===to)))return null}return t};
document.addEventListener('dragover',e=>{if(!internal(e))return;const t=dropTarget(e);document.querySelectorAll('.drop').forEach(x=>x!==t&&x.classList.remove('drop'));if(t){e.preventDefault();t.classList.add('drop')}});
document.addEventListener('drop',e=>{if(!internal(e))return;const t=dropTarget(e);document.querySelectorAll('.drop').forEach(x=>x.classList.remove('drop'));if(!t)return;e.preventDefault();
const to=t.matches('[data-rootdrop],[data-root]')?null:(t.dataset.f||t.dataset.fdrop);
const fd=e.dataTransfer.getData('application/x-pixpack-folder');if(fd){dragF=null;return moveFolder(fd,to)}
moveFilesTo(new Set(e.dataTransfer.getData('application/x-pixpack').split('\n')),to)});
document.addEventListener('dragend',()=>{dragF=null;document.querySelectorAll('.drop').forEach(x=>x.classList.remove('drop'))});

/* ---------- konversi ---------- */
$('fmts').onclick=e=>{const m=e.target.dataset.m;if(m){fmt=m;render()}};
$('total').onclick=e=>{if(e.target.closest('[data-close]'))$('total').hidden=true};
$('dest').onchange=e=>{destUser=e.target.value};
$('quality').oninput=e=>$('qv').textContent=e.target.value;
$('go').onclick=()=>isUp()?runUp():isCut()?runCut():runConvert();
async function runConvert(){const proj=P,files=proj.files.filter(f=>sel.has(f.id)),key=fmt,q=+$('quality').value,mw=+$('maxw').value||0,suffix=clean($('suffix').value),destRel=$('dest').value==='root'?null:$('dest').value,delSrc=$('delSrc').checked;
 busy=true;startRun(files.length,'Mengonversi');$('total').hidden=true;render();let before=0,after=0,done=0;const errs=[];
 const opts={target:key,quality:q,maxWidth:mw||null,suffix,outDir:abs(proj,destRel),deleteSource:delSrc};
 for(let i=0;i<files.length;i+=4){if(cancelReq)break;const chunk=files.slice(i,i+4);prog.i=Math.min(files.length,i+chunk.length);prog.done=i;prog.batch=chunk.length;chunk.forEach(f=>wstate.set(f.id,'work'));render();
  try{const res=await api.convert(chunk.map(f=>abs(proj,f.id)),opts);res.forEach(r=>{if(r.error==='Dibatalkan'){}else if(r.error)errs.push(`${baseName(r.input)}: ${r.error}`);else{done++;before+=r.bytesIn;after+=r.bytesOut}});chunk.forEach((f,k)=>wstate.set(f.id,res[k]&&!res[k].error?'done':'err'))}catch(e){errs.push(msg(e));chunk.forEach(f=>wstate.set(f.id,'err'))}
  prog.done=i+chunk.length;cur=null;render()}
 busy=false;const wasCancel=endRun();sel.clear();
 if(P===proj){const fo=destRel===null?rootOf(proj):byId(proj,destRel);if(fo)F=fo;$('q').value=''}
 const t=$('total');t.hidden=!done;if(done){const diff=before-after;t.classList.toggle('up',diff<0);t.innerHTML=`<strong>${diff>=0?'Hemat':'Bertambah'} ${size(Math.abs(diff))}</strong><span>${done} file, ${size(before)} menjadi ${size(after)}</span><button class="x" data-close aria-label="Tutup ringkasan" title="Tutup">×</button>`}
 const where=destRel===null?proj.name:fpath(byId(proj,destRel),' / ',proj);
 say(wasCancel?`Dibatalkan. ${done} dari ${files.length} file selesai.`:`${done} file dikonversi ke ${FORMATS[key].label}, disimpan di ${where}.${delSrc&&done?' File asli dipindahkan ke Recycle Bin.':''}${errs.length?` ${errs.length} gagal: ${errs.slice(0,2).join('; ')}`:''}`,wasCancel?'warn':!done?'err':errs.length?'warn':'ok');
 await refresh(proj)}

async function runCut(){
 const proj=P,files=proj.files.filter(f=>sel.has(f.id)),key=fmt,q=+$('quality').value,mw=+$('maxw').value||0,suffix=clean($('suffix').value)||'-tanpa-latar',destRel=$('dest').value==='root'?null:$('dest').value,delSrc=$('delSrc').checked;
 if(!modelReady())return;
 busy=true;startRun(files.length,'Menghapus latar');$('total').hidden=true;render();let before=0,after=0,done=0;const errs=[],made=[];
 const opts={model:cut.model,bg:cut.bg==='transparent'?'transparent':cut.bg==='white'?'#ffffff':cut.color,feather:cut.feather,crop:cut.crop,target:key,quality:q,maxWidth:mw||null,suffix,outDir:abs(proj,destRel),deleteSource:delSrc};
 for(let i=0;i<files.length;i++){if(cancelReq)break;prog.i=i+1;prog.done=i;cur={id:files[i].id,name:files[i].name,fp:null,step:''};wstate.set(files[i].id,'work');render();let ok=false;
  try{const res=await api.removeBackgrounds([abs(proj,files[i].id)],opts);res.forEach(r=>{if(r.error==='Dibatalkan'){}else if(r.error)errs.push(`${baseName(r.input)}: ${r.error}`);else{done++;ok=true;before+=r.bytesIn;after+=r.bytesOut;made.push(r.output)}})}catch(e){errs.push(msg(e));if(/model/i.test(msg(e)))break}
  wstate.set(files[i].id,ok?'done':'err');prog.done=i+1;render()}
 busy=false;const wasCancel=endRun();sel.clear();
 if(P===proj){const fo=destRel===null?rootOf(proj):byId(proj,destRel);if(fo)F=fo;$('q').value=''}
 madeCut=new Set(made.map(o=>relOf(proj,o)).filter(Boolean));
 const t=$('total');t.hidden=!done;t.classList.remove('up');if(done)t.innerHTML=`<strong>${done} gambar tanpa latar</strong><span>${size(before)} menjadi ${size(after)}</span><button class="x" data-close aria-label="Tutup ringkasan" title="Tutup">×</button>`;
 const where=destRel===null?proj.name:fpath(byId(proj,destRel),' / ',proj);
 say(wasCancel?`Dibatalkan. ${done} dari ${files.length} file selesai.`:`${done} gambar diproses, disimpan di ${where}.${delSrc&&done?' File asli dipindahkan ke Recycle Bin.':''}${errs.length?` ${errs.length} gagal: ${errs.slice(0,2).join('; ')}`:''}`,wasCancel?'warn':!done?'err':errs.length?'warn':'ok');
 await refresh(proj)}

async function runUp(){
 const proj=P,files=proj.files.filter(f=>sel.has(f.id)),key=fmt,q=+$('quality').value,suffix=clean($('suffix').value)||'-'+up.scale,destRel=$('dest').value==='root'?null:$('dest').value,delSrc=$('delSrc').checked,sc=curScale();
 if(!engReady())return;
 busy=true;startRun(files.length,'Upscale');$('total').hidden=true;render();let before=0,after=0,done=0;const errs=[],made=[];
 const opts={kind:up.kind,scale:sc.n?{times:sc.n}:{longSide:sc.px},target:key,quality:q,suffix,outDir:abs(proj,destRel),deleteSource:delSrc};
 for(let i=0;i<files.length;i++){if(cancelReq)break;prog.i=i+1;prog.done=i;cur={id:files[i].id,name:files[i].name,fp:0,step:''};wstate.set(files[i].id,'work');render();let ok=false;
  try{const res=await api.upscaleFiles([abs(proj,files[i].id)],opts);res.forEach(r=>{if(r.error==='Dibatalkan'){}else if(r.error)errs.push(`${baseName(r.input)}: ${r.error}`);else{done++;ok=true;before+=r.bytesIn;after+=r.bytesOut;made.push(r.output)}})}catch(e){errs.push(msg(e))}
  wstate.set(files[i].id,ok?'done':'err');prog.done=i+1;render()}
 busy=false;const wasCancel=endRun();sel.clear();
 if(P===proj){const fo=destRel===null?rootOf(proj):byId(proj,destRel);if(fo)F=fo;$('q').value=''}
 madeUp=new Map(made.map(o=>[relOf(proj,o),'Upscale '+sc.label]).filter(x=>x[0]));
 const t=$('total');t.hidden=!done;t.classList.remove('up');if(done)t.innerHTML=`<strong>${done} gambar di-upscale ke ${sc.label}</strong><span>${size(before)} menjadi ${size(after)}</span><button class="x" data-close aria-label="Tutup ringkasan" title="Tutup">×</button>`;
 const where=destRel===null?proj.name:fpath(byId(proj,destRel),' / ',proj);
 say(wasCancel?`Dibatalkan. ${done} dari ${files.length} file selesai.`:`${done} gambar di-upscale, disimpan di ${where}.${delSrc&&done?' File asli dipindahkan ke Recycle Bin.':''}${errs.length?` ${errs.length} gagal: ${errs.slice(0,2).join('; ')}`:''}`,wasCancel?'warn':!done?'err':errs.length?'warn':'ok');
 await refresh(proj)}

// ---- kontrol mode upscale ----
$('upkind').onchange=e=>{up.kind=e.target.value;saveUp();render()};
$('scales').onclick=e=>{const b=e.target.closest('[data-sc]');if(!b||busy)return;up.scale=b.dataset.sc;saveUp();render()};
$('engine').onclick=async e=>{
 if(e.target.closest('[data-edl]')){dl={id:'engine',done:0,total:0};render();
  try{await api.upscaleDownload()}catch(err){say(msg(err),'err')}
  dl=null;try{eng=await api.upscaleEngine()}catch{}render();if(eng&&eng.have)say('Mesin upscale siap dipakai, tidak perlu diunduh lagi.','ok')}
 else if(e.target.closest('[data-erm]'))ask('Hapus mesin upscale?',`<p>File mesin (${mb(eng.bytes)}) dihapus dari komputer ini. Anda bisa mengunduhnya lagi kapan saja.</p>`,'Hapus mesin',async()=>{try{await api.upscaleRemove()}catch(err){return msg(err)}eng=await api.upscaleEngine();render()},true)};

// ---- kontrol mode hapus latar ----
$('modes').onchange=e=>{if(busy)return;mode=e.target.value;if(isCut()&&!models.length)loadModels();else if(isUp()&&!eng)loadEngine();else render()};
$('bgopt').onchange=e=>{cut.bg=e.target.value;saveCut();render()};
$('bgcolor').oninput=e=>{cut.color=e.target.value;saveCut()};
$('feather').oninput=e=>{cut.feather=+e.target.value;$('fv').textContent=cut.feather;saveCut()};
$('crop').onchange=e=>{cut.crop=e.target.checked;saveCut()};
$('model').onchange=e=>{if(e.target.id==='mdlSel'){cut.model=e.target.value;saveCut();render()}};
$('model').onclick=async e=>{
 if(e.target.closest('[data-mdl]')){const id=cut.model;dl={id,done:0,total:0};render();
  try{await api.modelDownload(id)}catch(err){say(msg(err),'err')}
  dl=null;try{models=await api.modelsList()}catch{}render();if(modelReady())say('Model siap dipakai, tidak perlu diunduh lagi.','ok')}
 else if(e.target.closest('[data-mrm]')){const m=curModel();ask(`Hapus model ${m.label}?`,`<p>File model (${mb(m.bytes)}) dihapus dari komputer ini. Anda bisa mengunduhnya lagi kapan saja.</p>`,'Hapus model',async()=>{try{await api.modelRemove(m.id)}catch(err){return msg(err)}models=await api.modelsList();render()},true)}};
$('cancel').onclick=()=>{if(!prog||cancelReq)return;cancelReq=true;api.cancelWork(true);paintRun()};
api.onWork(w=>{if(!prog||!cur)return;cur.fp=((w.pass-1)+w.pct)/w.passes;cur.step=w.passes>1?`tahap ${w.pass} dari ${w.passes}`:'';paintRun();setChip(cur.id,(cur.step?cur.step+' · ':'')+pctTxt(cur.fp))}).catch(()=>{});
api.onModelProgress(p=>{if(dl&&dl.id===p.id){dl.done=p.done;dl.total=p.total;paintModel();if(isUp())paintUp()}}).catch(()=>{});
loadModels();

/* ---------- tema dan pengaturan ---------- */
const THEMES={system:'Ikuti sistem',light:'Terang',dark:'Gelap'};
// Templat bawaan di CSS (mentega, lavender, mint, peach, langit, mawar) dan templat turunan dari satu warna.
const ACCENTS={mentega:['Mentega (warna logo)','linear-gradient(135deg,#1e1b2b 50%,#f6c945 50%)'],lavender:['Lavender','#b3a9ee'],mint:['Mint','#9fdcc4'],peach:['Peach','#f5bba6'],sky:['Langit','#a8cbf2'],rose:['Mawar','#f1b5cd']};
// Templat 2 atau 3 warna: [Utama, Sorot, Latar]. Utama = tombol dan teks penting, Sorot = item terpilih dan lencana, Latar = permukaan.
const COMBOS={samudra:['Samudra',['#1d3557','#a8dadc','#f1faee']],senja:['Senja',['#7a2e4d','#f7b58f','#fdf1e7']],matcha:['Matcha',['#2f5d3a','#d4e8a8','#f4f7ea']],anggrek:['Anggrek',['#5b2a86','#ffd6e8','#fbf3ff']],kopi:['Kopi susu',['#4a2c1d','#f2c48d']],arang:['Arang mint',['#22252e','#9be7d0']]};
const MENTEGA=['#1e1b2b','#f6c945','#efebe0'];
const comboBg=c=>c.length===3?`linear-gradient(135deg,${c[0]} 34%,${c[1]} 34% 67%,${c[2]} 67%)`:`linear-gradient(135deg,${c[0]} 50%,${c[1]} 50%)`;
const DERIVED={jeruk:['Jeruk','#e98a3c'],teal:['Teal','#2a9d9f'],anggur:['Anggur','#8a4fb0'],karang:['Karang','#e0645c'],zaitun:['Zaitun','#7d8a2e'],grafit:['Grafit','#5a5b6e']};
const RAINBOW='conic-gradient(#f26a6a,#f2c94c,#6fcf97,#56ccf2,#a78bfa,#f26a6a)';
const HEX=/^#[0-9a-f]{6}$/i;
const toRgb=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16));
const toHex=c=>'#'+c.map(v=>Math.round(Math.max(0,Math.min(255,v))).toString(16).padStart(2,'0')).join('');
const mix=(a,b,t)=>a.map((v,i)=>v*(1-t)+b[i]*t);
const lum=c=>{const f=v=>{v/=255;return v<=.03928?v/12.92:((v+.055)/1.055)**2.4};return .2126*f(c[0])+.7152*f(c[1])+.0722*f(c[2])};
// Dari satu warna dasar: aksen yang terbaca di latar, serta warna lembut untuk sorotan.
function derive(hex,dark){let a=toRgb(hex),n=0;
 if(dark){while(lum(a)<.3&&n++<12)a=mix(a,[255,255,255],.1);return{accent:toHex(a),lav:toHex(mix(a,[27,26,38],.78)),pick:toHex(mix(a,[27,26,38],.87)),on:'#17161f'}}
 while(lum(a)>.3&&n++<12)a=mix(a,[0,0,0],.1);
 return{accent:toHex(a),lav:toHex(mix(a,[255,255,255],.82)),pick:toHex(mix(a,[255,255,255],.91)),on:'#ffffff'}}
let theme={mode:'system',accent:'mentega',custom:'#e98a3c',n:1,c2:'#f6c945',c3:'#efebe0'};try{Object.assign(theme,JSON.parse(localStorage.getItem('gg-theme')||'{}'))}catch{}
const darkNow=t=>t.mode==='dark'||(t.mode==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);
const VARS=['--accent','--lav','--pick','--on','--bg','--soft','--line','--panel'];
// Dari 1, 2, atau 3 warna menjadi variabel tema. 1 warna: semuanya diturunkan. 2: Utama + Sorot. 3: ditambah Latar.
function deriveSet(cols,dark){
 if(cols.length===1){const d=derive(cols[0],dark);return{'--accent':d.accent,'--lav':d.lav,'--pick':d.pick,'--on':d.on}}
 const [u,s,l]=cols.map(toRgb),D=[27,26,38],W=[255,255,255];let o,n=0;
 if(dark){let a=s;while(lum(a)<.3&&n++<12)a=mix(a,W,.1);o={'--accent':toHex(a),'--lav':toHex(mix(a,D,.78)),'--pick':toHex(mix(a,D,.87)),'--on':'#17161f'}}
 else{let a=u,h=s;while(lum(a)>.3&&n++<12)a=mix(a,[0,0,0],.1);n=0;while(lum(h)<.55&&n++<12)h=mix(h,W,.1);o={'--accent':toHex(a),'--lav':toHex(h),'--pick':toHex(mix(h,W,.55)),'--on':'#ffffff'}}
 if(l){if(dark){o['--bg']=toHex(mix(l,[18,17,25],.9));o['--soft']=toHex(mix(l,[29,28,41],.88));o['--line']=toHex(mix(l,[44,43,59],.85));o['--panel']=toHex(mix(l,D,.9))}
  else{let b=l;n=0;while(lum(b)<.7&&n++<12)b=mix(b,W,.1);o['--bg']=toHex(b);o['--soft']=toHex(mix(b,W,.55));o['--line']=toHex(mix(b,[0,0,0],.08))}}
 return o}
const goodHex=(v,f)=>HEX.test(v)?v:f;
const colsOf=t=>t.accent==='custom'?[goodHex(t.custom,'#e98a3c'),goodHex(t.c2,'#f6c945'),goodHex(t.c3,'#efebe0')].slice(0,Math.min(3,Math.max(1,+t.n||1))):COMBOS[t.accent]?COMBOS[t.accent][1]:DERIVED[t.accent]?[DERIVED[t.accent][1]]:null;
function applyTheme(t){const r=document.documentElement;t.mode==='system'?r.removeAttribute('data-theme'):r.dataset.theme=t.mode;
 VARS.forEach(v=>r.style.removeProperty(v));
 const cols=colsOf(t);
 if(cols){r.dataset.accent='custom';Object.entries(deriveSet(cols,darkNow(t))).forEach(([k,v])=>r.style.setProperty(k,v))}
 else t.accent==='lavender'?r.removeAttribute('data-accent'):r.dataset.accent=t.accent}
applyTheme(theme);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>applyTheme(theme));
const accName=t=>t.accent==='custom'?`Kustom, ${Math.min(3,Math.max(1,+t.n||1))} warna`:(ACCENTS[t.accent]||COMBOS[t.accent]||DERIVED[t.accent]||[''])[0];
$('set').onclick=()=>{let savedOk=false;const before={...theme},tmp={...settings};
const sw=(k,n,c)=>`<label style="--c:${c}" title="${n}"><input type="radio" name="accent" value="${k}" aria-label="${n}" ${theme.accent===k?'checked':''}></label>`;
const dl=ask('Pengaturan',`<div class="sect"><h4>Tampilan</h4>
<div class="lbl">Mode</div><div class="opt three">${Object.entries(THEMES).map(([k,v])=>`<label><input type="radio" name="mode" value="${k}" ${theme.mode===k?'checked':''}>${v}</label>`).join('')}</div>
<div class="lbl">Warna aksen <span data-accname></span></div>
<div class="lbl sub">Satu warna</div><div class="sw" role="radiogroup" aria-label="Aksen satu warna">${['lavender','mint','peach','sky','rose'].map(k=>sw(k,ACCENTS[k][0],ACCENTS[k][1])).join('')}${Object.entries(DERIVED).map(([k,[n,c]])=>sw(k,n,c)).join('')}</div>
<div class="lbl sub">Dua atau tiga warna</div><div class="sw" role="radiogroup" aria-label="Aksen dua atau tiga warna">${sw('mentega','Mentega (warna logo)',comboBg(MENTEGA))}${Object.entries(COMBOS).map(([k,[n,c]])=>sw(k,n+(c.length===3?' (3 warna)':' (2 warna)'),comboBg(c))).join('')}${sw('custom','Kustom',RAINBOW)}</div>
<div class="custom multi" data-custom hidden>
<div class="opt three" role="radiogroup" aria-label="Jumlah warna">${[1,2,3].map(k=>`<label><input type="radio" name="n" value="${k}" ${(+theme.n||1)===k?'checked':''}>${k} warna</label>`).join('')}</div>
${[['custom','Utama','Tombol dan teks penting'],['c2','Sorot','Item terpilih dan lencana'],['c3','Latar','Permukaan dan sisi samping']].map(([key,n,d],i)=>`<div class="crow" data-r="${i}"><input type="color" data-i="${key}" aria-label="Warna ${n}" value="${goodHex(theme[key],'#888888')}"><input type="text" data-h="${key}" maxlength="7" spellcheck="false" aria-label="Kode hex ${n}" value="${esc(theme[key])}"><span class="role"><b>${n}</b><small>${d}</small></span></div>`).join('')}
<p class="hint">Mode gelap memakai warna Sorot.</p></div>
<p class="hint">Perubahan langsung terlihat.</p></div>
<div class="sect"><h4>Google Drive</h4><div class="gcard ${gd.state}" data-gset></div></div>
<div class="sect"><h4>Lokasi folder</h4>
<div class="lbl">Proyek baru di Google Drive dibuat di</div><div class="locrow"><code data-c="drive"></code><button type="button" data-p="drive">Ubah…</button></div>
<div class="lbl">Proyek baru di komputer dibuat di</div><div class="locrow"><code data-c="local"></code><button type="button" data-p="local">Ubah…</button></div>
<p class="hint">Hanya untuk proyek baru.</p></div>`,'Simpan',()=>{savedOk=true;settings.drive=tmp.drive;settings.local=tmp.local;try{localStorage.setItem('gg-theme',JSON.stringify(theme))}catch{}persist();say('Pengaturan disimpan.')});
dl.classList.add('settings');
const gset=dl.querySelector('[data-gset]'),paintG=()=>{gset.className='gcard '+gd.state;gset.innerHTML=gd.state==='ready'?`<div><b>✓ Terhubung</b><small>${esc(gd.path)}</small></div><button type="button" data-gcheck>Periksa ulang</button>`:`<div><b>Belum terhubung</b><small>Pixpack bisa memasang Drive for desktop untuk Anda.</small></div><button type="button" class="primary" data-gconn2>Hubungkan</button>`;
 const c=gset.querySelector('[data-gconn2]');if(c)c.onclick=()=>driveWizard(()=>{tmp.drive=settings.drive;show();paintG()});
 const k=gset.querySelector('[data-gcheck]');if(k)k.onclick=async()=>{await loadDrive();tmp.drive=settings.drive;show();paintG()}};paintG();
const form=dl.querySelector('form'),cu=dl.querySelector('[data-custom]'),show=()=>{dl.querySelectorAll('[data-c]').forEach(c=>c.textContent=tmp[c.dataset.c]);dl.querySelector('[data-accname]').textContent=accName(theme);cu.hidden=theme.accent!=='custom';const n=Math.min(3,Math.max(1,+theme.n||1));cu.querySelectorAll('.crow').forEach((r,i)=>r.hidden=i>=n)};
const setTheme=p=>{theme={...theme,...p};applyTheme(theme);show()};
form.addEventListener('change',e=>{const nm=e.target.name;
 if(nm==='mode')return setTheme({mode:e.target.value});
 if(nm==='accent'){const was=theme.accent,v=e.target.value;let seed={};
  // "Kustom" mulai dari templat yang sedang dipakai
  if(v==='custom'&&was!=='custom'){const c=colsOf(theme)||(was==='mentega'?MENTEGA:null);if(c){seed={n:c.length,custom:c[0],c2:c[1]||theme.c2,c3:c[2]||theme.c3};cu.querySelectorAll('[data-i]').forEach(x=>x.value=goodHex(seed[x.dataset.i],x.value));cu.querySelectorAll('[data-h]').forEach(x=>{x.value=seed[x.dataset.h]||x.value;x.removeAttribute('aria-invalid')});form.n.value=String(seed.n)}}
  return setTheme({accent:v,...seed})}
 if(nm==='n')return setTheme({n:+e.target.value})});
form.addEventListener('input',e=>{const t=e.target;
 if(t.dataset.i){const h=cu.querySelector(`[data-h=${t.dataset.i}]`);h.value=t.value;h.removeAttribute('aria-invalid');form.accent.value='custom';return setTheme({accent:'custom',[t.dataset.i]:t.value})}
 if(t.dataset.h){let v=t.value.trim();if(v&&v[0]!=='#')v='#'+v;if(HEX.test(v)){t.removeAttribute('aria-invalid');cu.querySelector(`[data-i=${t.dataset.h}]`).value=v.toLowerCase();form.accent.value='custom';setTheme({accent:'custom',[t.dataset.h]:v.toLowerCase()})}else t.setAttribute('aria-invalid','true')}});
cu.querySelectorAll('[data-h]').forEach(x=>x.addEventListener('keydown',e=>{if(e.key==='Enter')e.stopPropagation()}));
dl.addEventListener('close',()=>{if(!savedOk){theme=before;applyTheme(theme)}},{once:true});
dl.querySelectorAll('[data-p]').forEach(b=>b.onclick=async()=>{const k=b.dataset.p;const p=await chooseDir(tmp[k],k==='drive'?'Lokasi bawaan proyek di Google Drive':'Lokasi bawaan proyek di komputer');if(p){tmp[k]=p.replace(/[\\/]+$/,'');show()}});show()};

/* ---------- pindahkan proyek ---------- */
function moveProject(){if(busy||!P)return;const proj=P,cur=parentDir(proj.root);
const opts=[];const add=(path,kind,label)=>{if(!opts.some(o=>same(o.path,path)))opts.push({path,kind,label})};
add(settings.drive,'drive','Google Drive');add(settings.local,'local','Komputer ini');
projects.forEach(p=>{if(p!==proj)add(parentDir(p.root),isDrivePath(p.root)?'drive':'local','Dipakai proyek '+p.name)});
add(cur,isDrivePath(cur)?'drive':'local','Lokasi sekarang');
let choice=(opts.find(o=>!same(o.path,cur))||{path:cur}).path;
const check=root=>{if(same(root,proj.root))return'Proyek sudah ada di lokasi ini. Pilih tujuan lain.';if(root.toLowerCase().startsWith(proj.root.toLowerCase()+'\\'))return'Proyek tidak bisa dipindah ke dalam foldernya sendiri.';if(projects.some(p=>same(p.root,root)))return`Sudah ada proyek bernama ${proj.name} di lokasi itu.`;return''};
const dl=ask(`Pindahkan proyek ${proj.name}`,`<div class="lbl">Sekarang di</div><code class="pathbox">${proj.drive?'☁':'🖥'} ${esc(proj.root)}</code>
<div class="lbl">Pindahkan ke</div><div class="dests" role="radiogroup" aria-label="Tujuan" data-dests></div>
<button type="button" class="other" data-other>${folderIcon} Pilih folder lain…</button>
<div class="lbl">Hasilnya</div><code class="pathbox" data-res></code><p class="note" data-eff></p>`,'Pindahkan',async()=>{
 const root=choice+'\\'+proj.name,err=check(root);if(err)return err;
 await api.relocateDir(proj.root,root);proj.root=root;proj.drive=isDrivePath(root);proj.openMap={};persist();say(`${proj.name} dipindahkan ke ${root}.`);refresh(proj)});
const draw=()=>{dl.querySelector('[data-dests]').innerHTML=opts.map(o=>{const here=same(o.path,cur);return`<label class="${here?'here':''}"><input type="radio" name="dest" value="${esc(o.path)}" ${same(o.path,choice)?'checked':''} ${here?'disabled':''}><i>${o.kind==='drive'?'☁':'🖥'}</i><span><b>${esc(o.label)}${here?' <em class="nowtag">lokasi sekarang</em>':''}</b><small>${esc(o.path)}</small></span></label>`}).join('');
 const root=choice+'\\'+proj.name,toDrive=isDrivePath(root),err=check(root);
 dl.querySelector('[data-res]').textContent=(toDrive?'☁ ':'🖥 ')+root;
 dl.querySelector('[data-eff]').textContent=same(root,proj.root)?'Pilih tujuan di atas.':proj.drive===toDrive?'Semua folder dan file ikut pindah. Pemindahan antar-drive bisa agak lama untuk proyek besar.':toDrive?'Proyek mulai disinkronkan oleh Google Drive for desktop.':'Proyek tidak lagi disinkronkan ke Drive.';
 dl.querySelector('.perr').textContent=err&&!same(root,proj.root)?err:'';dl.querySelector('.dacts .primary').disabled=!!err};
dl.classList.add('movedlg');
dl.querySelector('[data-dests]').onchange=e=>{choice=e.target.value;draw()};
dl.querySelector('[data-other]').onclick=async()=>{const p=await chooseDir(choice,'Pilih folder tujuan');if(p){const path=p.replace(/[\\/]+$/,'');add(path,isDrivePath(path)?'drive':'local','Folder pilihan Anda');choice=path;draw()}};
draw()}
$('store').onclick=e=>{if(e.target.closest('[data-move]'))moveProject()};
$('mvP').onclick=moveProject;
$('winctl').onclick=e=>{const b=e.target.closest('button');if(!b)return;const w=window.__pixpackWindow;if(!w)return say('Tombol jendela hanya berfungsi di aplikasi desktop.','info');const i=[...$('winctl').children].indexOf(b);i===0?w.minimize():i===1?w.toggleMaximize():w.close()};

// segarkan saat jendela kembali aktif: perubahan dari Explorer atau Google Drive ikut terbaca
let focusT;addEventListener('focus',()=>{clearTimeout(focusT);focusT=setTimeout(()=>{if(P&&!busy&&!editing&&!$('dlg').open&&!$('dlg2').open)refresh(P)},300)});

render();
projects.forEach(p=>refresh(p));
loadDrive().then(render);
