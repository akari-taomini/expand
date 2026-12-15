import { profiles, planImport, layers } from './yue-import.mjs';
import { panelLabels, floorFields, babyLine, panelRule } from './yue-panel.mjs';
import { contentOf, judgeInput, extraTags, judgePlan, storyPlan, PROMPT_DEFAULTS } from './yue-prompts.mjs';
import { listModels, normalizeConfig, requestJudge, readConnection, saveConnection } from './yue-api.mjs';
import { bodycordModelProvider, localData, snapshot, unpack, readArchive, saveArchive } from './yue-bridge.mjs';
import { user_avatar } from '../../../personas.js';
import { newId, defaults, phase, status, rate, replay, rowFor, profileChanges, nameKey, sameNameEvents, defaultRules, extract, STORY_RULES } from './yue-engine.mjs';

const KEY = 'taoYueJian';
const ctx = () => SillyTavern.getContext();
const uid = () => 'u:' + user_avatar;
const prefs = () => (ctx().extensionSettings[KEY] ??= { species: {} });
const basis = () => prefs().profiles?.[uid()] || {};
const bodySetting = () => prefs().bodies?.[uid()];
function bodyPatch(person) {
    const mode = bodySetting();
    if (!mode || (person.sex === mode.sex && person.cycle === mode.cycle)) return {};
    const patch = { sex: mode.sex, cycle: mode.cycle };
    if (!mode.cycle) Object.assign(patch, { babies:[],d5:'',implantDay:0,litterType:'',pregnancy: null, parent: '', last: '', candidates: [], risk: 0 });
    return patch;
}
const species = () => prefs().species[uid()] || '人类';
const tell = (s, type = 'info') => window.toastr?.[type](s, '月笺');
function owner(c = ctx()) {
    const file = c.getCurrentChatId();
    if (!file) return '';
    return JSON.stringify([c.groupId ? 'group:' + c.groupId : c.characters[c.characterId]?.avatar, file]);
}
function book(create = false) {
    const c = ctx(), key = owner(c);
    if (!key) return;
    const old = c.chatMetadata[KEY];
    if (old?.owner === key) return old;
    if (create) return c.chatMetadata[KEY] = { owner: key, auto: false, inject: true, rows: [] };
}
function read(b = book()) {
    const s = replay(b?.rows ?? []);
    const p = s.people[uid()] ??= { ...defaults(), ...basis() };
    Object.assign(p, bodyPatch(p));
    p.traits = basis().traits || "";
    p.name = ctx().name1 || '我';
    p.species = species();
    return s;
}
function targets(s) {
    return [[uid(), s.people[uid()]], ...Object.entries(s.people).filter(([k]) => k.startsWith('n:'))];
}
function inject() {
    const b = book(), s = b?.inject && read(b);
    const text = s ? storyPlan(ctx().chat, s, targets(s), b, b.prompts).text : '';
    ctx().setExtensionPrompt(KEY, text, 1, 1, false, 0);
}
let activeRequest;
let generation = 0, revision = 0, busy = false, timer, tab = 'home', who, notice = '';
function persist() {
    revision++;
    refreshBars();
    inject();
    Promise.resolve(ctx().saveMetadata()).catch(() => tell('聊天保存失败，请检查酒馆连接。', 'error'));
}
function ensureUser(b, edits = {}) {
    const state = replay(b.rows), id = uid(), p = state.people[id];
    const patch = profileChanges(p, {
        ...(p ? {} : basis()), ...bodyPatch(p || defaults()),
        name:ctx().name1 || '我', species:species(), ...edits,
    });
    if (Object.keys(patch).length) b.rows.push(rowFor(state, [{type:'profile',id,patch}]));
}
function add(events, source = null) {
    const b = book(true);
    const start = b.rows.length;
    const single = !source && events.length===1 && events[0].type==='profile' ? events[0] : null;
    if (single?.id===uid()) {
        ensureUser(b,single.patch);
    } else {
        const state=read(b);
        if (single) {
            const patch=profileChanges(state.people[single.id],single.patch);
            if (!Object.keys(patch).length) return false;
            events=[{...single,patch}];
        }
        ensureUser(b);
        if (events.length || source) b.rows.push(rowFor(state,events,source));
    }
    if (b.rows.length===start) return false;
    persist();
    return true;
}
function fingerprint(c, end, contentOnly = true, tags) {
    const group = [];
    if (contentOnly) group.push([tags?.length ? judgeInput(c.chat[end],tags) : contentOf(c.chat[end]), c.chat[end]?.swipe_id ?? 0]);
    else for (let i = end; i >= 0; i--) {
        const m = c.chat[i];
        if (i !== end && !m?.is_user && !m?.is_system) break;
        if (m && !m.is_system) group.unshift([m.name, m.mes, m.swipe_id ?? 0]);
    }
    let h = 2166136261;
    const raw = JSON.stringify(group);
    for (let i = 0; i < raw.length; i++) h = Math.imul(h ^ raw.charCodeAt(i), 16777619);
    return (h >>> 0).toString(36);
}
// Only the changed turn and its dependent model results are removed. Manual fixes stay.
function reconcile() {
    const b = book(), c = ctx();
    if (!b) return;
    let pruned=false;
    for (const at of Object.keys(b.excluded || {})) if (!excluded(c,b,+at)) {
        delete b.excluded[at]; pruned=true;
    }
    const bad = b.rows.find(r => r.source && (!c.chat[r.source.at] || fingerprint(c, r.source.at, !!r.source.contentOnly,r.source.tags) !== r.source.hash));
    if (!bad) { if (pruned) persist(); return; }
    b.rows = b.rows.filter(r => (r.source || r.repair)?.at == null || (r.source || r.repair).at < bad.source.at);
    notice = '原文有变，已撤回从楼层 #' + bad.source.at + ' 起的推演，手记保留。';
    persist();
}
function redraw() {
    if (sheet.open && ['home', 'log', 'npc'].includes(tab)) render();
}
async function judge(at, auto = false, manualDate = '', redo = false) {
    const c = ctx(), m = c.chat[at], key = owner(c), person = uid();
    if (!key || !user_avatar || !m || m.is_user || m.is_system || !m.mes?.trim() || m.mes === '...') {
        if (!auto) tell('等角色回复后再推演。');
        return;
    }
    if (busy) { if (!auto) tell('正在推演，请稍候。'); return; }
    reconcile();
    const b = book();
    if (auto && !automatic(b)) return;
    if (excluded(c,b,at)) { if (!auto) tell('这楼已排除，点「已排除」可恢复。'); return; }
    if (b?.rows.some(r=>r.source?.at>at)) { if (!auto) tell('后面的楼层已入账，不能倒序推演。'); return; }
    const tags = b?.prompts?.extraTags || [];
    const hash = fingerprint(c, at,true,tags);
    if (auto && lastError?.at === at && lastError.hash === hash) return;
    const replace = b?.rows.find(r=>r.source?.at===at);
    if (replace && (!redo || replace!==replay(b.rows).log.findLast(item=>!item.unchanged)?.row)) {
        if (!auto) tell('这楼已经记过了。要重算可先在记录里撤回。');
        return;
    }
    if (redo && (!replace || !confirm('调用一次独立接口重新推演？成功后才替换本楼原记录。'))) return;
    const replaceAt = replace ? b.rows.indexOf(replace) : -1;
    const s = replace ? read({...b,rows:b.rows.slice(0,replaceAt)}) : read();
    if (manualDate && s.date) {
        const days = (Date.parse(manualDate) - Date.parse(s.date)) / 86400000;
        if (days < 0 || days > 3650) return tell('日期早于当前剧情或跨度超过 3650 天，请先在「推进时间」里校准日期。');
    }
    const plan = judgePlan(c.chat, at, s, targets(s), b?.prompts, b?.discover !== false, manualDate, i=>excluded(c,b,i));
    if (plan.error) {
        notice = plan.error;
        lastError = {at, hash, message:notice};
        if (!auto) tell(notice);
        redraw(); refreshBars();
        return;
    }
    const { people, messages } = plan;
    const config = getApi();
    if (!config) {
        if (!auto) { tell('请先配置独立推演接口。'); go('settings'); }
        return;
    }
    const guard = generation, rev = revision;
    pending.delete(at); busy = true; inFlight = at; lastError = null;
    const request = new AbortController();
    activeRequest = request;
    const timeout = setTimeout(() => request.abort(), 100000);
    let raw = '';
    refreshBars();
    notice = '正在读取楼层 #' + at + '…';
    redraw();
    try {
        raw = await requestJudge(config, plan.prompt, c.getRequestHeaders(), request.signal, plan.system);
        if (request.signal.aborted || guard !== generation || key !== owner() || person !== uid()) return;
        if (rev !== revision || !ctx().chat[at] || hash !== fingerprint(ctx(), at,true,tags)) {
            notice = '推演时档案或原文有变化，已丢弃旧结果。';
            tell(notice);
            return;
        }
        const events = extract(raw, people, { messages, allPeople:targets(s), discover: b?.discover, ignored: b?.ignored, manualDate });
        const source = { at, hash, tags, manualDate, rollingRaw:true, roster:people.map(([id,p])=>({id,name:p.name})), person, identity:{name:s.people[person].name,species:s.people[person].species}, contentOnly:true, cost:plan.cost, depth:plan.depth, raw: raw.slice(0, 24000) + (raw.length > 24000 ? '…（已截断）' : '') };
        const row = rowFor(s, events, source);
        const archive = book(true);
        if (replace && archive.rows[replaceAt]!==replace) return;
        const staged = {...archive,rows:replace ? archive.rows.slice(0,replaceAt) : archive.rows.slice()};
        ensureUser(staged);
        staged.rows.push(row);
        const next = read(staged);
        const me = next.people[person];
        source.summary = [me.name, me.cycle || me.pregnancy !== null ? status(me) : me.species,
            me.risk ? '累计 ' + me.risk + '%' : '', me.zones.length ? '敏感带 ' + me.zones.length + ' 处' : ''].filter(Boolean).join(' · ');
        trimResponses(staged);
        archive.rows = staged.rows;
        persist();
        notice = '#' + at + ' · ' + (read().log.at(-1).notes.join(' / ') || '本轮没有变化');
        if (!auto && !sheet.open && archive.bars === false) tell('推演已完成。');
    } catch (err) {
        if (guard === generation && request.signal.reason==='floor-cancelled') {
            notice='已停止本楼推演，未写入结果。';
        } else if (guard === generation) {
            notice = '推演失败 · ' + (err.message || '请检查独立接口').slice(0, 100);
            lastError = {at,hash,message:notice,raw:raw.slice(0,24000)};
            tell(notice, 'error');
        }
    } finally {
        clearTimeout(timeout);
        if (guard === generation) {
            activeRequest = null; busy = false; inFlight = undefined; refreshBars(); redraw();
        }
    }
}
const pending = new Set();
function queue(at) {
    if (!Number.isInteger(at) || at === inFlight) return;
    if (excluded(ctx(),book(),at)) return;
    pending.add(at); refreshBars();
    const guard = generation;
    clearTimeout(timer);
    const run = () => {
        if (guard !== generation || !automatic()) { pending.clear(); return; }
        if (busy || (ctx().streamingProcessor && !ctx().streamingProcessor.isFinished)) {
            timer = setTimeout(run, 600);
            return;
        }
        if (!pending.size) { refreshBars(); return; }
        const next = Math.min(...pending);
        pending.delete(next); refreshBars();
        judge(next, true).finally(() => {
            if (guard === generation && pending.size) {
                clearTimeout(timer);
                timer = setTimeout(run, 500);
            }
        });
    };
    timer = setTimeout(run, 700);
}
function reset() {
    activeRequest?.abort(); activeRequest = null; inFlight = lastError = undefined;
    generation++; pending.clear(); busy = false; clearTimeout(timer); notice = '';
    sheet.close();
    sheet.replaceChildren();
    reconcile(); inject(); mount(); refreshBars(); positionHandle();
}

