// Local, opt-in adapter. Only data modules of the installed extension are loaded.
// No remote source, API keys, chat archives or Bodycord initialization entry point.
let loaded;
export async function localData(settings) {
    if (!loaded) {
        try {
            const [catalog, prompts] = await Promise.all([
                import('../SillyTavern-Bodycord/src/codex-data.js'),
                import('../SillyTavern-Bodycord/src/modules.js'),
            ]);
            if (!catalog.BUILTIN_CODEX?.length || !prompts.MODULES?.length) throw Error();
            loaded = { entries: catalog.BUILTIN_CODEX, prompts: prompts.MODULES };
        } catch {
            throw Error('找不到本机 Bodycord 2.8 的图鉴或提示词。请保留默认安装目录 SillyTavern-Bodycord，可以停用它。');
        }
    }
    return adapt(loaded, settings);
}
export function adapt({ entries, prompts }, settings = {}) {
    const cfg = settings?.codex;
    const byId = new Map([...entries, ...(cfg?.custom || [])].map(e => [e.id, cfg?.overrides?.[e.id] || e]));
    const catalog = [...byId.values()].filter(e => e.name && e.status !== 'off');
    function describe(entry) {
        function row(key) {
            const seen = new Set();
            let x = entry;
            while (x && !seen.has(x.id)) {
                seen.add(x.id);
                const v = x.rows?.find(r => r.key === key);
                if (v && (v.text || v.num || v.min || v.max)) return v;
                x = byId.get(x.borrowFrom);
            }
        }
        const length = Number(row('cycle_len')?.num);
        const ovulation = Number(row('cycle_ovu')?.num);
        const range = row('preg_in');
        const scale = { 天:1, 周:7, 月:30 }[row('scale')?.text] || 1;
        const due = Math.round(((range?.min || range?.max) + (range?.max || range?.min)) * scale / 2);
        const data = { species: entry.name, traits: [entry.intro, entry.physio].filter(Boolean).join(' ').slice(0, 420) };
        if (length >= 7 && length <= 730 && Number.isInteger(length) && row('ovu_mode')?.text !== '交配后排卵') {
            data.length = length;
            data.ovulation = ovulation >= 3 && ovulation <= length - 2 ? ovulation : Math.floor(length / 2);
            data.duration = Math.min(5, data.ovulation - 2);
        }
        if (due >= 1 && due <= 2000) data.due = due;
        return data;
    }
    const allow = ['period_reaction', 'cognition', 'pregnancy_adapt', 'maternal_real', 'maternal_anime', 'reaction_ooc'];
    const patches = prompts.filter(m => allow.includes(m.id)).map(m => ({
        id: m.id, name: m.name, text: String(settings?.modules?.[m.id]?.text || m.text)
            .replace(/@@IF_BLEED:([^|@]+)\|[^@]+@@/g, '$1').trim(),
    })).filter(m => m.text && !m.text.includes('@@'));
    return { catalog, describe, patches };
}
export function extraParts(s, people, patches) {
    const out = [], used = new Set();
    for (const [, p] of people) {
        if (p.traits && !used.has(p.species)) {
            used.add(p.species);
            out.push('种族资料 · ' + p.species + '　' + p.traits);
        }
    }
    const user = people[0][1];
    for (const m of patches || []) {
        if (m.id === 'period_reaction' && !(user.cycle && user.pregnancy === null && user.day <= user.duration)) continue;
        if (!['reaction_ooc', 'period_reaction'].includes(m.id) && user.pregnancy === null) continue;
        out.push(m.text.replaceAll('{{user}}', () => user.name));
    }
    return out;
}
export function extras(s, people, patches) {
    return extraParts(s, people, patches).map(part => '\n' + part).join('');
}

// Store a detached snapshot in the current account's files directory, never in chat metadata.
export function snapshot(data) {
    const entries = data.catalog.map(e => ({
        name:e.name, aliases:e.aliases || [], ...data.describe(e),
        intro:e.intro || '', physio:e.physio || '', repro:e.repro || '', extra:e.extra || '',
    }));
    return { format:'yue-resources-v1', source:'Bodycord · soduiz', entries, patches:data.patches };
}
export function unpack(pack) {
    if (pack?.format !== 'yue-resources-v1' || !Array.isArray(pack.entries) || !pack.entries.length ||
        !Array.isArray(pack.patches) || !pack.patches.length ||
        !pack.entries.every(x => typeof x?.name === 'string' && x.species === x.name && Array.isArray(x.aliases) && x.aliases.every(v=>typeof v==='string')) ||
        !pack.patches.every(x => typeof x?.id === 'string' && typeof x?.name === 'string' && typeof x?.text === 'string'))
        throw Error('资料格式不正确，请使用月笺导出的 JSON。');
    return {
        catalog:pack.entries, patches:pack.patches,
        describe:({species, traits, length, ovulation, duration, due}) => ({
            species, traits: String(traits || '').slice(0,420),
            ...(Number.isInteger(length) && length>=7 && length<=730 && Number.isInteger(ovulation) &&
                ovulation>=3 && ovulation<=length-2 && duration>0 && duration<ovulation-1 ? {length,ovulation,duration} : {}),
            ...(Number.isInteger(due) && due>=1 && due<=2000 ? {due} : {}),
        }),
    };
}
function archiveUrl(path) {
    const url = new URL(path, location.origin);
    if (url.origin !== location.origin || !/\/files\/yue-[a-z0-9-]+\.txt$/i.test(url.pathname))
        throw Error('酒馆返回的文件位置异常。');
    return url.href;
}
export async function readArchive(path) {
    const r = await fetch(archiveUrl(path), { cache:'no-store', redirect:'error' });
    if (!r.ok) throw Error('无法读取月笺资料，请重新迁移或导入备份。');
    const pack = await r.json();
    unpack(pack);
    return pack;
}
export async function saveArchive(pack, headers, id) {
    unpack(pack);
    const text = JSON.stringify(pack);
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let i=0;i<bytes.length;i+=16384) binary += String.fromCharCode(...bytes.subarray(i,i+16384));
    const r = await fetch('/api/files/upload', {
        method:'POST', headers, body:JSON.stringify({name:'yue-' + id + '.txt', data:btoa(binary)}),
    });
    if (!r.ok) throw Error('资料保存失败，请先保留 Bodycord。');
    const {path} = await r.json();
    const verified = await readArchive(path);
    if (JSON.stringify(verified) !== text) throw Error('资料校验失败，请先保留 Bodycord。');
    return path;
}

// Only reuse an already enabled local extension. Loading a disabled extension's
// settings graph would run its initialization code and migrations.
export async function bodycordModelProvider() {
    const entry = new URL('../SillyTavern-Bodycord/index.js', import.meta.url);
    const enabled = [...document.scripts].some(script => {
        if (!script.src || script.type !== 'module') return false;
        const src = new URL(script.src);
        return src.origin === entry.origin && src.pathname === entry.pathname;
    });
    if (!enabled) return null;
    try {
        const api = await import('../SillyTavern-Bodycord/src/api.js');
        return typeof api.listModels === 'function' ? api : null;
    } catch { return null; }
}
