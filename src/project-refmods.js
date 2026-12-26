// RefMods of the open project. The library holds the characters of every story ever made; a project shows only its own.
//   projectRefmods = [slug, ...]   null = an older project without a choice: everything is shown
const editor = () => window.zaudeEditor || null;
let all = false; // the user looks at the whole library for a moment

export const ownList = () => { const e = editor(); const s = e && e.store.get(); return s && s.projectFolder && Array.isArray(s.projectRefmods) ? s.projectRefmods : null; };
export const showsAll = () => all || !ownList();
export const showAll = (on) => { all = on; };
export const isOwn = (slug) => Boolean(ownList() && ownList().includes(slug));

// The entries this project shows (pickers); with { whole: true } the library itself.
export const pickFrom = (entries) => { const own = ownList(); return own && !all ? entries.filter((m) => own.includes(m.slug)) : entries; };

export function setOwn(slug, on) {
  const e = editor(); if (!e || !e.store.get().projectFolder) return false;
  const list = (ownList() || []).filter((x) => x !== slug);
  e.store.set({ projectRefmods: on ? [...list, slug] : list }); e.actions.scheduleSave(); return true;
}

export async function refmodsList(api, dir) {
  const res = await api.refmodsList(dir);
  return res && res.ok ? { ...res, refmods: pickFrom(res.refmods || []) } : res;
}

// Changes when another project is opened or its choice changes: lists that were read before are out of date then.
export const listKey = () => { const e = editor(); return JSON.stringify([e ? e.store.get().projectFolder : null, ownList(), all]); };