const sheet = document.createElement('dialog');
sheet.id = 'yue-jian';
document.body.append(sheet);
function el(tag, cls, ...nodes) {
    const x = document.createElement(tag);
    if (cls) x.className = cls;
    x.append(...nodes.filter(n => n !== null && n !== undefined));
    return x;
}
const txt = v => el('p', '', v);
const line = (...n) => el('div', 'y-line', ...n);
const card = (...n) => el('section', 'y-card', ...n);
const title = v => el('strong', '', v);
function btn(label, action, cls = '') {
    const b = el('button', cls, label);
    b.type = 'button';
    b.onclick = action;
    return b;
}
function input(val = '', placeholder = '', max = 40) {
    return Object.assign(el('input'), { value: val, placeholder, maxLength: max });
}
function num(val, min, max) {
    return Object.assign(el('input'), { type: 'number', value: val, min, max, required: true });
}
function check(v) { return Object.assign(el('input'), { type: 'checkbox', checked: v }); }
const field = (label, x) => el('label', 'y-field', label, x);
const toggle = (x, label) => el('label', 'y-toggle', x, label);
function choices(x, options) {
    const list = el('datalist');
    list.id = 'y-' + newId();
    for (const v of new Set(options.filter(Boolean))) list.append(new Option(v, v));
    x.setAttribute('list', list.id);
    return el('div', '', x, list);
}
const races = x => choices(x, ['人类', '狐族', '猫族', '狼族', '人鱼', '精灵', '魔族', '血族']);
function form(label, submit, ...parts) {
    const f = el('form', 'y-card', ...parts, el('button', 'y-main', label));
    f.onsubmit = e => { e.preventDefault(); submit(); };
    return f;
}
function go(next, id) {
    tab = next;
    if (id) who = id;
    render();
    if (!sheet.open) sheet.showModal();
    sheet.querySelector('.y-body').scrollTop = 0;
}
function saveAndGo(events, next = 'home') {
    const saved=add(events);
    notice = saved ? read().log.at(-1)?.notes.join(' / ') || '' : '档案没有变化。';
    if (!saved && next!=='home') tell(notice);
    go(next);
}
function picker(input, apply) {
    const results = el('div', 'y-options');
    const host = el('details', '', el('summary', '', '从种族图鉴选择'), results);
    host.ontoggle = async () => {
        if (!host.open || results.children.length) return;
        results.replaceChildren(txt('正在读取本机图鉴…'));
        try {
            const data = await getData();
            const q = Object.assign(el('input'), { type: 'search', placeholder: '搜索 ' + data.catalog.length + ' 个种族或别名' });
            const list = el('div', 'y-options');
            function search() {
                const key = q.value.trim().toLowerCase();
                const found = data.catalog.filter(e => [e.name, ...(e.aliases || [])].some(t => t.toLowerCase().includes(key)));
                list.replaceChildren(...found.slice(0, 24).map(e => btn(e.name, () => {
                    const d = data.describe(e);
                    input.value = d.species;
                    apply(d); host.open = false;
                    info.textContent = [d.species, d.length ? '周期 ' + d.length + ' 天' : '沿用个人周期', d.due ? '孕期约 ' + d.due + ' 天' : '沿用个人孕期', d.traits].filter(Boolean).join(' · ');
                })));
                if (!found.length) list.append(txt('没有匹配项，可以直接手填种族。'));
            }
            q.oninput = search;
            results.replaceChildren(q, list);
            search();
        } catch (e) { results.replaceChildren(txt(e.message)); }
    };
    const info = txt('');
    return el('div', '', host, info);
}
function patchesPicker(root, selected) {
    const slots = el('div');
    const renderOptions = items => {
        slots.replaceChildren();
        for (const p of items) {
            const active = check(selected.has(p.id));
            active.onchange = () => {
                if (active.checked) {
                    if (p.id.startsWith('maternal_')) {
                        selected.delete('maternal_real'); selected.delete('maternal_anime');
                    }
                    selected.set(p.id, p);
                } else selected.delete(p.id);
                renderOptions(items);
            };
            const fieldText = Object.assign(el('textarea'), {value:selected.get(p.id)?.text ?? p.text, rows:7, spellcheck:false});
            fieldText.oninput = () => {
                if (active.checked) selected.set(p.id, {...p, text:fieldText.value, edited:true});
            };
            if (active.checked) slots.append(toggle(active,p.name),el('details','y-edit',el('summary','','编辑内容'),fieldText));
            else slots.append(toggle(active,p.name),el('details','',el('summary','','查看内容'),txt(p.text)));
        }
    };
    renderOptions([...selected.values()]);
    root.append(btn('选择正文提示词', async () => {
        try {
            const { patches } = await getData();
            for (const p of patches) if (selected.has(p.id) && !selected.get(p.id).edited) selected.set(p.id, p);
            renderOptions(patches);
        } catch (e) { tell(e.message, 'error'); }
    }), txt('勾选后可编辑，保存到当前聊天。经期和孕期提示词只在对应阶段发送。'), slots);
}

function sexField(value, cycle) {
    const x = el('select');
    for (const [id, label] of [['', '未指定'], ['男', '男 / 雄性'], ['女', '女 / 雌性'], ['双性','双性']]) x.add(new Option(label, id));
    x.value = value || '';
    x.onchange = () => {
        if (x.value) cycle.checked = x.value === '女' || x.value === '双性';
        cycle.dispatchEvent(new Event('change'));
    };
    return x;
}
function bindPage(body) {
    const current = read().people[uid()];
    const track = check(current.cycle), sex = sexField(current.sex, track);
    let picked = basis();
    const x = input(species(), '默认人类', 24);
    body.append(form('绑定到这个人设', () => {
        if (!track.checked && current.pregnancy !== null && !confirm('关闭后会结束本聊天中这个人设的孕期，已出生的孩子保留。继续吗？')) return;
        if (sex.value || bodySetting() || track.checked !== current.cycle)
            (prefs().bodies ??= {})[uid()] = { sex: sex.value, cycle: track.checked };
        prefs().species[uid()] = x.value.trim() || '人类';
        const data = picked.species === species() ? picked : {};
        (prefs().profiles ??= {})[uid()] = data;
        const old = book();
        const extra = {quality:data.quality ?? 1,litter:data.litter || null,implantRange:data.implantRange || null};
        if (old && data.length && read(old).people[uid()].day <= data.length) {
            add([{type: 'profile', id: uid(), patch: {...extra,length:data.length, ovulation:data.ovulation, duration:data.duration, ...(data.due ? {due:data.due} : {})}}]);
        } else if (old) add([{type:'profile',id:uid(),patch:{...extra,...(data.due ? {due:data.due} : {})}}]);
        ctx().saveSettingsDebounced();
        revision++;
        inject(); mount(); sheet.close();
        tell((ctx().name1 || '当前人设') + ' 已绑定 · ' + species(), 'success');
    }, title(ctx().name1 || '当前人设'), field('选择或输入种族', races(x)),
    picker(x, v => { picked = v; }),
    field('生理性别', sex), toggle(track, '记录本人的月经和受孕'),
    txt('男默认关闭，双性默认开启，可单独调整。关闭后仍能记录敏感带，也能作为孩子的另一方。'),
    txt('种族和生理设定跟随人设，进度、孩子和 NPC 按聊天分开保存。')));
}
function importPage(body,s) {
    const at=owner(), me=uid(), rev=revision, people=targets(s);
    const input=Object.assign(el('textarea'),{rows:6,spellcheck:false,placeholder:'<status_profile name="人物名">…</status_profile>'});
    const preview=el('div','y-import');
    body.append(title('导入 Bodycord 原版状态栏'),txt('粘贴整段，核对人物后再导入。只改本聊天，不调用模型。'),
        field('原版状态栏',input),preview);
    input.oninput=()=>{
        preview.replaceChildren();
        if (!input.value.trim()) return;
        let items;
        try { items=profiles(input.value); }
        catch(e) { preview.append(txt(e.message)); return; }
        const pick=el('select'), dest=el('select'), result=el('div');
        items.forEach((item,i)=>pick.add(new Option((i+1)+' · '+item.name+' · '+(item.fields.进度描述||''),i)));
        if (items.length>1) preview.append(field('识别到 '+items.length+' 份，每次导入一份',pick));
        preview.append(field('导入到',dest),result);
        pick.onchange=()=>{
            const {name}=items[pick.selectedIndex];
            const matches=people.filter(([,p])=>nameKey(p.name)===nameKey(name));
            dest.replaceChildren(new Option('选择目标档案',''));
            if (!matches.length) dest.add(new Option('新建 NPC · '+name,'new'));
            for (const [id,p] of people) dest.add(new Option((id===me?'人设':'NPC')+' · '+p.name,id));
            dest.value=matches.length>1?'':matches[0]?.[0]||'new';
            dest.onchange();
        };
        dest.onchange=()=>{
            result.replaceChildren();
            if (!dest.value) return result.append(txt('存在同名档案，请选择。'));
            const item=items[pick.selectedIndex], fresh=dest.value==='new';
            const id=fresh?'n:'+newId():dest.value, p=s.people[id];
            if (id===me && !p.cycle) return result.append(txt('本人周期已关闭，请先在「调整档案」开启追踪。'));
            let plan;
            try { plan=planImport(item,p,s); }
            catch(e) { result.append(txt(e.message)); return; }
            const {date,notes,patch}=plan;
            const sync=check(false), different=p && nameKey(p.name)!==nameKey(item.name);
            const save=btn('确认导入档案',()=>{
                if (at!==owner() || rev!==revision || me!==uid()) return tell('档案已变化，请重新打开导入页。');
                if ((different || p?.pregnancy!=null && patch.pregnancy===null) &&
                    !confirm('将用「'+item.name+'」的状态更新「'+p.name+'」，可能替换已有孕期。确认继续？')) return;
                const events=[];
                if (date && sync.checked) events.push({type:'date',correct:true,date});
                if (Object.keys(patch).length) events.push({type:'profile',id,patch});
                if (!events.length) return tell('档案没有变化。');
                who=id;
                saveAndGo(events);
            },'y-main');
            const raw=rawDetails(item.raw);
            raw.firstChild.textContent='核对原版状态栏';
            result.append(card(title(item.name+' · 导入预览'),...notes.map(txt),
                different?txt('姓名不同，将保留目标姓名「'+p.name+'」。'):null,
                p && !p.cycle?txt('此 NPC 将开启周期追踪。'):null,
                date && date!==s.date?toggle(sync,'将本聊天剧情日期设为 '+date+'（不推进天数）'):null,
                txt('同时保存原文。身体描述和可识别的敏感带会更新，未识别的细节保留在原文中。'),raw,save));
        };
        pick.onchange();
    };
}

