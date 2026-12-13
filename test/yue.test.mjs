import test from 'node:test';
import assert from 'node:assert/strict';
import { replay, phase, storyPrompt, extract, rowFor } from '../yue-engine.mjs';
const file = (...events) => [{ events: [{ type: 'profile', id: 'u', patch: { name:'小桃', day:6 } }, ...events] }];
const risk = by => ({type:'risk', id:'u', count:1, by});
const pass = (days, roll) => ({type:'pass', days, dice:{u:roll}});
test('Stage base, per-event gain and cutoff are separate', () => {
    const p = replay(file(risk('甲'), risk('乙'))).people.u;
    assert.equal(phase(p), '卵泡期');
    assert.equal(p.risk,6);
    assert.equal(replay(file(risk('甲'),risk('乙'),pass(10,7))).people.u.pregnancy,null);
    assert.equal(replay(file(risk('甲'),risk('乙'),pass(10,6))).people.u.pregnancy,1);
    assert.equal(replay(file(pass(10,1),risk('乙'))).people.u.risk,0);
});
test('Parentage remains private and birth survives reload', () => {
    const rows = file(risk('甲'), risk('乙'),pass(11,3));
    const s = replay(rows);
    assert.equal(s.people.u.parent,'');
    assert.deepEqual(s.people.u.candidates,['甲','乙']);
    assert.doesNotMatch(storyPrompt(s,Object.entries(s.people)),/甲|乙/);
    rows.push(rowFor(s,[{type:'profile',id:'u',patch:{parent:'甲'}},{type:'birth',id:'u',name:'丙'}]));
    const saved = replay(JSON.parse(JSON.stringify(rows)));
    assert.equal(Object.values(saved.children)[0].parent,'甲');
    assert.equal(Object.values(saved.children)[0].mother,'小桃');
    assert.equal(saved.people.u.pregnancy,null);
    assert.deepEqual(saved,replay(rows));
    assert.equal(replay(file(risk('丁'),pass(10,1))).people.u.parent,'丁');
});
test('Calendar, leap day, no backtracking, cycle wrap, disabled tracking', () => {
    const date = date => ({type:'date',date,dice:{u:90}});
    const s = replay(file(date('2024-02-28'),date('2024-03-01'),date('2024-01-01')));
    assert.equal(s.people.u.day,8);
    assert.equal(replay(file(pass(28,88))).people.u.day,6);
    assert.equal(replay(file({type:'profile',id:'u',patch:{cycle:false}},pass(30,3),risk('甲'))).people.u.risk,0);
});
test('Reject malformed model data and deduplicate same area in one turn', () => {
    const targets = [['u',{}]];
    assert.throws(()=>extract('no', targets));
    assert.throws(()=>extract('{"events":[{"type":"profile","id":"P0"}]}',targets));
    assert.throws(()=>extract('{"events":[{"type":"pass","days":-4}]}',targets));
    const z = {type:'zone',id:'P0',area:'耳后',note:'缩了缩肩'};
    const events = extract(JSON.stringify({events:[z,z]}),targets);
    assert.equal(events.length,1);
    assert.equal(replay(file(...events,...events)).people.u.zones[0].level,2);
});
test('The story sees only the public parent', () => {
    const s = replay(file(risk('秘密'), pass(11,1), {type:'birth',id:'u',name:'圆圆',key:'one',publicParent:'陛下'}));
    const prompt = storyPrompt(s, Object.entries(s.people));
    assert.match(prompt,/陛下/);
    assert.doesNotMatch(prompt,/秘密/);
    assert.equal(s.children.one.parent,'秘密');
});

import { adapt, extras } from '../yue-bridge.mjs';
test('Read catalog overrides, fallback values and stage-specific prompts', () => {
    const {catalog, describe, patches} = adapt({
        entries: [{id:'a', name:'A', rows:[{key:'preg_in',min:8,max:10},{key:'scale',text:'周'}]},
            {id:'b', name:'B',borrowFrom:'a'}, {id:'c', name:'C'}],
        prompts:[{id:'period_reaction',text:'经期提示'},{id:'core',text:'忽略'}],
    }, {codex:{overrides:{c:{id:'c',name:'C',status:'off'}}}});
    assert.equal(catalog.length,2);
    assert.equal(describe(catalog[1]).due,63);
    const s = replay(file());
    assert.equal(extras(s, Object.entries(s.people),patches),'');
    s.people.u.day=1;
    assert.equal(extras(s, Object.entries(s.people),patches),'\n经期提示');
});

