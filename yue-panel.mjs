// Bodycord 2.8 floor fields, backed by this chat's event log.
// Nothing from this view is copied to the story model.
export const panelLabels = {
    title:'状态标题', progress:'进度描述', minor:'次要描述', calc:'计算说明',
    d1:'阶段基础率', d2:'累计受孕率', d3:'卵子质量', d4:'致孕方',
    d5:'意识状态', d6:'胎儿状态', d7:'泌乳状态', d8:'生产次数', d9:'敏感带',
    zonesDelta:'敏感带更新', row1:'生理状态', row2:'身体状况', row3:'近期性行为',
};
export const bodyKeys = ['minor','d5','d7','row1','row2','row3','periodNote'];
export const panelRule = '本楼有明确变化才在 events 加 {"type":"body","id":"P0"}，按需加短文本字段 minor 补充、row1 生理反应、row2 身体状况和痕迹、row3 本次性行为的对象与防护、d5 本人和另一方是否知情、d7 泌乳、periodNote 经期表现和原因。仅记事实，恢复填“无”，不猜受孕。明确胎儿资料可加 babies 数组，每项用 n 从1编号，按需填 species、sex、parent（确知的真实姓名）、dom 显性、rec 隐性、talent 天赋。';
export function recordBody(e, clean) {
    const patch = {};
    for (const k of bodyKeys) {
        if (typeof e[k] === 'string' && e[k].trim()) patch[k] = clean(e[k],120);
    }
    const babies = [];
    if (Array.isArray(e.babies)) for (const kid of e.babies.slice(0,20)) {
        if (!Number.isInteger(kid?.n) || kid.n<1 || kid.n>20) continue;
        const data = {};
        for (const key of ['species','sex','parent','dom','rec','talent'])
            if (typeof kid[key] === 'string' && kid[key].trim()) data[key] = clean(kid[key],60);
        if (Object.keys(data).length) babies.push({ n:kid.n,...data });
    }
    return {patch,babies};
}
export function recent(p,s,text,fromRisk=false) {
    const day = s.elapsed, when = s.date || '第 ' + day + ' 天';
    const prior = p.recent || [], turn=s.log.length;
    if (fromRisk && prior.some(x=>x.turn===turn && x.day===day && !x.fromRisk)) return;
    p.recent = prior.filter(x=>fromRisk || !x.fromRisk || x.day!==day || x.turn!==turn);
    if (text !== '无') p.recent.push({turn,day,when,text,fromRisk});
}
export function bodyUpdate(p,s,e) {
    for (const [k,value] of Object.entries(e.patch)) {
        if (k==='row3') { recent(p,s,value); continue; }
        if (k==='d5' && p.pregnancy===null) continue;
        if (bodyKeys.includes(k)) p[k] = value==='无' ? '' : value;
    }
    if (p.pregnancy===null || !e.babies?.length) return;
    p.babies = [...(p.babies || [])];
    for (const {n,...detail} of e.babies) {
        if (n>p.babies.length+1) continue;
        p.babies[n-1] = {...p.babies[n-1],...detail};
    }
}
export function clearPregnancy(p) {
    Object.assign(p,{babies:[],implantDay:0,d5:'',litterType:''});
}
// Store one seed with the time event. Reopening a floor never draws new values.
// Default roll thresholds match Bodycord 2.8. A saved pregnancy stays untouched.
export function pregnancyPlan(p,seed) {
    if (!seed) return;
    let x = seed >>> 0;
    const roll = (n=100) => {
        x ^= x<<13; x ^= x>>>17; x ^= x<<5;
        return Math.floor((x>>>0)/4294967296*n)+1;
    };
    const [lo,hi] = p.implantRange || [6,10];
    p.implantDay = lo + roll(hi-lo+1) - 1;
    const d = roll();
    const count = p.litter?.find(t=>d>=t[0] && d<=t[1])?.[2] ?? (d<=78?1:d<=94?2:d<=98?3:4);
    const same = count>1 && roll()<=33 ? count : count>2 && roll()<=5 ? 2 : 0;
    p.litterType = count===1 ? '单胎' : count+' 胎 · '+(same===count?'同卵':same?'混合':'异卵');
    const sex = () => roll()<=50 ? '男' : '女';
    const first = sex();
    p.babies = Array.from({length:count},(_,i)=>({sex:i===0 || i<same ? first : sex(),group:i<same?'同卵组 1':''}));
}
export function babyLine(k,i,p) {
    return ['子'+(i+1), k.group, k.species || '种族待定', k.sex || '性别待定',
        '致孕方 '+(k.parent || p.parent || '待确认'), k.dom && '显性 '+k.dom,
        k.rec && '隐性 '+k.rec, k.talent && '天赋 '+k.talent].filter(Boolean).join(' · ');
}
function periodInfo(p) {
    const flow = ['中','多','中','少'][p.day-1] || '点滴';
    const traits = flow==='多'?'鲜红 · 黏稠':flow==='中'?'暗红 · 黏稠':flow==='少'?'暗红 · 稀薄':'褐色 · 稀薄';
    return ['经期第 '+p.day+' / '+p.duration+' 天','常态参考 · 流量'+flow+' · '+traits+' · 痛经'+(p.day===1?'轻':'无'),p.periodNote].filter(Boolean).join('\n');
}
export function floorFields(p,id,row,phase,rate) {
    const preg = p.pregnancy!==null, cycle = p.cycle && !preg;
    const active = cycle && p.day<=p.ovulation+1;
    const ratio = p.pregnancy/p.due;
    const stage = ratio<=.3 ? '孕早期' : ratio<.7 ? '孕中期' : '孕晚期';
    const progress = preg ? p.pregnancy : p.day, total = preg ? p.due : p.length;
    const fields = {
        title: preg?'孕期健康监测':cycle?'生理周期监测':'身体状态',
        progress: preg ? stage+' · '+Math.floor(progress/7)+' 周 '+progress%7+' 天 · '+progress+' / '+total+' 天'
            : cycle ? phase+' · 第 '+progress+' / '+total+' 天' : '',
        minor: [preg ? (progress>=total?'已到预产期':'距预产期 '+(total-progress)+' 天')
            : cycle?'预计下次经期还有 '+(total-progress+1)+' 天':'',p.minor].filter(Boolean).join(' · '),
    };
    if (cycle || preg) {
        const math = active ? '每次增加 '+rate+'% · 距本周期判定 '+(p.ovulation+2-p.day)+' 天' : '';
        const changes = row.events.filter(e=>e.id===id && e.type==='risk').reduce((n,e)=>n+e.count,0);
        fields.calc = [p.last || (preg?'已登记孕期':active?'本周期尚未判定':'本周期已结束判定'),math,changes && '本楼相关记录 '+changes+' 次',
            preg && p.implantDay && ('预计着床间隔 '+p.implantDay+' 天')].filter(Boolean).join('\n');
        if (cycle) {
            fields.d1 = p.rates[['经期','卵泡期','排卵窗口','黄体期'].indexOf(phase)]+'%';
            fields.d2 = p.risk+'%';
        }
        fields.d3 = '× '+(p.quality ?? 1);
        fields.d8 = (p.births || 0)+' 次';
        if (phase==='经期') fields.period = periodInfo(p);
    }
    if (cycle && p.candidates.length) fields.d4='候选 · '+p.candidates.join('、');
    if (preg) {
        fields.d4 = p.parent || (p.candidates.length?'待确认 · 候选 '+p.candidates.join('、'):'待确认');
        fields.d5 = p.d5 || '知情情况未记录';
        fields.d6 = p.babies?.length ? [p.litterType || p.babies.length+' 胎',...p.babies.map((k,i)=>babyLine(k,i,p))].join('\n') : '尚无胎儿资料';
    }
    fields.d7 = p.d7;
    fields.d9 = p.zones.map(z=>[z.area+' · '+z.level+'/5',z.note,z.when].filter(Boolean).join(' · ')).join('\n');
    fields.zonesDelta = row.events.filter(e=>e.id===id && e.type==='zone').map(e=>e.area+' · '+(e.level===undefined?'本楼等级 '+(p.zones.find(z=>z.area===e.area)?.level||0)+'/5':e.level?'调整至 '+e.level+'/5':'移除')).join('\n');
    fields.row1 = p.row1 || (cycle?phase:preg?stage:'');
    fields.row2 = p.row2;
    fields.row3 = p.recent?.map(x=>x.when+' · '+x.text).join('\n');
    return {fields,meter:cycle || preg ? [progress,total] : null};
}