function perspective(p) {
    const box=el('details','y-edit',el('summary','','透视 · Bodycord 原版插画'));
    box.ontoggle=()=>{
        if (!box.open || box.children.length>1) return;
        const pick=el('select'), view=el('div','y-layers'), msg=txt('');
        const stages={auto:'跟随档案',empty:'基础',egg:'卵子',sperm:'精子',sperm_egg:'相遇',fertilized:'受精',implanted:'着床'};
        for (let i=1;i<=5;i++) stages['pregnant_'+i]='孕期 · 第 '+i+' 档';
        for (const [id,label] of Object.entries(stages)) pick.add(new Option(label,id));
        const tier=()=>el('select','',...['空','残留','少','中','多','满'].map((t,i)=>new Option(t,['empty','residue','low','mid','many','max'][i])));
        const base=tier(), womb=tier();
        const draw=()=>{
            const ids=layers(p,pick.value);
            ids[0]='vagina_'+base.value;
            womb.disabled=ids[1]!=='womb_empty';
            if (!womb.disabled) ids[1]='womb_'+womb.value;
            msg.textContent='读取本机原图中…';
            view.replaceChildren();
            let count=0;
            for (const key of ids) {
                const img=el('img');
                img.alt='';
                img.onload=()=>{
                    if (view.contains(img) && ++count===ids.length)
                        msg.textContent='当前示意 · '+stages[ids.at(-1).replace(/^womb_.*/,'empty')]+'。预览不会改动档案。';
                };
                img.onerror=()=>{
                    if (!view.contains(img)) return;
                    view.replaceChildren();
                    msg.textContent='未能加载本机原图。请保留同一扩展目录下的 SillyTavern-Bodycord/assets/stages，原插件可停用。';
                };
                view.append(img);
                img.src=new URL('../SillyTavern-Bodycord/assets/stages/'+key+'.webp',import.meta.url).href;
            }
        };
        pick.onchange=base.onchange=womb.onchange=draw;
        box.append(pick,view,msg,el('details','',el('summary','','手动预览图层'),line(field('底图',base),field('子宫',womb))),
            txt('按月笺周期、累计概率和孕期比例示意。原版的存活时间和液量没有同步。'));
        draw();
    };
    return box;
}

