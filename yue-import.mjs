import { defaults, phase, profileChanges } from './yue-engine.mjs';

const digits = '零一二三四五六七八九';
const clean = s => s.normalize('NFKC').trim();
export function profiles(text) {
    if (text.length > 150000) throw Error('请分批粘贴，每次不超过 15 万字。');
    const items = [];
    for (const m of text.matchAll(/<status_profile\b([^>]*)>([\s\S]*?)<\/status_profile\s*>/gi)) {
        if (/<status_profile\b/i.test(m[2])) throw Error('状态栏嵌套或缺少结束标签。');
        const name = m[1].match(/(?:^|\s)name\s*=\s*["'“]([^"'”]+)["'”]/i)?.[1].trim();
        if (!name || name.length>40 || /[<>\r\n]/.test(name)) throw Error('请检查 status_profile 的 name，姓名限 40 字。');
        const fields = {};
        for (const line of m[2].split(/\r?\n/)) {
            const pair = line.match(/^\s*(进度描述|次要描述|计算说明|数据项[一二三四五六七八九1-9]|状态条[一二三123])\s*[:：]\s*(.*)$/);
            if (!pair) continue;
            let [,key,value] = pair;
            const n = Number(key.at(-1)) || digits.indexOf(key.at(-1));
            if (n>0) {
                const parts = value.split(/[|｜]/);
                const row = key.startsWith('状态条');
                key = (row?'row':'d')+n;
                value = parts.slice(Math.min(parts.length-1,row?2:1)).join(' | ');
            }
            if (value.trim() && value.trim()!=='未加载') fields[key] = value.trim();
        }
        if (m[0].length>20000) throw Error('单份状态栏最多 2 万字。');
        items.push({name,fields,raw:m[0]});
    }
    if (!items.length || items.length!==(text.match(/<status_profile\b/gi)||[]).length)
        throw Error('请粘贴完整的 <status_profile name="…"> 到 </status_profile>。');
    return items;
}

