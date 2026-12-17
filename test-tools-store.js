'use strict';
// What the tools keep in the browser (js/tools-store.js): IndexedDB for the
// large records, localStorage for the small settings, and a session that is
// simply not remembered when the browser refuses either.
const assert = require('assert');
const path = require('path');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

function fakeIndexedDB(behaviour = {}) {
    const dbs = new Map();
    return {
        open(name) {
            const request = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
            queueMicrotask(() => {
                if (behaviour.failOpen) {
                    request.error = new Error('refused');
                    if (request.onerror) request.onerror();
                    return;
                }
                let db = dbs.get(name);
                if (!db) {
                    const stores = new Map();
                    db = {
                        objectStoreNames: { contains: (n) => stores.has(n) },
                        createObjectStore(n) { stores.set(n, new Map()); return {}; },
                        transaction(storeName) {
                            if (behaviour.failTransaction) throw new Error('no transaction');
                            const data = stores.get(storeName);
                            const tx = { oncomplete: null, onerror: null, onabort: null };
                            const make = (work) => {
                                const r = { result: undefined, error: null };
                                queueMicrotask(() => { try { r.result = work(); } catch (error) { r.error = error; } });
                                return r;
                            };
                            tx.objectStore = () => ({
                                get: (key) => make(() => data.get(key)),
                                put: (value, key) => make(() => { data.set(key, value); return key; }),
                                delete: (key) => make(() => { data.delete(key); }),
                                getAllKeys: () => make(() => [...data.keys()].sort())
                            });
                            queueMicrotask(() => queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); }));
                            return tx;
                        }
                    };
                    dbs.set(name, db);
                    request.result = db; // the upgrade handler sees the new database
                    if (request.onupgradeneeded) request.onupgradeneeded();
                }
                request.result = db;
                if (request.onsuccess) request.onsuccess();
            });
            return request;
        }
    };
}
function fakeLocalStorage(broken) {
    const data = new Map();
    return {
        getItem(key) { if (broken) throw new Error('denied'); return data.has(key) ? data.get(key) : null; },
        setItem(key, value) { if (broken) throw new Error('quota'); data.set(key, String(value)); },
        removeItem(key) { if (broken) throw new Error('denied'); data.delete(key); },
        _data: data
    };
}
function define(name, value) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
/** A fresh copy of the module over the given browser stand-ins (a stand-in
 *  given as `undefined` stands for a browser that has none). */
function load(options = {}) {
    define('indexedDB', 'idb' in options ? options.idb : fakeIndexedDB());
    define('localStorage', 'ls' in options ? options.ls : fakeLocalStorage());
    globalThis.window = globalThis;
    delete require.cache[require.resolve('./js/tools-store.js')];
    return require(path.join(__dirname, 'js/tools-store.js'));
}

test('keeps and returns records', async () => {
    const S = load();
    assert.strictEqual(await S.get('missing'), undefined);
    assert.strictEqual(await S.set('drawing.layer.a', { id: 'a', features: [{ n: 1 }] }), true);
    assert.deepStrictEqual(await S.get('drawing.layer.a'), { id: 'a', features: [{ n: 1 }] });
    assert.strictEqual(await S.set('drawing.layer.b', [1, 2, 3]), true);
    assert.deepStrictEqual(await S.get('drawing.layer.b'), [1, 2, 3]);
    assert.strictEqual(await S.set('drawing.layer.a', { id: 'a', features: [] }), true, 'a key can be written again');
    assert.deepStrictEqual(await S.get('drawing.layer.a'), { id: 'a', features: [] });
});

test('lists keys by prefix and removes records', async () => {
    const S = load();
    await S.set('drawing.layer.b', 1);
    await S.set('drawing.layer.a', 2);
    await S.set('video.1', 3);
    assert.deepStrictEqual(await S.keys('drawing.layer.'), ['drawing.layer.a', 'drawing.layer.b']);
    assert.deepStrictEqual(await S.keys(''), ['drawing.layer.a', 'drawing.layer.b', 'video.1']);
    assert.deepStrictEqual(await S.keys('nothing.'), []);
    assert.strictEqual(await S.remove('drawing.layer.a'), true);
    assert.deepStrictEqual(await S.keys('drawing.layer.'), ['drawing.layer.b']);
    assert.strictEqual(await S.remove('drawing.layer.a'), true, 'removing what is not there is not a failure');
    assert.strictEqual(await S.get('drawing.layer.a'), undefined);
});