function home(body, s, b) {
    const list = targets(s);
    if (!list.some(([id]) => id === who)) who = uid();
    const p = s.people[who], first = who === uid();
    const tabs = el('div', 'y-scroll', ...list.map(([id, x]) => btn(x.name, () => go('home', id), id === who ? 'y-on' : '')));
    const hero = el('section', 'y-hero',
        line(el('span', '', [p.species, p.sex].filter(Boolean).join(' · ')), btn('调整档案', () => go('edit'))),
        el('h2', '', status(p)));
    if (p.pregnancy !== null || p.cycle) {
        const meter = el('progress');
        meter.max = p.pregnancy !== null ? p.due : p.length;
        meter.value = p.pregnancy ?? p.day;
        hero.append(meter);
    }
    if (p.pregnancy !== null) {
        hero.append(txt('另一方 · ' + (p.parent || '待确认')), p.candidates.length ? txt('本周期相关人物 · ' + p.candidates.join('、')) : '',
            line(btn('确认身世', () => go('edit')), btn('记录出生', () => go('birth'))));
    } else if (p.cycle) {
        hero.append(txt('距下次经期 ' + (p.length - p.day + 1) + ' 天 · 经期 ' + p.duration + ' 天'));
        if (phase(p) !== '黄体期') hero.append(line(title('本周期累计 ' + p.risk + '%'), el('small', '', '每次 +' + rate(p) + '%')),
            txt('再记 1 次 → ' + Math.min(100, p.risk + rate(p)) + '%　·　再过 ' + (p.ovulation + 2 - p.day) + ' 天判定'),
            el('details', '', el('summary', '', '这个概率怎么算？'),
                txt('阶段基础率 · 经期 ' + p.rates[0] + '%，卵泡期 ' + p.rates[1] + '%，排卵窗口 ' + p.rates[2] + '%。每次乘以卵子质量 '+p.quality+'，累计最多 100%。'),
                txt('进入周期第 ' + (p.ovulation + 2) + ' 天时只掷一次，1 到 100 的随机数不超过累计值就算受孕。每笔变化可在「记录」查看。')));
        else hero.append(txt('本周期判定已结束。'));
    }
    if (p.last) hero.append(txt(p.last));
    const clock = btn(s.date || '剧情第 ' + s.elapsed + ' 天', () => go('clock'));
    const date = Object.assign(el('input'), { type:'date', max:'9999-12-31' });
    const dateBox = el('details', 'y-edit', el('summary', '', '本楼日期（可选）'),
        field('剧情日期',date),txt('留空按正文推演。首次填写只对齐日历，以后按日期差推进一次。'));
    dateBox.id = 'yue-turn-date';
    date.onchange = () => { dateBox.firstChild.textContent = date.value ? '本楼日期 · ' + date.value : '本楼日期（可选）'; };
    const action = btn(busy ? '推演中…' : getApi() ? '推演最新一楼' : '配置独立接口', () => {
        if (!getApi()) return go('settings');
        if (date.reportValidity()) judge(ctx().chat.length - 1, false, date.value);
    }, 'y-main');
    action.disabled = busy;
    body.append(line(clock, btn('推进时间', () => go('clock'))), tabs, hero,
        getApi() && !busy ? dateBox : '',
        line(action, btn('手动记录', () => go('manual'))),
        btn('导入原版状态栏',()=>go('import')), perspective(p),
        ...(p.originalPanel ? [el('details','y-raw',el('summary','','上次导入的原版状态栏'),el('pre','',p.originalPanel))] : []),
        el('details','y-edit',el('summary','','完整身体状态'),personPanel(p,who,{events:[]})),
        txt(notice || (automatic(b) && getApi() ? '自动推演已开 · 每次新回复后读取本轮剧情' : '手动推演 · 仅使用月笺独立接口')),
        card(line(title('敏感带'), btn('＋ 记录', () => go('zone'))),
            ...p.zones.map(z => line(el('div', 'y-fill', title(z.area + ' · ' + z.level + '/5'), txt([z.note, z.when].filter(Boolean).join(' · '))),
                btn('编辑', () => zonePage(body, z)))),
            !p.zones.length ? txt('暂无记录。明确的触觉反应会在推演后记到这里。') : null),
        first ? btn('人设种族与性别 · ' + species(), () => go('bind')) : '');
}
function editor(body, s) {
    const fresh = who === 'new', id = fresh ? 'n:' + newId() : who;
    const p = fresh ? { ...defaults(), name: '', cycle: false } : s.people[id];
    const me = id === uid();
    const name = input(p.name, '输入 NPC 名字');
    const race = input(p.species, '人类', 24);
    let traits = { species:p.species, traits:p.traits, litter:p.litter, implantRange:p.implantRange };
    const quality = Object.assign(num(p.quality ?? 1,0,100),{step:'any'});
    const births = num(p.births || 0,0,9999);
    const ovu = num(p.ovulation, 3, 728);
    const on = check(p.cycle), len = num(p.length, 7, 730), dur = num(p.duration, 1, 14);
    const sex = sexField(p.sex, on);
    const day = num(p.day, 1, 730), due = num(p.due, 1, 2000);
    const preg = num(p.pregnancy || 0, 0, 9999), parent = input(p.parent, '留空即待确认');
    const rates = p.rates.slice(0, 3).map(v => Object.assign(num(v, 0, 100),{step:'any'}));
    const advanced = el('details', '', el('summary', '', '调整周期与概率'),
        line(field('周期天数', len), field('经期天数', dur)), line(field('排卵日', ovu), field('孕期天数', due)),
        line(field('卵子质量 · 倍率',quality),field('已生产次数',births)),
        txt('每次增加值为下方阶段基础率乘以卵子质量。默认倍率 1。'),
        line(...rates.map((x, i) => field(['经期', '卵泡期', '排卵窗口'][i], x))),
        txt('排卵窗口包括排卵日及其前后各一天，结束后掷一次 1–100。点数不超过累计值即受孕。'));
    advanced.open = fresh;
    const fields = el('div', 'y-cycle-fields',
        line(field('当前周期第几天', day), field('孕期第几天 · 未孕填 0', preg)),
        field('这一胎的另一方', choices(parent, [...p.candidates, ...targets(s).map(([, q]) => q.name).filter(n => n !== p.name)])),
        txt('这里用于校准。时间流逝请用「推进时间」。'), advanced);
    on.onchange = () => { fields.hidden = !on.checked; };
    on.onchange();
    body.append(form('保存档案', () => {
        if (!me) {
            const entered=nameKey(name.value);
            if (!entered) return tell('请填 NPC 名字。');
            const existing=targets(s).find(([k,q])=>k!==id && nameKey(q.name)===entered);
            if (existing) {
                if (existing[0]===uid()) return tell('与当前人设同名，请直接调整人设档案。');
                if (fresh && confirm('已有同名 NPC，打开原档案继续编辑？')) return go('edit',existing[0]);
                if (!fresh) tell('已有同名 NPC，请在该档案里点「同名补录」。');
                return;
            }
        }
        const length = +len.value, duration = +dur.value;
        if (on.checked && (duration >= +ovu.value - 1 || +ovu.value > length - 2 || +day.value > length)) return tell('经期要在排卵窗口之前结束，排卵日后至少留两天，当前天数不能超过周期。');
        const patch = { name: me ? p.name : name.value.trim() };
        if (!on.checked && p.pregnancy !== null && !confirm('关闭后会结束当前孕期，已出生的孩子保留。继续吗？')) return;
        if (!me) patch.sex = sex.value;
        if (me && on.checked !== p.cycle) {
            (prefs().bodies ??= {})[uid()] = { sex: p.sex, cycle: on.checked };
            ctx().saveSettingsDebounced();
        }
        if (!me) patch.species = race.value.trim() || '人类';
        if (!me) patch.traits = patch.species === traits.species ? traits.traits || '' : '';
        if (!me) Object.assign(patch,{litter:patch.species===traits.species ? traits.litter || null : null,
            implantRange:patch.species===traits.species ? traits.implantRange || null : null});
        const changes = { quality:+quality.value,births:+births.value,ovulation:+ovu.value, cycle: on.checked, length, duration, day: +day.value, due: +due.value,
            pregnancy: on.checked && +preg.value || null, parent: on.checked && +preg.value ? parent.value.trim() : '', rates: [...rates.map(x => +x.value), 0] };
        for (const [k, v] of Object.entries(changes)) if (fresh || JSON.stringify(v) !== JSON.stringify(p[k])) patch[k] = v;
        if (changes.pregnancy !== p.pregnancy || !changes.cycle || (changes.day > changes.ovulation + 1 && p.risk))
            Object.assign(patch, { risk: 0, last: '', candidates: changes.pregnancy ? p.candidates : [] });
        who = id;
        saveAndGo([{ type: 'profile', id, patch }], me ? 'home' : 'npc');
    }, me ? title(p.name + ' · ' + p.species) : field('名字', name),
        !me ? field('种族 · 可直接输入', races(race)) : btn('人设种族与性别', () => go('bind')),
        !me ? picker(race, v => {
            traits = v; quality.value=v.quality ?? 1;
            if (v.due) due.value = v.due;
            if (v.length) { len.value = v.length; ovu.value = v.ovulation; dur.value = v.duration; }
        }) : null,
        me ? txt('周期开关跟随这个人设。') : field('生理性别', sex),
        toggle(on, '可孕 · 记录月经和受孕'),
        !me ? txt('男性可手动勾选，双性默认勾选。推演以这里的设定为准。') : null, fields));
}
function zonePage(body, z = {}) {
    tab = 'zone';
    const area = input(z.area, '例如耳后', 16), level = num(z.level || 1, 1, 5), note = input(z.note, '记录反应', 80);
    if (z.area) area.readOnly = true;
    body.replaceChildren(form('保存记录', () => {
        if (!area.value.trim()) return tell('请输入部位。');
        saveAndGo([{ type: 'zone', id: who, area: area.value.trim(), level: +level.value, note: note.value.trim() }]);
    }, title(read().people[who].name), field('部位', area), field('敏感度 · 1 到 5', level), field('备注', note),
    z.area ? btn('移除这条', () => saveAndGo([{ type: 'zone', id: who, area: z.area, level: 0 }])) : null));
}
function clockPage(body, s) {
    const date = Object.assign(el('input'), { type: 'date', value: s.date, required: true, max: '9999-12-31' });
    const days = num(1, 1, 3650);
    body.append(form('推进', () => saveAndGo([{ type: 'pass', days: +days.value }]),
        title(s.date || '剧情第 ' + s.elapsed + ' 天'), field('剧情过去几天', days),
        txt('所有已建档的人物一起推进，跨过判定日会自动结算。')),
        form('校准日期', () => saveAndGo([{ type: 'date', date: date.value, correct: true }]),
            field('剧情日历', date), txt('只改日期标签，不推进周期。第一次明确日期时也会自动对齐。')));
}
function manual(body, s) {
    const p = s.people[who], count = num(1, 1, 30), by = input('', '可留空，记为未注明', 24);
    if (p.cycle && p.pregnancy === null) {
        if (phase(p) !== '黄体期') body.append(form('记入累计值', () => saveAndGo([
            { type: 'risk', id: who, by: by.value.trim(), count: +count.value }
        ]), title(p.name + ' · 本次 +' + rate(p) + '% / 次'), field('相关人物', choices(by, targets(s).filter(([k]) => k !== who).map(([, q]) => q.name))),
        field('有受孕可能的次数', count), txt('手动补漏。已推演入账的事件无需再填。')));
        body.append(btn('月经今天开始', () => saveAndGo([{ type: 'period', id: who }])));
    }
    body.append(btn('记录敏感带', () => go('zone')), btn(p.cycle ? '调整孕期或周期' : '调整档案', () => go('edit')));
}
function recoveredLabel(e) {
    switch (e.type) {
        case 'risk': return '受孕可能 · '+(e.by || '另一方未注明')+' · '+e.count+' 次';
        case 'period': return '月经开始 · 周期改为第 1 天';
        case 'birth': return '分娩 · '+(e.names.filter(Boolean).join('、') || '未取名');
        case 'zone': return '敏感带 · '+e.area+(e.note?' · '+e.note:'');
        case 'body': return [...Object.entries(e.patch).map(([key,value])=>(panelLabels[key] || '经期表现')+' · '+value),
            ...e.babies.map(k=>'胎儿 '+k.n+' · '+Object.entries(k).filter(([key])=>key!=='n').map(([,v])=>v).join(' · '))].join('，');
    }
}
function recoverPage(body,s,b) {
    const id=who, p=s.people[id], rev=revision;
    if (!p || !b || !id.startsWith('n:')) return;
    const scan=sameNameEvents(b.rows,id,p);
    body.append(title(p.name+' · 同名补录'),
        txt('只查本聊天已保存的原始输出，不调用模型。选中的事件按当前档案记入，旧楼快照和剧情日期保持不变。已手记过的请勿再选。'),
        line(txt(status(p)),btn('调整档案',()=>go('edit',id))));
    if (scan.disabled) body.append(txt(scan.disabled+' 条周期事件未启用。需要时到「调整档案」勾选可孕。'));
    if (!scan.matches.length) {
        body.append(txt(scan.recorded?'能匹配到的事件已经记过了。':'没有可直接补录的同名事件。'));
    }
    if (scan.named) body.append(txt(scan.named+' 楼只列了名字或只把此人记作另一方，没有属于本人的事件。'));
    if (scan.missing || scan.invalid) body.append(txt('缺少原文 '+scan.missing+' 楼 · 无法解析 '+scan.invalid+' 项'));
    if (scan.unmapped) body.append(txt('部分旧输出只有 P 编号，未保存当时的名单，无法凭编号确认姓名。'));
    if (phase(p)==='黄体期' && scan.matches.some(m=>m.choices.some(c=>c.event.type==='risk')))
        body.append(txt('当前周期已判定。此时补录只记行为，不会增加受孕率。'));
    const dates=new Map(s.log.map(entry=>[entry.row,entry.when]));
    for (const {row,choices} of scan.matches.reverse()) {
        const src=row.source;
        const controls=choices.map(({event})=>{
            const blocked=(event.type==='birth' && p.pregnancy===null) ||
                (['period','risk'].includes(event.type) && p.pregnancy!==null);
            const x=check(!blocked);
            x.disabled=blocked;
            return x;
        });
        const submit=btn('补录选中事件',()=>{
            if (busy) return tell('请等本次推演完成。');
            if (book()!==b || rev!==revision || !b.rows.includes(row) || !ctx().chat[src.at] ||
                fingerprint(ctx(),src.at,!!src.contentOnly,src.tags)!==src.hash) {
                return tell('聊天或记录已变化，请重新打开同名补录。');
            }
            const picked=choices.filter((_,i)=>controls[i].checked && !controls[i].disabled);
            if (!picked.length) return tell('先勾选要补录的事件。');
            const record=rowFor(s,picked.map(x=>x.event));
            record.repair={id,at:src.at,hash:src.hash,indices:picked.map(x=>x.index)};
            b.rows.push(record);
            persist();
            notice='已从 #'+src.at+' 补录 '+picked.length+' 条。'+read().log.at(-1).notes.join(' / ');
            tell(notice,'success'); go('recover',id);
        },'y-main');
        body.append(card(line(title('推演 · #'+src.at),el('small','',dates.get(row))),
            ...choices.map(({event},i)=>toggle(controls[i],recoveredLabel(event)+(controls[i].disabled?'（与当前孕期不符）':''))),
            rawDetails(src.raw),submit));
    }
}
function npcPage(body, s) {
    body.append(btn('＋ 新增 NPC', () => go('edit', 'new'), 'y-main'),
        txt(book()?.discover === false ? '本聊天只手动建档。' : '推演自动记录具名女性、双性和明确可孕的角色。已有档案可从旧输出同名补录。'));
    for (const [id, p] of targets(s).slice(1)) body.append(card(
        line(title(p.name), btn(p.species + ' · 编辑', () => go('edit', id))),
        txt([p.sex,p.cycle?'可孕':'未开启可孕',status(p)].filter(Boolean).join(' · ')),
        line(btn('查看记录', () => go('home', id)),btn('同名补录',()=>go('recover',id)), btn('删除档案', () => {
            if (!confirm('删除当前聊天里这个 NPC 的档案和个人记录？孩子档案会保留。')) return;
            const b = book();
            if (!(b.ignored ??= []).includes(p.name)) b.ignored.push(p.name);
            const births = b.rows.flatMap(r => r.events).filter(e => e.id === id && e.type === 'birth');
            b.rows=b.rows.filter(r=>r.repair?.id!==id);
            for (const r of b.rows) r.events = r.events.filter(e => e.id !== id);
            for (const [key,child] of Object.entries(s.children)) if (births.some(e=>key===e.key || key.startsWith(e.key+'-')))
                b.rows.push(rowFor(s,[{type:'child',key,child}]));
            who = uid(); notice = ''; persist(); go('npc');
        }))));
}
function kids(body, s) {
    body.append(btn('＋ 补录孩子', () => go('child', 'new'), 'y-main'), txt('真实身世只记在本聊天。填了对外身份，正文才会收到公开的亲缘关系。'));
    for (const [id, p] of targets(s)) if (p.pregnancy !== null) body.append(card(title('孕期 · ' + p.name),
        txt('另一方 · ' + (p.parent || '待确认')), ...p.babies.map((k,i)=>txt(babyLine(k,i,p))),
        btn('编辑胎儿资料',()=>go('fetus',id)),line(btn('确认身世', () => go('edit', id)), btn('记录出生', () => go('birth', id)))));
    for (const [id, child] of Object.entries(s.children)) body.append(card(
        line(title(child.name), btn('编辑', () => go('child', id))),
        txt('生育方 · ' + child.mother + '　另一方 · ' + (child.parent || '待确认')),
        !child.parent && child.candidates?.length ? txt('候选 · ' + child.candidates.join('、')) : null,
        child.publicParent ? txt('对外身份 · ' + child.publicParent + ' 的孩子') : null,
        ...[child.group,child.species,child.sex,child.dom && '显性 '+child.dom,child.rec && '隐性 '+child.rec,child.talent && '天赋 '+child.talent].filter(Boolean).map(txt),
        txt('出生 · ' + (child.born || '未填写'))));
}
function fetusPage(body,s) {
    const p=s.people[who];
    if (!p || p.pregnancy===null) return;
    const rows=el('div');
    const inputs=[];
    const keys={species:'种族',sex:'性别',parent:'真实致孕方',group:'同卵组',dom:'显性',rec:'隐性',talent:'天赋'};
    function append(k={}) {
        if (inputs.length>=20) return tell('最多逐个登记 20 胎。');
        const fields=Object.entries(keys).map(([key,label])=>[key,label,input(k[key] || '',key==='parent'?p.parent || '待确认':'可留空',60)]);
        inputs.push(fields);
        rows.append(card(title('子 '+inputs.length),...fields.map(([,label,x])=>field(label,x))));
    }
    (p.babies.length ? p.babies : [{}]).forEach(append);
    body.append(form('保存胎儿资料',()=>{
        const babies=inputs.map(fields=>Object.fromEntries(fields.map(([key,,x])=>[key,x.value.trim()])));
        saveAndGo([{type:'profile',id:who,patch:{babies,litterType:''}}],'kids');
    },title(p.name+' · 胎儿资料'),txt('同卵的填相同组名。未填致孕方时沿用这一胎的另一方。'),rows,
    line(btn('＋ 增加一胎',()=>append()),btn('移除末胎',()=>{
        if (inputs.length>1) { inputs.pop(); rows.lastChild.remove(); }
    }))));
}
function childPage(body, s) {
    const birth = tab === 'birth', fresh = who === 'new', p = s.people[who];
    const child = birth ? { mother: p.name, parent: p.parent, candidates: p.candidates, born: s.date || '剧情第 ' + s.elapsed + ' 天' } : s.children[who] || {};
    const names = targets(s).map(([, q]) => q.name);
    const name = input(child.name, '名字或小名'), mother = input(child.mother, '生育方'), parent = input(child.parent, '待确认'), born = input(child.born, '剧情日期或时间');
    const publicParent = input(child.publicParent, '留空不告诉正文');
    const more = birth ? p.babies.slice(1).map(()=>input('','未取名可留空')) : [];
    if (birth) { mother.readOnly = true; born.readOnly = true; }
    body.append(form(birth ? '确认出生并结束孕期' : '保存孩子', () => {
        if (!mother.value.trim() || !name.value.trim()) return tell('请填写孩子名字和生育方。');
        const data = { ...child, name: name.value.trim(), mother: mother.value.trim(), parent: parent.value.trim(), publicParent: publicParent.value.trim(), born: born.value.trim(), candidates: child.candidates || [] };
        saveAndGo(birth ? [
            { type: 'profile', id: who, patch: { parent: data.parent } },
            { type: 'birth', id: who, name:data.name,names:[data.name,...more.map(x=>x.value.trim())],publicParent:data.publicParent }
        ] : [{ type: 'child', key: fresh ? newId() : who, child: data }], 'kids');
    }, field(more.length?'子 1 名字':'孩子名字', name), ...more.map((x,i)=>field('子 '+(i+2)+' 名字',x)),field('生育方', choices(mother, names)), field('另一方', choices(parent, [...(child.candidates || []), ...names])),
    child.candidates?.length ? txt('本周期相关人物 · ' + child.candidates.join('、')) : null,
    field('对外身份 · 名义上的另一方', choices(publicParent, names)),
    txt('填了这格，写正文的模型会收到孩子名字、生育方和名义上的另一方。真实的另一方和候选名单只留在这里。'),
    field('出生时间', born),
    !birth && !fresh ? btn('删除孩子档案', () => {
        if (confirm('移除这个孩子的档案？')) saveAndGo([{ type: 'removeChild', key: who }], 'kids');
    }) : null));
}
// Expire only the verbose response, never the events needed for replay.
// Responses saved before this policy are preserved unless explicitly included.
function trimResponses(b, includeLegacy=false) {
    const limit=b.rawLimit ?? 10;
    if (limit<0) return;
    let kept=0;
    for (let i=b.rows.length-1;i>=0;i--) {
        const src=b.rows[i].source;
        if (!src?.raw || (!includeLegacy && !src.rollingRaw)) continue;
        if (kept++>=limit) { delete src.raw; delete src.roster; }
        else if (includeLegacy) src.rollingRaw=true;
    }
}
function logOptions(b) {
    const limit=el('select');
    for (const [n,label] of [[10,'最近 10 次'],[3,'最近 3 次'],[30,'最近 30 次'],[0,'不保留原文'],[-1,'全部保留']])
        limit.add(new Option(label,String(n)));
    limit.value=String(b?.rawLimit ?? 10);
    const legacy=b?.rows.filter(r=>r.source?.raw && !r.source.rollingRaw).length || 0;
    const include=check(false);
    return el('details','y-edit',el('summary','','原始输出保存设置'),
        field('本聊天的推演原文',limit),
        txt('仅影响「查看原始输出」。状态、日期、身世和撤回记录都会保留。'),
        legacy ? toggle(include,'同时整理旧版留下的 '+legacy+' 份原文') : null,
        btn('保存原文设置',()=>{
            if (busy || book()!==b) return tell('请等推演结束后再设置。');
            const n=Number(limit.value);
            const target=book(true);
            const count=target.rows.filter(r=>r.source?.raw && (include.checked || r.source.rollingRaw)).length;
            if (n>=0 && count>n && !confirm('将清除较早的 '+(count-n)+' 份原始输出，清除后无法恢复。保留推演结果和状态记录。继续吗？')) return;
            target.rawLimit=n;
            trimResponses(target,include.checked);
            persist(); go('log'); tell('原文设置已保存。');
        }));
}
function logs(body,s) {
    const b=book();
    const rows=s.log.filter(entry=>!entry.unchanged).reverse();
    if (!rows.length) { body.append(txt('记录还空着。推演和手动操作都会显示在这里。'),logOptions(b)); return; }
    const latest=rows[0];
    const caption=({row,kind})=>row.source?'推演 · #'+row.source.at:kind;
    function contents(entry) {
        const {row,notes,when}=entry;
        const parts=notes.length ? notes.map(txt) : [txt('没有变化')];
        if (row.source) parts.push(snapshotPanel(b,{row,when}));
        if (row.source?.raw) parts.push(rawDetails(row.source.raw));
        return parts;
    }
    body.append(card(line(title(caption(latest)),el('small','',latest.when)),
        ...contents(latest),btn('撤回这条',()=>{
            if (book()!==b || b.rows.length!==s.log.length || b.rows.some((r,i)=>r!==s.log[i].row)) return;
            // Discard trailing legacy no-ops along with the edit they repeated.
            b.rows.splice(b.rows.indexOf(latest.row)); notice='已撤回。'; persist(); go('log');
        })));
    const previous=rows.slice(1);
    if (previous.length) {
        const host=el('div','y-log-list');
        const size=10;
        function page(start) {
            host.replaceChildren();
            const chunk=previous.slice(start,start+size);
            let day,group;
            for (const entry of chunk) {
                if (day!==entry.when) {
                    day=entry.when;
                    group=el('section','y-log-day',el('strong','',day));
                    host.append(group);
                }
                const preview=entry.notes[0] || '没有变化';
                const detail=el('details','y-log-entry',
                    el('summary','',el('span','',caption(entry)),el('span','',preview)));
                detail.ontoggle=()=>{
                    if (detail.open && detail.childElementCount===1) detail.append(...contents(entry));
                };
                group.append(detail);
            }
            if (previous.length>size) {
                const newer=btn('较新',()=>page(start-size)),older=btn('较早',()=>page(start+size));
                newer.disabled=start===0;
                older.disabled=start+size>=previous.length;
                host.append(line(newer,el('small','',1+start/size+' / '+Math.ceil(previous.length/size)),older));
            }
        }
        const fold=el('details','y-edit y-log-history',el('summary','','更早记录 · '+previous.length+' 条'),host);
        fold.ontoggle=()=>{ if (fold.open && !host.childElementCount) page(0); };
        body.append(fold);
    }
    body.append(logOptions(b));
}
function automatic(b = book()) { return b?.auto === true && b?.judgeVersion === 2; }
function getApi() {
    return readConnection(prefs());
}
function stopApi() {
    activeRequest?.abort();
    refreshBars();
    clearTimeout(timer);
    pending.clear();
}
let pendingSave;
function applyApi(config) {
    const c = ctx();
    saveConnection(prefs(), config, () => c.saveSettingsDebounced());
    stopApi();
    clearTimeout(pendingSave);
    notice = '正在保存酒馆设置…';
    pendingSave = setTimeout(() => {
        pendingSave = null;
        notice = '还没收到酒馆的保存确认，请检查酒馆连接。';
        tell(notice, 'warning');
    }, 12000);
    go('settings');
}
function pickModel(models, choose) {
    const dialog = el('dialog','y-model-dialog');
    const search = input('', '搜模型名字…', 200);
    search.type = 'search';
    search.autocomplete = 'off';
    const results = el('div','y-model-results');
    const count = txt('');
    function draw() {
        const query = search.value.trim().toLowerCase();
        const matches = models.filter(id => id.toLowerCase().includes(query));
        count.textContent = !matches.length ? '没有匹配的模型' :
            matches.length > 200 ? '匹配 ' + matches.length + ' 个，显示前 200 个，请缩小搜索范围' :
                '共 ' + matches.length + ' 个模型';
        results.replaceChildren(...matches.slice(0, 200).map(id =>
            line(el('span','',id), btn('用这个', () => { dialog.close(); choose(id); }))));
        results.scrollTop = 0;
    }
    search.oninput = draw;
    dialog.append(line(title('选择模型'),btn('关闭',()=>dialog.close())),search,count,results);
    dialog.onclose = () => dialog.remove();
    sheet.append(dialog);
    draw();
    dialog.showModal();
}