function number(value,label,min,max,pattern) {
    const m = clean(value).match(pattern);
    const n = m ? Number(m[1]) : NaN;
    if (!Number.isFinite(n) || n<min || n>max) throw Error(label+' 无法识别或超出范围（'+min+'–'+max+'）。');
    return n;
}
function storyDate(minor) {
    const m = clean(minor||'').match(/(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})\b/);
    if (!m) return '';
    const iso = [m[1],m[2].padStart(2,'0'),m[3].padStart(2,'0')].join('-');
    return Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().startsWith(iso) ? iso : '';
}
export function planImport(item, existing, state) {
    const {name,fields:f,raw} = item, p = existing || defaults();
    const progress = clean(f.进度描述 || '');
    const day = progress.match(/(?:Day\s*|第\s*)(\d+)\s*\/\s*(\d+)(?![\d.])/i);
    const week = progress.match(/孕\s*(\d+)\s*周(?:\s*\+?\s*(\d+)\s*天)?/);
    const days = progress.match(/孕(?:期)?\s*第?\s*(\d+)\s*天/);
    const date = storyDate(f.次要描述);
    const patch = { originalPanel:raw, cycle:true };
    const notes = [];
    if (!existing) patch.name = name;
    if (week || days) {
        const d = week ? Number(week[1])*7 + Number(week[2]||0) : Number(days[1]);
        if (day || d<1 || d>9999 || Number(week?.[2])>6) throw Error('请检查孕周和天数。');
        Object.assign(patch,{pregnancy:d,risk:0,last:''});
        if (p.pregnancy===null) patch.candidates=[];
        if (f.d4) patch.parent = /^(无|未知|待确认|不适用)$/.test(f.d4) ? '' : f.d4.slice(0,40);
        if (f.d5) patch.d5=f.d5;
        const count = f.d6?.match(/^(单|双|三|四|五|\d+)\s*胎/);
        if (count && !p.babies.length) {
            const n = ({单:1,双:2})[count[1]] || Number(count[1]) || digits.indexOf(count[1]);
            if (n>=1 && n<=20) {
                patch.babies=Array.from({length:n},()=>({}));
                patch.litterType=count[0];
            }
        }
        notes.push('孕期第 '+d+' 天 · 另一方 '+((patch.parent ?? p.parent) || '待确认'));
    } else if (day) {
        const d=Number(day[1]), length=Number(day[2]);
        if (length<7 || length>730 || d<1 || d>length) throw Error('周期长度限 7–730 天，周期日不能超出周期。');
        let ovulation = length===p.length ? p.ovulation : Math.floor(length/2);
        if (/排卵期|排卵窗口/.test(progress) && Math.abs(ovulation-d)>1) ovulation=d;
        ovulation=Math.max(3,Math.min(length-2,ovulation));
        const duration=Math.min(p.duration,ovulation-2);
        Object.assign(patch,{day:d,length,ovulation,duration,pregnancy:null});
        const stage=phase({...p,...patch});
        const expected = progress.match(/卵泡期|黄体期|排卵期|排卵窗口|经期/)?.[0].replace('排卵期','排卵窗口');
        if (expected && stage!==expected) throw Error('原版阶段与月笺的周期设置不符，请先核对经期长度和排卵日。');
        notes.push(stage+' · 第 '+d+' / '+length+' 天 · 排卵日 '+ovulation+' · 经期 '+duration+' 天');
        if (p.pregnancy!==null) {
            patch.parent='';
            notes.push('将结束现有孕期并清除本胎资料。');
        }
        if (p.pregnancy!==null || d<p.day || stage==='黄体期') Object.assign(patch,{risk:0,candidates:[],last:''});
        for (const [k,label] of [['d1','阶段基础率'],['d2','累计受孕率']]) {
            if (!f[k] || /^(无|不适用|未判定)$/.test(f[k])) continue;
            const n=number(f[k],label,0,100,/^(\d+(?:\.\d+)?)\s*%/);
            if (k==='d1') {
                const i=['经期','卵泡期','排卵窗口','黄体期'].indexOf(stage);
                patch.rates=[...p.rates];
                patch.rates[i]=n;
            } else {
                patch.risk=n;
                if (!n) patch.candidates=[];
            }
            notes.push(label+' '+n+'%');
        }
    } else throw Error('没有识别到周期日或孕周，请检查「进度描述」。');
    if (f.d3 && !/^(无|不适用)$/.test(f.d3)) {
        patch.quality=number(f.d3,'体质系数',0,100,/^[x×*]?\s*(\d+(?:\.\d+)?)(?:\s*倍)?(?:$|\s|\()/i);
        notes.push('体质系数 ×'+patch.quality);
    }
    if (f.d8 && !/^(无|不适用)$/.test(f.d8)) {
        patch.births=number(f.d8,'生产次数',0,9999,/^(\d+)\s*(?:次|$)/);
        notes.push('生产 '+patch.births+' 次');
    }
    for (const [k,v] of Object.entries({minor:f.次要描述,d7:f.d7,row1:f.row1,row2:f.row2}))
        if (v) patch[k]=v==='无'?'':v;
    if (f.row3 && f.row3!=='无' && !p.recent.some(x=>x.text===f.row3 && x.day===state.elapsed))
        patch.recent=[...p.recent,{day:state.elapsed,when:date || state.date || '第 '+state.elapsed+' 天',text:f.row3}];
    if (f.d9) {
        const zones=[...p.zones];
        for (const part of f.d9.split(/[·、;；|｜]/)) {
            const m=part.trim().match(/^(.{1,30}?)\s*[:：]?\s*([1-5])\s*(?:级|\/5)(.*)$/);
            if (!m) continue;
            const area=m[1].trim(), idx=zones.findIndex(z=>z.area===area);
            const zone={area,level:+m[2],note:m[3].trim()||zones[idx]?.note||'',when:date||state.date||''};
            if (idx<0) zones.push(zone); else zones[idx]=zone;
        }
        patch.zones=zones;
    }
    const changes=profileChanges(existing,patch);
    // Keep imports distinguishable from manually starting a new pregnancy on replay.
    if (changes.pregnancy) changes.originalPanel=raw;
    return {date,notes,patch:changes};
}

// Only request the user's local files, never embed or redistribute upstream artwork.
export function layers(p,choice='auto') {
    const base=['vagina_empty'];
    if (choice==='auto') {
        if (p.pregnancy!==null) choice='pregnant_'+Math.min(5,Math.ceil(p.pregnancy*5/p.due));
        else {
            const egg=phase(p)==='排卵窗口', sperm=p.cycle && p.risk>0;
            choice=egg && sperm?'sperm_egg':egg?'egg':sperm?'sperm':'empty';
        }
    }
    if (choice.startsWith('pregnant_')) return [...base,choice];
    return [...base,'womb_empty',...(choice==='empty'?[]:[choice])];
}