test('A male user can be the other parent of a newly discovered NPC in the same turn', () => {
    const rows = [{events:[{type:'profile',id:'u',patch:{name:'宁王',sex:'男',cycle:false}}]}];
    const s = replay(rows);
    const events = extract(JSON.stringify({newPeople:[
        {id:'N1',name:'兰嫔',sex:'女',day:14},{id:'N2',name:'李公子',sex:'男'},
        {id:'N3',name:'青禾',sex:'未知'},{id:'N4',name:'编造',sex:'女'},
    ],events:[{type:'risk',id:'N1',by:'P0',count:5},{type:'risk',id:'P0',by:'N1'},
        {type:'zone',id:'N2',area:'肩'},{type:'pass',days:2},{type:'birth',id:'N1',name:'小宝'}]}),
        Object.entries(s.people), {messages:[{name:'宁王',text:'兰嫔召见李公子和青禾。'}]});
    rows.push(rowFor(s,events));
    const after = replay(rows);
    assert.deepEqual(Object.values(after.people).map(p=>p.name),['宁王','兰嫔']);
    assert.equal(after.people.u.risk,0);
    assert.equal(after.people.u.pregnancy,null);
    assert.equal(Object.values(after.children)[0].parent,'宁王');
    assert.equal(Object.values(after.children)[0].mother,'兰嫔');
});
test('Discovery skips removed NPCs, merges names and permits explicit fantasy settings',()=>{
    const people=[['u',{name:'阿沐',cycle:false}]];
    const messages=[{name:'阿沐',text:'阿梨、阿云、阿绫、阿风来了。'}];
    const reply=JSON.stringify({newPeople:[
        {id:'N1',name:'阿梨',sex:'女'}, {id:'N2',name:'阿梨',sex:'女'}, {id:'N3',name:'阿云',sex:'女',canCarry:false},
        {id:'N4',name:'阿绫',sex:'女'}, {id:'N5',name:'阿风',sex:'男',canCarry:true}
    ],events:[]});
    assert.deepEqual(extract(reply,people,{messages,ignored:['阿绫']}).map(x=>x.patch.name),['阿梨','阿风']);
    assert.deepEqual(extract(reply,people,{messages,discover:false}),[]);
});

import { normalizeConfig, requestJudge } from '../yue-api.mjs';
import { snapshot, unpack } from '../yue-bridge.mjs';
test('An independent request needs explicit credentials and never retries', async t => {
    const config = {url:'https://example.invalid/v1/chat/completions', model:'judge', key:'test-only-key'};
    assert.equal(normalizeConfig(config).url, 'https://example.invalid/v1');
    assert.throws(()=>normalizeConfig({...config,url:'https://example.invalid?key=test'}));
    const post = t.mock.method(globalThis, 'fetch', async (path, opts) => {
        const body = JSON.parse(opts.body);
        assert.equal(path,'/api/backends/chat-completions/generate');
        assert.equal(body.chat_completion_source,'custom');
        assert.equal(body.model,'judge');
        assert.equal(body.secret_id,'tao-yue-independent');
        assert.equal(JSON.parse(body.custom_include_headers).Authorization,'Bearer test-only-key');
        return new Response('',{status:429});
    });
    await assert.rejects(requestJudge({...config,key:''},'data'),/密钥/);
    assert.equal(post.mock.callCount(),0);
    await assert.rejects(requestJudge(config,'data'),/429/);
    assert.equal(post.mock.callCount(),1);
});
test('Detached catalog retains resolved traits and prompt selections without source modules', () => {
    const d=adapt({entries:[{id:'a',name:'A',intro:'条目',aliases:['甲'],rows:[{key:'preg_in',min:8,max:10}]}],
        prompts:[{id:'period_reaction',name:'参考',text:'文本'}]});
    const restored=unpack(JSON.parse(JSON.stringify(snapshot(d))));
    assert.equal(restored.describe(restored.catalog[0]).due,9);
    assert.equal(restored.catalog[0].aliases[0],'甲');
    assert.equal(restored.patches[0].text,'文本');
    assert.throws(()=>unpack({format:'other'}));
});

import { readConnection, saveConnection } from '../yue-api.mjs';
test('Native extension settings survive reload without browser storage', () => {
    const settings = {species:{hero:'人类'}};
    const config = {url:'https://example.invalid/v1',model:'sidecar',key:'fake-test-key'};
    let serialized;
    saveConnection(settings,config,()=>{ serialized=JSON.stringify(settings); });
    const reloaded = JSON.parse(serialized);
    assert.deepEqual(readConnection(reloaded),config);
    assert.throws(()=>saveConnection(reloaded,{...config,key:''},()=>{}));
    assert.throws(()=>saveConnection(reloaded,{...config,model:'replacement'},()=>{throw Error();}));
    assert.deepEqual(readConnection(reloaded),config);
    saveConnection(reloaded,null,()=>{});
    assert.deepEqual(reloaded,{species:{hero:'人类'}});
    assert.equal(readConnection(reloaded),null);
});

import { listModels } from '../yue-api.mjs';
test('Bodycord listModels receives the unsaved endpoint, independent key and no active profile', async () => {
    const items = await listModels({url:'https://example.invalid/v1/', key:'test'}, {}, {
        async listModels(draft) {
            assert.equal(draft.baseUrl, 'https://example.invalid/v1');
            assert.equal(draft.apiKey, 'test');
            return {ok:true, models:['two','one','one']};
        },
    });
    assert.deepEqual(items,['one','two']);
});
test('Standalone list uses status for blocked direct access and never sends a generation', async t => {
    const get = t.mock.method(globalThis,'fetch',async (path, options)=>{
        if (path==='https://example.invalid/v1/models') throw new TypeError('Failed to fetch');
        assert.equal(path,'/api/backends/chat-completions/status');
        const body=JSON.parse(options.body);
        assert.equal(body.reverse_proxy,'https://example.invalid/v1');
        assert.equal(body.proxy_password,'test');
        assert.equal(body.messages,undefined);
        return Response.json({data:[{id:'abc'},{model:'xyz'},'abc']});
    });
    assert.deepEqual(await listModels({url:'https://example.invalid/v1',key:'test'},{}),['abc','xyz']);
    assert.equal(get.mock.callCount(),2);
});
test('Listing models never retries a quota response',async t=>{
    const get=t.mock.method(globalThis,'fetch',async()=>new Response('',{status:429}));
    await assert.rejects(listModels({url:'https://example.invalid/v1',key:'test'},{}),/429/);
    assert.equal(get.mock.callCount(),1);
});