function apiPage() {
    const old = getApi();
    const url = input(old?.url || '', 'https://…/v1', 500);
    const model = input(old?.model || '', '从列表选择或手填', 512);
    const key = input('', old ? '已填写 · 不换地址可留空' : '独立接口密钥', 4096);
    key.type = 'password'; key.autocomplete = 'new-password';
    for (const i of [url, model, key]) {
        i.autocapitalize = 'off'; i.spellcheck = false;
    }
    const info = txt(old ? '当前推演模型 · ' + old.model : '未配置，只能手动填记录。');
    // Legacy credentials stay local unless the user explicitly imports and saves.
    const legacy = !old && prefs().clientId ? btn('带入旧版填写的配置', () => {
        const id = 'yue-api-' + prefs().clientId;
        for (const store of ['sessionStorage','localStorage']) {
            try {
                const saved = normalizeConfig(JSON.parse(window[store].getItem(id)));
                url.value = saved.url; model.value = saved.model; key.value = saved.key;
                info.textContent = '已带入旧配置。检查地址和模型后点保存。';
                return;
            } catch {}
        }
        info.textContent = '没找到旧版配置，请重新填写。';
    }) : null;
    const draft = () => ({ url:url.value, model:model.value,
        key:key.value || (url.value.trim() === old?.url ? old.key : '') });
    const fetchModels = btn('拉取模型列表', async () => {
        const config = draft();
        if (!config.url.trim() || !config.key.trim()) {
            info.textContent = '请先填写接口地址和密钥。';
            return;
        }
        fetchModels.disabled = true;
        fetchModels.textContent = '正在拉取…';
        try {
            const provider = await bodycordModelProvider();
            const models = await listModels(config, ctx().getRequestHeaders(), provider);
            if (!sheet.open || !fetchModels.isConnected) return;
            if (draft().url !== config.url || draft().key !== config.key) {
                info.textContent = '接口资料变了，请重新拉取。';
                return;
            }
            pickModel(models, id => {
                model.value = id;
                info.textContent = '已选 ' + id + '，点「保存独立接口」生效。';
            });
        } catch(e) {
            info.textContent = e.message;
            tell(e.message, 'warning');
        } finally {
            fetchModels.textContent = '拉取模型列表';
            fetchModels.disabled = false;
        }
    });
    return form('保存独立接口', () => {
        try {
            applyApi(normalizeConfig(draft()));
        } catch(e) { info.textContent = e.message; }
    }, title('独立推演接口'), info, legacy,
    txt('用 OpenAI 兼容接口。保存不发推演请求，失败不重试，不调用正文连接。'),
    field('接口地址',url),
    btn('填入 Gemini 兼容地址', () => { url.value = 'https://generativelanguage.googleapis.com/v1beta/openai'; key.value = ''; }),
    field('API Key',key), line(field('模型名',model), fetchModels),
    txt('地址、模型和密钥保存在当前酒馆账号的扩展设置中。完整设置备份含明文密钥，请勿分享。'),
    old ? btn('清除独立接口', () => {
        try { applyApi(null); } catch(e) { info.textContent = e.message; }
    }) : null);
}
let cachePath, cachePack;
async function getData() {
    const path = prefs().archive;
    if (!path) return localData(ctx().extensionSettings.bodycord);
    if (cachePath !== path) { cachePack = await readArchive(path); cachePath = path; }
    return unpack(cachePack);
}
function archivePage() {
    const info = txt(prefs().archive ? '正在核对独立资料…' : '可从本机迁移，或导入一份月笺资料包。');
    const report = data => {
        info.textContent = '已独立保存 · ' + data.catalog.length + ' 个种族 · ' + data.patches.length + ' 条提示词。可以卸载 Bodycord。';
    };
    const file = Object.assign(el('input'), {type:'file',accept:'.json,application/json',hidden:true});
    const copy = btn('一键迁移 Bodycord', () => transfer(async () => snapshot(await localData(ctx().extensionSettings.bodycord))));
    const restore = btn('导入资料包', () => file.click());
    const backup = btn('导出备份', async () => {
        try {
            const pack = await readArchive(prefs().archive);
            const a = el('a');
            a.download = 'YueJian-Resources.json';
            a.href = URL.createObjectURL(new Blob([JSON.stringify(pack)], {type:'application/json'}));
            a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
        } catch { info.textContent = '导出失败，请检查酒馆连接。'; }
    });
    backup.hidden = !prefs().archive;
    async function transfer(load) {
        if (prefs().archive && !confirm('切换到这份资料？原资料文件会留在酒馆。')) return;
        copy.disabled = restore.disabled = true;
        info.textContent = '正在保存并回读校验…';
        try {
            const pack = await load();
            const path = await saveArchive(pack, ctx().getRequestHeaders(), newId());
            prefs().archive = path; cachePath = path; cachePack = pack;
            ctx().saveSettingsDebounced(); backup.hidden = false;
            report(unpack(pack));
        } catch (e) { info.textContent = '迁移没有完成。' + e.message; }
        finally { copy.disabled = restore.disabled = false; file.value = ''; }
    }
    file.onchange = () => {
        const chosen = file.files[0];
        if (chosen && chosen.size <= 16000000) transfer(async () => JSON.parse(await chosen.text()));
        else info.textContent = '请选择小于 16 MB 的月笺资料包。';
    };
    if (prefs().archive) getData().then(report).catch(() => {info.textContent = '资料无法读取，请导入备份或重新迁移。';});
    return card(title('独立图鉴与提示词'), info, copy, line(restore,backup), file,
        txt('只迁移可用种族和兼容文案。原插件的历史存档、接口密钥与插画不在其中。卸载前请备份需要的旧存档。'));
}
function installHandle() {
    let grab;
    const h = btn('', () => {
        if (grab?.moved) { grab = null; return; }
        go('home', uid());
    });
    h.id = 'yue-handle'; h.title = '月笺 · 拖动可贴边';
    h.setAttribute('aria-label', '打开月笺');
    h.append(el('span', '', '☾'));
    document.body.append(h);
    function place() {
        const d = prefs().dock || {};
        h.hidden = !!d.hidden;
        h.style.top = Math.min(innerHeight - 60, Math.max(32, (d.y ?? .53) * innerHeight)) + 'px';
        h.style.left = d.left ? '-9px' : (innerWidth - 31) + 'px';
        h.classList.toggle('y-left', !!d.left);
    }
    h.onpointerdown = e => {
        if (!e.isPrimary || e.button !== 0) return;
        grab = { x:e.clientX,y:e.clientY, id:e.pointerId };
        h.setPointerCapture(e.pointerId);
    };
    h.onpointermove = e => {
        if (grab?.id !== e.pointerId || Math.hypot(e.clientX-grab.x, e.clientY-grab.y)<5) return;
        grab.moved = true;
        h.style.top = Math.min(innerHeight - 52, Math.max(20,e.clientY - 20)) + 'px';
        h.style.left = (e.clientX - 20) + 'px';
    };
    h.onpointerup = e => {
        if (grab?.id !== e.pointerId || !grab.moved) return;
        prefs().dock = {left:e.clientX<innerWidth/2, y:parseFloat(h.style.top)/innerHeight};
        ctx().saveSettingsDebounced(); place();
        const ended = grab;
        setTimeout(() => { if (grab === ended) grab = null; }, 400);
    };
    h.onpointercancel = () => { grab = null; place(); };
    window.addEventListener('resize', place);
    place();
    return place;
}

