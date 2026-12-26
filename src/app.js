const KEY = 'watchlog.v1';
const TYPES = ['movie', 'tv', 'anime', 'manga'];
const labels = { movie: 'Movie', tv: 'TV show', anime: 'Anime', manga: 'Manga' };
const $ = id => document.getElementById(id);
let items = [];
let filter = 'all';
let expanded = null;
let selectedDate = new Date().toISOString().slice(0, 10);
let storageAvailable = true;

function uid() {
  return globalThis.crypto?.randomUUID?.() || `w${Date.now().toString(36)}${Math.random().toString(36).slice(2,9)}`;
}
function dateYear(value) { return /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? Number(value.slice(0,4)) : new Date().getFullYear(); }
function fmtDate(value) {
  if (!value) return 'date not recorded';
  const d = new Date(`${value}T12:00:00`);
  return Number.isNaN(d.getTime()) ? 'date not recorded' : d.toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'});
}
function el(tag, attrs={}, text) {
  const node = document.createElement(tag);
  for (const [key,value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key.startsWith('data-')) node.setAttribute(key, value);
    else if (key === 'checked') node.checked = !!value;
    else if (key === 'value') node.value = value ?? '';
    else if (key === 'type') node.type = value;
    else if (key === 'disabled') node.disabled = !!value;
    else node.setAttribute(key, value);
  }
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(text, action, attrs={}) {
  const b = el('button', {type:'button', ...attrs}, text);
  b.addEventListener('click', action);
  return b;
}
function save() {
  if (!storageAvailable) return false;
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
    return true;
  } catch {
    alert('The browser could not save your library. Export a backup and free some browser storage before continuing.');
    return false;
  }
}
function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : parsed?.items;
    if (!Array.isArray(list)) throw new Error('Invalid library');
    items = list.map(normalizeItem);
  } catch {
    storageAvailable = false;
    alert('Saved data could not be read. The app will not overwrite it. Export or recover your browser data before starting a new list.');
  }
}
function normalizeItem(source) {
  const item = {...source};
  if (!item.id) item.id = uid();
  if (!TYPES.includes(item.type)) item.type = 'movie';
  item.title = String(item.title || 'Untitled').slice(0,200);
  item.rating = Number.isInteger(item.rating) ? Math.min(5,Math.max(0,item.rating)) : 0;
  item.note = typeof item.note === 'string' ? item.note : '';
  if (item.type === 'movie') {
    if (item.year === undefined) item.year = null;
    if (item.released === undefined) item.released = null;
    item.date = typeof item.date === 'string' ? item.date : '';
  }
  if (item.type === 'tv' || item.type === 'anime') {
    item.seasons = Array.isArray(item.seasons) ? item.seasons.map(n=>Math.max(0,Math.min(500,Number(n)||0))) : [];
    item.eps = item.eps && typeof item.eps === 'object' && !Array.isArray(item.eps) ? item.eps : {};
    item.seasonNums = Array.isArray(item.seasonNums) ? item.seasonNums : item.seasons.map((_,i)=>i+1);
  }
  if (item.type === 'manga') {
    item.read = Math.max(0,Number(item.read)||0);
    item.log = item.log && typeof item.log === 'object' && !Array.isArray(item.log) ? item.log : {};
  }
  return item;
}
function addTitle(title,type,seasons) {
  const clean = title.trim();
  if (!clean) return;
  if (items.some(i=>i.type===type && i.title.toLowerCase()===clean.toLowerCase())) {
    alert('That title is already in this category.');
    return;
  }
  const item = normalizeItem({id:uid(),type,title:clean});
  if (type === 'movie') { item.year = null; item.released = null; item.date = ''; }
  if (type === 'tv' || type === 'anime') { item.seasons = seasons; item.seasonNums = seasons.map((_,i)=>i+1); item.eps = {}; }
  if (type === 'manga') { item.read = 0; item.log = {}; }
  items.unshift(item);
  if (save()) render();
}
function updateItem(item, mutate) {
  const before = JSON.stringify(item);
  mutate();
  if (JSON.stringify(item) !== before && save()) render();
}
function countEpisodes(item) { return Object.keys(item.eps || {}).length; }
function totalEpisodes(item) { return (item.seasons || []).reduce((a,b)=>a+b,0); }
function episodeKey(season,episode) { return `${season}x${episode}`; }
function episodeDate(value) { return typeof value === 'string' && value ? fmtDate(value) : 'date unknown'; }
function status(item) {
  if (item.type === 'movie') return item.year == null ? 'To watch' : `Watched ${fmtDate(item.date)}${item.released ? ` Â· Released ${item.released}` : ''}`;
  if (item.type === 'manga') return `Chapter ${item.read} Â· Last read ${fmtDate(item.last)}`;
  return `${countEpisodes(item)} / ${totalEpisodes(item)} episodes Â· Last watched ${fmtDate(item.last)}`;
}
function stat(label,value) {
  const box=el('div',{class:'stat'}); box.append(el('strong',{},String(value)),el('span',{},label)); return box;
}
function renderSummary() {
  const target=$('summary'); target.replaceChildren();
  target.append(stat('Titles',items.length),stat('Movies watched',items.filter(i=>i.type==='movie'&&i.year!=null).length),stat('Episodes watched',items.filter(i=>i.type==='tv'||i.type==='anime').reduce((n,i)=>n+countEpisodes(i),0)),stat('Chapters read',items.filter(i=>i.type==='manga').reduce((n,i)=>n+i.read,0)));
}
function field(labelText,value,type,onChange,attrs={}) {
  const wrap=el('label',{},labelText);
  const input=el('input',{type,value,...attrs});
  input.addEventListener('change',()=>onChange(input.value));
  wrap.append(input); return wrap;
}
function renderMovieDetails(item,box) {
  const grid=el('div',{class:'detail-grid'});
  grid.append(
    field('Release year',item.released ?? '', 'number',v=>updateItem(item,()=>item.released=v===''?null:clampInt(v,1800,3000))),
    field('Watched date',item.date||'', 'date',v=>updateItem(item,()=>{item.date=v;item.year=v?dateYear(v):null;}))
  );
  box.append(grid);
  box.append(el('div',{class:'small'},'Release year and watched date are stored separately.'));
  box.append(button(item.year==null?'Mark as watched':'Mark as unwatched',()=>updateItem(item,()=>{
    if(item.year==null){item.date=selectedDate;item.year=dateYear(selectedDate);}
    else {item.date='';item.year=null;}
  })));
}
function clampInt(v,min,max) { const n=Math.trunc(Number(v)); return Number.isFinite(n)?Math.max(min,Math.min(max,n)):null; }
function renderEpisodes(item,box) {
  const grid=el('div',{class:'detail-grid'});
  grid.append(field('Last watched date',item.last||'', 'date',v=>updateItem(item,()=>item.last=v)));
  const seasonText=(item.seasons||[]).join(', ');
  grid.append(field('Episode counts by season',seasonText,'text',v=>updateItem(item,()=>{
    const counts=v.split(',').map(s=>clampInt(s.trim(),0,500)).filter(n=>n!==null);
    item.seasons=counts;
    item.seasonNums=counts.map((_,i)=>i+1);
  })));
  box.append(grid,el('div',{class:'small'},'Episode ticks and their dates are retained in your viewing history, even if you reduce a season count.'));
  const seasons=el('div',{class:'episode-seasons'});
  (item.seasons||[]).forEach((count,index)=>{
    const number=item.seasonNums?.[index] ?? index+1;
    const section=el('div',{class:'season'});
    const done=Array.from({length:count},(_,i)=>i+1).filter(ep=>item.eps[episodeKey(number,ep)]!==undefined).length;
    section.append(el('h3',{},`Season ${number} Â· ${done}/${count}`));
    const eps=el('div',{class:'episodes'});
    for(let ep=1;ep<=count;ep++){
      const key=episodeKey(number,ep), marked=Object.hasOwn(item.eps,key);
      const b=button(String(ep),()=>updateItem(item,()=>{
        if(marked) delete item.eps[key];
        else {item.eps[key]=selectedDate;item.last=selectedDate;}
      }),{class:`episode${marked?' done':''}`,'aria-pressed':String(marked),title:marked?`Watched ${episodeDate(item.eps[key])}`:'Mark watched'});
      eps.append(b);
    }
    section.append(eps);
    section.append(button('Mark / clear season',()=>updateItem(item,()=>{
      const all=Array.from({length:count},(_,i)=>episodeKey(number,i+1));
      if(all.every(k=>Object.hasOwn(item.eps,k))) all.forEach(k=>delete item.eps[k]);
      else all.forEach(k=>item.eps[k]=selectedDate);
      if(all.some(k=>Object.hasOwn(item.eps,k))) item.last=selectedDate;
    })));
    seasons.append(section);
  });
  box.append(seasons);
}
function renderManga(item,box) {
  const grid=el('div',{class:'detail-grid'});
  grid.append(field('Chapters read',item.read,'number',v=>updateItem(item,()=>{
    const next=clampInt(v,0,100000);
    if(next===null)return;
    const year=String(dateYear(selectedDate));
    const old=Number(item.log[year]||0);
    item.log[year]=Math.max(0,old+(next-item.read));
    item.read=next;
    item.last=selectedDate;
  }),{min:'0'}));
  grid.append(field('Last read date',item.last||'', 'date',v=>updateItem(item,()=>item.last=v)));
  box.append(grid,el('p',{class:'small'},'Chapter history is recorded by year. When lowering the total, the adjustment is applied to the year selected above; other years are left unchanged.'));
  const history=Object.entries(item.log||{}).sort((a,b)=>Number(b[0])-Number(a[0]));
  if(history.length){
    const p=el('p',{class:'small'},'Reading history: '+history.map(([year,count])=>`${year}: ${count}`).join(' Â· '));
    box.append(p);
  }
  box.append(button('+1 chapter',()=>updateItem(item,()=>{
    const year=String(dateYear(selectedDate)); item.read++; item.log[year]=(Number(item.log[year])||0)+1; item.last=selectedDate;
  })));
}
function renderDetails(item) {
  const box=el('div',{class:'detail'});
  const top=el('div',{class:'detail-grid'});
  top.append(field('Rating (0â5)',item.rating||0,'number',v=>updateItem(item,()=>item.rating=clampInt(v,0,5)),{min:'0',max:'5'}));
  top.append(field('Note',item.note||'','text',v=>updateItem(item,()=>item.note=v),{maxlength:'1000'}));
  box.append(top);
  if(item.type==='movie')renderMovieDetails(item,box);
  else if(item.type==='manga')renderManga(item,box);
  else renderEpisodes(item,box);
  const actions=el('div',{class:'row'});
  actions.append(button(item.favorite?'â Favourite':'â Add to favourites',()=>updateItem(item,()=>item.favorite=!item.favorite)));
  actions.append(button('Delete title',()=>{
    if(confirm(`Delete "${item.title}" and its history?`)){items=items.filter(x=>x.id!==item.id);save();expanded=null;render();}
  },{class:'danger'}));
  box.append(actions);
  return box;
}
function renderCard(item) {
  const card=el('article',{class:'item'});
  const main=el('div',{class:'item-main'});
  const copy=el('div',{class:'item-copy'});
  const title=el('div',{class:'item-title'},item.title);
  const meta=el('div',{class:'meta'},`${labels[item.type]} Â· ${status(item)}${item.rating?` Â· ${'â'.repeat(item.rating)}`:''}`);
  copy.append(title,meta);
  const actions=el('div',{class:'item-actions'});
  actions.append(button(expanded===item.id?'Close':'Details',()=>{expanded=expanded===item.id?null:item.id;render();}));
  main.append(copy,actions); card.append(main);
  if(expanded===item.id)card.append(renderDetails(item));
  return card;
}
function render() {
  renderSummary();
  const target=$('library');target.replaceChildren();
  const query=$('searchInput').value.trim().toLowerCase();
  const shown=items.filter(item=>{
    const category=filter==='all'||item.type===filter||(filter==='favorites'&&item.favorite);
    return category&&item.title.toLowerCase().includes(query);
  });
  if(!shown.length){const t=$('emptyTemplate').content.cloneNode(true);target.append(t);return;}
  shown.forEach(item=>target.append(renderCard(item)));
}
function validBackup(data) {
  const raw=Array.isArray(data)?data:(data&&typeof data==='object'&&Array.isArray(data.items)?data.items:null);
  if(!raw||raw.length>10000)throw new Error('Backup must contain a list of up to 10,000 titles.');
  const ids=new Set();
  const cleaned=raw.map((source,index)=>{
    if(!source||typeof source!=='object'||Array.isArray(source))throw new Error(`Title ${index+1} is invalid.`);
    if(typeof source.title!=='string'||!source.title.trim()||source.title.length>200)throw new Error(`Title ${index+1} has an invalid title.`);
    if(!TYPES.includes(source.type))throw new Error(`Title ${index+1} has an invalid category.`);
    const item=normalizeItem(source);
    if(ids.has(item.id))throw new Error('Backup contains duplicate IDs.');
    ids.add(item.id);
    if(item.type==='tv'||item.type==='anime'){
      if(!Array.isArray(item.seasons)||item.seasons.length>100||item.seasons.some(n=>!Number.isInteger(n)||n<0||n>500))throw new Error(`"${item.title}" has invalid season data.`);
      for(const [key,value] of Object.entries(item.eps))if(!/^\d{1,4}x\d{1,4}$/.test(key)||!(typeof value==='string'||typeof value==='number'||value===null))throw new Error(`"${item.title}" has invalid episode history.`);
    }
    if(item.type==='manga'&&(!Number.isInteger(item.read)||item.read<0||item.read>100000))throw new Error(`"${item.title}" has an invalid chapter count.`);
    if(item.type==='movie'&&item.released!==null&&item.released!==undefined&&(!Number.isInteger(item.released)||item.released<1800||item.released>3000))throw new Error(`"${item.title}" has an invalid release year.`);
    return item;
  });
  return cleaned;
}
function exportNotesList() {
  const lines = [
    'WATCH LOG',
    `Exported: ${new Date().toLocaleString()}`,
    '',
    'MOVIES',
    ...items.filter(i=>i.type==='movie').map(i=>`- ${i.title}${i.released?` (${i.released})`:''} | ${i.year==null?'To watch':`Watched ${fmtDate(i.date)}`}${i.rating?` | Rating: ${i.rating}/5`:''}${i.note?` | Note: ${i.note}`:''}`),
    '',
    'TV SHOWS',
    ...items.filter(i=>i.type==='tv').map(i=>`- ${i.title} | ${countEpisodes(i)} / ${totalEpisodes(i)} episodes watched | Seasons: ${(i.seasons||[]).join(', ')} | Last watched: ${fmtDate(i.last)}${i.rating?` | Rating: ${i.rating}/5`:''}${i.note?` | Note: ${i.note}`:''}`),
    '',
    'ANIME',
    ...items.filter(i=>i.type==='anime').map(i=>`- ${i.title} | ${countEpisodes(i)} / ${totalEpisodes(i)} episodes watched | Seasons: ${(i.seasons||[]).join(', ')} | Last watched: ${fmtDate(i.last)}${i.rating?` | Rating: ${i.rating}/5`:''}${i.note?` | Note: ${i.note}`:''}`),
    '',
    'MANGA',
    ...items.filter(i=>i.type==='manga').map(i=>`- ${i.title} | Chapter ${i.read} read | Last read: ${fmtDate(i.last)} | Yearly history: ${Object.entries(i.log||{}).sort((a,b)=>Number(a[0])-Number(b[0])).map(([y,n])=>`${y}: ${n}`).join(', ') || 'none'}${i.rating?` | Rating: ${i.rating}/5`:''}${i.note?` | Note: ${i.note}`:''}`),
    '',
    'EPISODE HISTORY',
    ...items.filter(i=>i.type==='tv'||i.type==='anime').flatMap(i=>{
      const watched=Object.entries(i.eps||{}).sort((a,b)=>{
        const [as,ae]=a[0].split('x').map(Number),[bs,be]=b[0].split('x').map(Number);
        return as-bs||ae-be;
      });
      return watched.length ? [`${i.title}:`, ...watched.map(([key,date])=>`  - Season ${key.split('x')[0]}, episode ${key.split('x')[1]} | ${fmtDate(typeof date==='string'?date:'')}`)] : [];
    })
  ];
  const blob=new Blob([lines.join('\\n')+'\\n'],{type:'text/plain;charset=utf-8'});
  const url=URL.createObjectURL(blob);
  const a=el('a',{href:url,download:`watch-log-list-${new Date().toISOString().slice(0,10)}.txt`});
  document.body.append(a);a.click();a.remove();URL.revokeObjectURL(url);
}
function exportBackup() {
  const payload={schemaVersion:2,exportedAt:new Date().toISOString(),items};
  const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'});
  const url=URL.createObjectURL(blob);
  const a=el('a',{href:url,download:`watch-log-backup-${new Date().toISOString().slice(0,10)}.json`});
  document.body.append(a);a.click();a.remove();URL.revokeObjectURL(url);
}
async function importBackup(file) {
  try{
    const parsed=JSON.parse(await file.text());
    const incoming=validBackup(parsed);
    const mode=confirm(`Backup validated: ${incoming.length} titles.\\n\\nChoose OK to MERGE with this browser's library. Choose Cancel to REPLACE the current library.`);
    const next=mode?mergeItems(items,incoming):incoming;
    if(!mode&&!confirm(`Replace your current ${items.length} titles with ${incoming.length} backup titles? This cannot be undone unless you have another backup.`))return;
    if(!storageAvailable)throw new Error('Browser storage is unavailable or existing data is unreadable. The current library was not changed.');
    const previous=items;items=next;
    if(!save()){items=previous;return;}
    $('backupStatus').textContent=`Imported ${incoming.length} titles.`;
    render();
  }catch(error){$('backupStatus').textContent=error.message||'Backup could not be imported.';}
}
function mergeItems(current,incoming) {
  const byId=new Map(current.map(item=>[item.id,item]));
  for(const item of incoming)byId.set(item.id,item);
  return [...byId.values()];
}
$('typeInput').addEventListener('change',()=>{
  $('seasonField').classList.toggle('hidden',!['tv','anime'].includes($('typeInput').value));
});
$('addForm').addEventListener('submit',event=>{
  event.preventDefault();
  const type=$('typeInput').value;
  const counts=['tv','anime'].includes(type)?$('seasonsInput').value.split(',').map(x=>clampInt(x.trim(),0,500)).filter(n=>n!==null):[];
  addTitle($('titleInput').value,type,counts);
  $('titleInput').value='';$('seasonsInput').value='';
});
$('tabs').addEventListener('click',event=>{
  const b=event.target.closest('button[data-filter]');if(!b)return;
  filter=b.dataset.filter;
  $('tabs').querySelectorAll('button').forEach(x=>x.classList.toggle('active',x===b));
  expanded=null;render();
});
$('searchInput').addEventListener('input',render);
$('backupBtn').addEventListener('click',()=>$('backupDialog').showModal());
$('closeBackup').addEventListener('click',()=>$('backupDialog').close());
$('exportBtn').addEventListener('click',exportBackup);\n$('exportTextBtn').addEventListener('click',exportNotesList);
$('importInput').addEventListener('change',event=>{
  const file=event.target.files?.[0];if(file)importBackup(file);event.target.value='';
});
load();
render();