test('the two stores do not see each other', async () => {
    const S = load();
    await S.set('x', { from: 'indexeddb' });
    assert.strictEqual(S.prefs.get('x', 'fallback'), 'fallback');
    S.prefs.set('x', { from: 'localstorage' });
    assert.deepStrictEqual(await S.get('x'), { from: 'indexeddb' });
    assert.deepStrictEqual(S.prefs.get('x'), { from: 'localstorage' });
});

test('settings are namespaced, typed and removable', async () => {
    const S = load();
    const ls = globalThis.localStorage;
    assert.strictEqual(S.prefs.get('drawing.visible', true), true, 'the fallback when nothing is kept');
    assert.strictEqual(S.prefs.set('drawing.visible', false), true);
    assert.strictEqual(S.prefs.get('drawing.visible', true), false);
    assert.strictEqual(S.prefs.set('drawing.layers', [{ id: 'a' }]), true);
    assert.deepStrictEqual(S.prefs.get('drawing.layers'), [{ id: 'a' }]);
    assert.strictEqual(S.prefs.set('drawing.opacity', 0.5), true);
    assert.strictEqual(S.prefs.get('drawing.opacity'), 0.5);
    assert.ok([...ls._data.keys()].every((key) => key.startsWith('dl.tools.')), 'every key carries the tools prefix');
    assert.strictEqual(ls._data.get('dl.tools.drawing.visible'), 'false');
    S.prefs.remove('drawing.visible');
    assert.strictEqual(S.prefs.get('drawing.visible', true), true);
    assert.deepStrictEqual(S.prefs.get('drawing.layers'), [{ id: 'a' }], 'the other settings are untouched');
});

test('a setting that is not JSON falls back instead of throwing', async () => {
    const S = load();
    globalThis.localStorage.setItem('dl.tools.drawing.layers', '{not json');
    assert.deepStrictEqual(S.prefs.get('drawing.layers', []), []);
});

test('a browser without IndexedDB: nothing is kept, nothing throws', async () => {
    const S = load({ idb: undefined });
    assert.strictEqual(await S.set('a', 1), false);
    assert.strictEqual(await S.get('a'), undefined);
    assert.strictEqual(await S.remove('a'), false);
    assert.deepStrictEqual(await S.keys('a'), []);
});

test('IndexedDB that refuses to open, or to start a transaction', async () => {
    const refusing = load({ idb: fakeIndexedDB({ failOpen: true }) });
    assert.strictEqual(await refusing.set('a', 1), false);
    assert.strictEqual(await refusing.get('a'), undefined);
    assert.deepStrictEqual(await refusing.keys(''), []);
    const failing = load({ idb: fakeIndexedDB({ failTransaction: true }) });
    assert.strictEqual(await failing.set('a', 1), false);
    assert.strictEqual(await failing.get('a'), undefined);
    assert.strictEqual(await failing.remove('a'), false);
    assert.deepStrictEqual(await failing.keys(''), []);
});

test('a browser without localStorage: the settings are not kept, nothing throws', async () => {
    const S = load({ ls: fakeLocalStorage(true) });
    assert.strictEqual(S.prefs.set('a', 1), false);
    assert.strictEqual(S.prefs.get('a', 'fallback'), 'fallback');
    S.prefs.remove('a');
});

test('a refused database is tried again on the next call', async () => {
    const base = fakeIndexedDB();
    let left = 1;
    const idb = {
        open(name, version) {
            if (left > 0) {
                left--;
                const request = { result: undefined, error: new Error('refused'), onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
                queueMicrotask(() => { if (request.onerror) request.onerror(); });
                return request;
            }
            return base.open(name, version);
        }
    };
    const S = load({ idb });
    assert.strictEqual(await S.set('a', 1), false);
    assert.strictEqual(await S.set('a', 1), true, 'the second call opens the database');
    assert.strictEqual(await S.get('a'), 1);
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try {
            await fn();
            console.log('  ok  ' + name);
        } catch (error) {
            failed++;
            console.log('FAIL  ' + name + '\n      ' + (error && error.stack ? error.stack.split('\n').slice(0, 4).join('\n      ') : error));
        }
    }
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