function rawDetails(t) {
    return el('details','y-raw',el('summary','','查看原始输出'),el('pre','',t));
}
let statusFrame, lastError, inFlight;
function refreshBars() {
    cancelAnimationFrame(statusFrame);
    statusFrame = requestAnimationFrame(drawBars);
}
function personPanel(p,id,row) {
    const {fields,meter} = floorFields(p,id,row,phase(p),rate(p));
    const block = el('section','yue-person',
        el('strong','',[p.name,p.species,p.sex].filter(Boolean).join(' · ')));
    if (meter) block.append(Object.assign(el('progress'),{max:meter[1],value:meter[0]}));
    const grid = el('dl','yue-values');
    for (const [key,label] of Object.entries({...panelLabels,period:'经期监测'})) {
        if (!fields[key]) continue;
        grid.append(el('dt','',label),el('dd','',fields[key]));
    }
    block.append(grid);
    return block;
}
// Materialize an old snapshot only when opened. Never consult today's persona.
function snapshotPanel(b,item,borrowed=false) {
    const row = item.row, source = row.source;
    const label = borrowed ? '沿用第 '+source.at+' 楼 · '+item.when : '本楼状态 · '+item.when;
    const panel = el('details','yue-snapshot',el('summary','',label));
    panel.ontoggle = () => {
        if (!panel.open || panel.childElementCount>1 || b!==book()) return;
        const pos = b.rows.indexOf(row);
        if (pos<0) return;
        const saved = replay(b.rows.slice(0,pos+1));
        const actor = source.person || Object.keys(saved.people).find(k=>k.startsWith('u:'));
        for (const id of [actor,...Object.keys(saved.people).filter(k=>k.startsWith('n:'))]) {
            const p = saved.people[id];
            if (!p) continue;
            if (id===actor && source.identity) Object.assign(p,source.identity);
            panel.append(personPanel(p,id,borrowed ? {events:[]} : row));
        }
    };
    return panel;
}
function excluded(c,b,at) {
    const hash = b?.excluded?.[at];
    return !!hash && !!c.chat[at] && hash===fingerprint(c,at);
}
function cancelFloor(at) {
    pending.delete(at);
    if (inFlight===at) activeRequest?.abort('floor-cancelled');
    refreshBars();
}
function flipFloor(at) {
    const b=book(true), c=ctx();
    if (!b || !c.chat[at]) return;
    if (busy && inFlight!==at) return tell('请等正在推演的楼层结束。');
    const off = excluded(c,b,at);
    if (!off && b.rows.some(r=>r.source?.at===at)) {
        if (!confirm('排除此楼会撤回本楼和后续推演，手记保留。确认排除？')) return;
        b.rows=b.rows.filter(r=>(r.source || r.repair)?.at == null || (r.source || r.repair).at<at);
    }
    if (off) delete b.excluded[at];
    else {
        cancelFloor(at);
        (b.excluded ??= {})[at]=fingerprint(c,at);
    }
    if (lastError?.at===at) lastError=null;
    persist(); redraw();
}
function drawBars() {
    const chat = document.querySelector('#chat');
    if (!chat) return;
    const b=book(), c=ctx(), enabled=owner(c) && b?.bars!==false;
    const history = new Map();
    let latestEntry;
    if (enabled && b) for (const item of replay(b.rows).log) {
        if (!item.unchanged) latestEntry=item.row;
        if (item.row.source) history.set(item.row.source.at,item);
    }
    const floors = [...history.keys()].sort((a,b)=>a-b);
    const end = c.chat.length - 1, configured = !!getApi();
    const last = floors.at(-1) ?? -1;
    let gap = last+1;
    while (gap<end && (!contentOf(c.chat[gap]) || excluded(c,b,gap))) gap++;
    const previous = new Map();
    let before;
    for (let i=0; i<=end; i++) { previous.set(i,before); if (history.has(i)) before=i; }
    for (const mes of chat.querySelectorAll('.mes[mesid]')) {
        const at=Number(mes.getAttribute('mesid')), message=c.chat[at];
        const text = mes.querySelector('.mes_text'), prev=mes.querySelector('.yue-strip');
        if (!enabled || !text || !message || message.is_user || message.is_system) {
            prev?.remove(); continue;
        }
        const item=history.get(at), latest=at===end, running=inFlight===at;
        const queued=pending.has(at), off=excluded(c,b,at);
        const error=lastError?.at===at && lastError.hash===fingerprint(c,at,true,b?.prompts?.extraTags) ? lastError : null;
        const missing=!item && !running && !off && !contentOf(message);
        const canRun=!off && !missing && (latest || (!item && at===gap));
        const key=JSON.stringify([generation,revision,at,latest,running,queued,off,error?.message,configured,missing,canRun]);
        if (prev?.dataset.token===key) continue;
        const box=el('div','yue-strip');
        box.dataset.token=key;
        const style=getComputedStyle(text);
        box.style.fontFamily=style.fontFamily;
        box.style.fontSize=style.fontSize;
        box.style.color=style.color;
        const toggleFloor=btn(off?'已排除':'参与推演',()=>flipFloor(at),'yue-participate');
        toggleFloor.setAttribute('aria-pressed',String(!off));
        toggleFloor.title=off?'恢复参与推演':'排除此楼';
        const head=el('div','yue-head',btn('☾  月笺',()=>go('home',uid())),toggleFloor,el('i'));
        box.append(head);
        if (running || queued) head.append(btn(running?'停止推演':'取消排队',()=>cancelFloor(at)));
        else if (canRun && (!item || item.row===latestEntry)) {
            if (configured && latest && !item) head.append(btn('填日期',()=>{
                go('home',uid());
                const d=sheet.querySelector('#yue-turn-date');
                if (d) { d.open=true; d.scrollIntoView({block:'center'}); }
            }));
            const label=item?'重新推演':latest?'手动推演':'补推本楼';
            head.append(btn(configured?label:'配置独立接口',()=>configured?judge(at,false,item?.row.source.manualDate || '',!!item):go('settings')));
        }
        if (off) box.append(el('div','yue-change','本楼不参与推演'));
        else {
            if (running || queued || missing) box.append(el('div','yue-change',running?'推演中…':queued?'等待推演…':'未找到正文 · 已跳过'));
            if (error) {
                box.append(el('div','yue-change',error.message));
                if (error.raw) box.append(rawDetails(error.raw));
            }
            if (item) {
                const source=item.row.source;
                if (source.summary) box.append(el('div','yue-summary',source.summary));
                const changes=item.notes.filter(n=>!n.includes('相关人物 ·'));
                box.append(el('div','yue-change',changes.slice(0,2).join('　·　') || '本轮无变化'));
                box.append(snapshotPanel(b,item));
                const detail=el('details','yue-result',el('summary','','推演明细'),...changes.map(x=>el('div','',x)));
                const hidden=item.notes.filter(n=>n.includes('相关人物 ·'));
                if (hidden.length) detail.append(el('details','',el('summary','','查看亲缘线索'),...hidden.map(x=>el('div','',x))));
                if (source.cost) detail.append(el('div','','推演读取 '+source.depth+' 楼 · 输入约 '+source.cost+' Token'));
                if (source.raw) detail.append(rawDetails(source.raw));
                box.append(detail);
            } else {
                const earlier=previous.get(at);
                if (earlier!==undefined) box.append(snapshotPanel(b,history.get(earlier),true));
                else if (!running && !queued && !missing) box.append(el('div','yue-change','本楼暂无推演记录'));
            }
        }
        if (prev) {
            if (prev.dataset.token?.startsWith('['+generation+',')) {
                for (const cls of ['yue-result','yue-snapshot']) {
                    const next=box.querySelector('.'+cls);
                    if (next && prev.querySelector('.'+cls)?.open) next.open=true;
                }
            }
            prev.replaceWith(box);
        } else text.after(box);
    }
}

