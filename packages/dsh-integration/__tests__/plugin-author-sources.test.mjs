import {expect,test} from 'bun:test';
import { missingAuthorSources } from "../image/plugins/author-info.mjs";
async function reader(){const module=await import('../image/plugins/author-sources.mjs').catch(()=>({}));expect(typeof module.readAuthorSources).toBe('function');return module.readAuthorSources;}
test('source discovery propagates identity and transport failures instead of classifying them as author remediation',async()=>{const read=await reader();for(const error of [{status:401},{status:403},{code:'operation-failed'}]){let calls=0;await expect(read([{id:'workspace/a'},{id:'workspace/b'}],async()=>{calls++;throw error;},new AbortController().signal)).rejects.toEqual(error);expect(calls).toBe(1);}});
test('independent classified source errors retain ownership and permit later basic checks',async()=>{const read=await reader();const result=await read([{id:'workspace/a'},{id:'workspace/b'}],async id=>{if(id.endsWith('/a'))throw {code:'missing-entry',location:'dist/host.mjs'};return {packageName:'b'};},new AbortController().signal);expect(result.sources['workspace/b'].packageName).toBe('b');expect(result.issues).toEqual([{scope:'source',projectId:'workspace/a',code:'missing-entry',location:'dist/host.mjs'}]);});

test("switching source ranges preserves selected components, while a failed re-read evicts only that source", async () => {
  const read = await reader(), signal = new AbortController().signal;
  const load = async id => ({ packageName: id, components: { items: [{ id: "entry" }] } });
  const a = await read([{ id: "workspace/a" }], load, signal);
  const b = await read([{ id: "workspace/b" }], load, signal, a.sources);
  const selected = { "workspace/a": ["entry"], "workspace/b": ["entry"] };
  expect(missingAuthorSources(selected, b.sources)).toEqual([]);
  const failed = await read([{ id: "workspace/b" }], async () => { throw { code: "missing-entry" }; }, signal, b.sources);
  expect(missingAuthorSources(selected, failed.sources)).toEqual([{ projectId: "workspace/b" }]);
  expect(b.sources["workspace/b"]).toBeDefined();
});