function promptPage(body,b,s) {
    const cfg = { ...PROMPT_DEFAULTS, ...b?.prompts };
    const depth = num(cfg.depth,1,20);
    const chosen = extraTags(cfg.extraTags).tags;
    const withTitle = check(chosen.includes('title'));
    const others = input(chosen.filter(t=>t!=='title').join('，'),'如 time，status，剧情日期',500);
    const selection = () => extraTags((withTitle.checked?'title ':'') + others.value);
    const sentTags = txt('');
    const storyBudget = num(cfg.storyBudget,100,200000);
    const judgeBudget = num(cfg.judgeBudget,100,200000);
    const sceneOnly = check(cfg.sceneOnly), traits = check(cfg.traits);
    const family = check(cfg.family), zones = check(cfg.zones);
    const area = (value, placeholder, rows=5) => Object.assign(el('textarea'),{
        value, placeholder, rows, spellcheck:false,
    });
    const rulesDefault = defaultRules(b?.discover !== false).trim();
    const system = area(cfg.system,'可选，留空只使用内置系统提示。');
    const rules = area(cfg.rules || rulesDefault,'留空恢复内置记录规则',12);
    const story = area(cfg.story || STORY_RULES,'留空恢复默认正文提示',5);
    const edit = (label, input, original) => el('details','y-edit',el('summary','',label),
        input,btn('恢复默认',()=>{input.value=original; update();}));
    const draft = () => ({
        depth: +depth.value, extraTags:selection().tags, sceneOnly:sceneOnly.checked, traits:traits.checked,
        family:family.checked, zones:zones.checked,
        judgeBudget:+judgeBudget.value,storyBudget:+storyBudget.value,
        system:system.value, rules:rules.value.trim() === rulesDefault ? '' : rules.value,
        story:story.value.trim() === STORY_RULES ? '' : story.value,
    });
    const counts = txt('');
    const judgeOut = el('pre'), storyOut = el('pre');
    const showJudge = el('details','y-raw',el('summary','','预览独立推演'),judgeOut);
    const showStory = el('details','y-raw',el('summary','','预览月笺注入正文的内容'),storyOut);
    function update() {
        const c = ctx(), settings = draft();
        const {tags,invalid} = selection();
        sentTags.textContent = invalid.length ? '无法添加 · '+invalid.join('、') :
            '读取范围 · '+['content',...tags].map(t=>'<'+t+'>').join('  ');
        const j = excluded(c,b,c.chat.length-1) ? {error:'本楼已排除。'} :
            judgePlan(c.chat,c.chat.length-1,s,targets(s),settings,b?.discover !== false,'',i=>excluded(c,b,i));
        const main = storyPlan(c.chat,s,targets(s),b || {inject:true},settings);
        counts.textContent = [
            j.error || ('推演约 ' + j.cost + ' Token · ' + j.depth + ' 楼 · ' + j.people.length + ' 人'),
            j.removed ? '已省略 ' + j.removed + ' 楼旧正文' : '',
            j.messages && settings.extraTags.length ? '本楼匹配额外标签 '+(j.messages[0]?.tags?.length || 0)+' 段' : '',
            '正文注入约 ' + main.cost + ' Token' + (main.removed ? '（超预算，部分内容未发）' : ''),
        ].filter(Boolean).join('　');
        judgeOut.textContent = j.error || 'System\n' + j.system + '\n\nUser\n' + j.prompt;
        storyOut.textContent = main.text || (main.removed ? '超预算，未注入。' : '正文联动已关闭。');
    }
    const f = form('保存本聊天提示词', () => {
        if (selection().invalid.length) return tell('请检查额外标签名。正文已默认读取，思考等隐藏区不可添加。');
        const x = book(true);
        x.prompts = draft();
        lastError = null;
        ensureUser(x); persist(); notice = '已保存本聊天提示词。'; go('home',uid());
    }, title('发送范围 · 仅当前聊天'),
        txt('默认只取 AI 回复的 <content>。没有完整正文就跳过。用户楼、注释和思考不发送。'),
        toggle(withTitle,'附带 <title> 标题与剧情时间'),
        field('额外标签 · 用逗号分开，可留空',others),sentTags,
        txt('正文内外都能读取。可填 time 或 <time>，清空即可移除。旧楼只供参考。'),
        field('推演读取最近几楼 AI 回复（含本楼）',depth),
        toggle(sceneOnly,'只带正文提到的 NPC 和孩子'),
        txt('人设始终保留。推演按选中楼数匹配名字，写正文时看最近两楼。'),
        line(field('推演上限 · Token',judgeBudget),field('正文注入上限 · Token',storyBudget)),
        txt('本地估算输入量，实际以模型为准。推演先减旧楼，本楼仍超限就不发。'),
        title('独立推演'),field('自填系统提示 · 放在记录规则前',system),
        edit('编辑记录规则',rules,rulesDefault),
        !cfg.rules || cfg.rules.includes(panelRule) ? null : btn('给自填规则补上状态栏字段',()=>{
            if (!rules.value.includes(panelRule)) rules.value += '\n'+panelRule;
            update();
        }),
        txt('保留 events、newPeople 和原有字段名，月笺按这些字段读取结果。'),
        title('给正文模型'),edit('编辑正文提示',story,STORY_RULES),
        toggle(traits,'种族资料'),toggle(zones,'敏感带与等级'),toggle(family,'已公开的亲缘'),
        counts,showJudge,showStory,
        txt('预览只在本机生成，不调用模型。提示词随聊天保存，导出聊天会包含这些内容。'));
    f.addEventListener('input',update);
    body.append(f); update();
}

function settingsPage(body, b) {
    const handle = check(!prefs().dock?.hidden);
    handle.onchange = () => {
        prefs().dock = {...prefs().dock, hidden: !handle.checked};
        ctx().saveSettingsDebounced(); positionHandle();
    };
    const showBars = check(b?.bars !== false);
    const api = apiPage();
    if (!getApi()) body.append(api);
    const selected = new Map((b?.patches || []).map(m => [m.id,m]));
    const patches = el('div');
    patchesPicker(patches, selected);
    const discover = check(b?.discover !== false);
    const auto = check(automatic(b)), feedback = check(b?.inject ?? true);
    body.append(form('保存本聊天设置', () => {
        if (auto.checked && !getApi()) return tell('请先保存独立接口，正文连接不会用于推演。');
        const x = book(true);
        x.bars = showBars.checked;
        x.judgeVersion = 2;
        x.patches = [...selected.values()];
        x.auto = auto.checked;
        x.discover = discover.checked;
        if (!x.auto) { pending.clear(); clearTimeout(timer); }
        x.inject = feedback.checked;
        ensureUser(x);
        persist(); notice = ''; go('home', uid());
    }, toggle(auto, '每次角色回复后自动推演'),
    txt('默认手动。开启后每次新回复只请求一次独立接口，按「提示词」页的范围读取正文。'),
    toggle(showBars, '回复下显示透明状态栏'), toggle(handle,'显示贴边月牙（全局）'),
    toggle(discover, '推演时自动新增 NPC'),
    txt('只为有名字、明确出场的女性、双性或明确可孕者建档。没说周期日时，随机从第 6 至 28 天起算，可手动校准。删除后不会自动加回。'),
    toggle(feedback, '让正文跟随身体状态'),
    txt('从建档起，把种族、阶段和敏感部位发给写正文的模型。只发送手动公开的亲缘，不发概率或私人备注。'), patches),
    archivePage());
    if (getApi()) body.append(api);
}
const navigation = { home: '当前', npc: 'NPC', kids: '孩子', log: '记录', prompts: '提示词', settings: '设置' };
function render() {
    const b = book(), s = read();
    const head = line(el('div', 'y-brand', el('i', 'fa-solid fa-moon'), ' 月笺'), btn('关闭', () => sheet.close()));
    const body = el('div', 'y-body');
    const bar = tab in navigation ? el('nav', '', ...Object.entries(navigation).map(([k, v]) =>
        btn(v, () => go(k, k === 'home' ? uid() : null), tab === k ? 'y-on' : '')))
        : btn('‹ 返回', () => owner() ? go(tab==='recover' ? 'npc' : ['child', 'birth', 'fetus'].includes(tab) ? 'kids' : 'home') : sheet.close(), 'y-back');
    sheet.replaceChildren(head, bar, body);
    if (tab === 'bind') return bindPage(body);
    if (tab === 'settings' && (!owner() || !user_avatar)) { body.append(apiPage(),archivePage()); return; }
    if (!owner() || !user_avatar) return body.append(txt('请先选择人设，打开一段聊天。'));
    switch (tab) {
        case 'import': importPage(body,s); break;
        case 'home': home(body, s, b); break;
        case 'npc': npcPage(body, s); break;
        case 'recover': recoverPage(body,s,b); break;
        case 'kids': kids(body, s); break;
        case 'fetus': fetusPage(body,s); break;
        case 'birth': case 'child': childPage(body, s); break;
        case 'log': logs(body, s); break;
        case 'prompts': promptPage(body,b,s); break;
        case 'settings': settingsPage(body, b); break;
        case 'edit': editor(body, s); break;
        case 'manual': manual(body, s); break;
        case 'clock': clockPage(body, s); break;
        case 'zone': zonePage(body); break;
    }
}
function mount() {
    const sel = document.querySelector('#persona-management-dropdown');
    if (sel) {
        let opt = sel.querySelector('#yue-bind');
        if (!opt) {
            opt = new Option('', KEY);
            opt.id = 'yue-bind';
            sel.append(opt);
            sel.addEventListener('change', () => {
                if (sel.value !== KEY) return;
                sel.selectedIndex = 0;
                if (!user_avatar) return tell('先选择一个人设。');
                go('bind', uid());
            }, true);
        }
        opt.textContent = '月笺 · 种族与性别（' + species() + '）';
    }
    for (const [selector, id] of [['#extensionsMenu', 'yue-wand'], ['#extensions_settings2', 'yue-settings']]) {
        const box = document.querySelector(selector);
        if (!box || box.querySelector('#' + id)) continue;
        const button = btn(' 月笺 · 剧情记录', () => go('home', uid()), id === 'yue-wand' ? 'list-group-item flex-container flexGap5' : 'menu_button menu_button_icon');
        button.id = id;
        button.prepend(el('i', 'fa-solid fa-moon'));
        box.append(button);
    }
}
const positionHandle = installHandle();
const on = (key, fn) => {
    const event = ctx().eventTypes[key];
    if (event) ctx().eventSource.on(event, fn);
};
on('APP_READY', reset);
on('SETTINGS_UPDATED', () => {
    if (!pendingSave) return;
    clearTimeout(pendingSave);
    pendingSave = null;
    notice = getApi() ? '独立接口已保存到酒馆。' : '酒馆里的独立接口已清除。';
    tell(notice, 'success');
});
on('PERSONA_CHANGED', reset);
on('PERSONA_RENAMED', reset);
on('PERSONA_DELETED', ({ avatarId }) => { delete prefs().species['u:' + avatarId]; delete prefs().profiles?.['u:' + avatarId]; delete prefs().bodies?.['u:' + avatarId]; ctx().saveSettingsDebounced(); mount(); });
on('CHAT_CHANGED', reset);
on('GENERATION_AFTER_COMMANDS', inject);
on('CHAT_RENAMED', ({oldFileName, newFileName}) => {
    const b = ctx().chatMetadata[KEY];
    if (!b || !owner()) return;
    const [a, file] = JSON.parse(owner());
    if (file + '.jsonl' === newFileName && b.owner === JSON.stringify([a, oldFileName.replace(/\.jsonl$/, '')])) {
        b.owner = owner(); persist(); reset();
    }
});
for (const ev of ['MESSAGE_DELETED', 'MESSAGE_EDITED', 'MESSAGE_SWIPE_DELETED', 'MESSAGE_UPDATED']) on(ev, () => {
    reconcile(); inject(); redraw(); refreshBars();
});
for (const ev of ['MESSAGE_RECEIVED', 'MESSAGE_SWIPED']) on(ev, (i, type) => {
    refreshBars();
    if (type === 'first_message' || !book()) return;
    reconcile(); inject(); redraw(); refreshBars();
    if (automatic() && getApi() && contentOf(ctx().chat[i])) queue(Number(i));
});
for (const ev of ['CHARACTER_MESSAGE_RENDERED','USER_MESSAGE_RENDERED','MORE_MESSAGES_LOADED','GENERATION_ENDED']) on(ev, refreshBars);
mount();
inject();
refreshBars();
