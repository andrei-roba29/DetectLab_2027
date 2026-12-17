/* ==========================================================================
 * DetectLab Tools — what the tools keep in the browser.
 *
 *   window.DetectLabToolsStore
 *     get(key) / set(key, value) / remove(key) / keys(prefix)   IndexedDB
 *     prefs.get(key, fallback) / prefs.set(key, value) / prefs.remove(key)
 *                                                                localStorage
 *
 * IndexedDB holds what can be large (the Drawing tool's features, one record
 * per layer); localStorage holds the small settings. Neither is required: a
 * browser that refuses them (private mode, a sandboxed frame) simply gets a
 * tools session that is not remembered.
 * ========================================================================== */
(function () {
    'use strict';
    const DB = 'detectlab-tools';
    const STORE = 'kv';
    const PREFIX = 'dl.tools.';
    let opening = null;

    function open() {
        if (opening) return opening;
        opening = new Promise((resolve, reject) => {
            if (typeof indexedDB === 'undefined' || !indexedDB) return reject(new Error('IndexedDB is not available'));
            let request;
            try { request = indexedDB.open(DB, 1); } catch (error) { return reject(error); }
            request.onupgradeneeded = () => {
                if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error || new Error('IndexedDB refused to open'));
            request.onblocked = () => reject(new Error('IndexedDB is blocked by another tab'));
        });
        opening.catch(() => { opening = null; });
        return opening;
    }
    function run(mode, work) {
        return open().then(
            (db) =>
                new Promise((resolve, reject) => {
                    let request;
                    let transaction;
                    try {
                        transaction = db.transaction(STORE, mode);
                        request = work(transaction.objectStore(STORE));
                    } catch (error) {
                        reject(error);
                        return;
                    }
                    transaction.oncomplete = () => resolve(request ? request.result : undefined);
                    transaction.onerror = () => reject(transaction.error || new Error('IndexedDB transaction failed'));
                    transaction.onabort = () => reject(transaction.error || new Error('IndexedDB transaction aborted'));
                })
        );
    }
    const store = {
        get(key) {
            return run('readonly', (kv) => kv.get(key)).catch(() => undefined);
        },
        set(key, value) {
            return run('readwrite', (kv) => kv.put(value, key)).then(
                () => true,
                () => false
            );
        },
        remove(key) {
            return run('readwrite', (kv) => kv.delete(key)).then(
                () => true,
                () => false
            );
        },
        keys(prefix) {
            return run('readonly', (kv) => kv.getAllKeys())
                .then((keys) => (Array.isArray(keys) ? keys : []).filter((key) => typeof key === 'string' && key.startsWith(prefix || '')))
                .catch(() => []);
        },
        prefs: {
            get(key, fallback) {
                try {
                    const raw = localStorage.getItem(PREFIX + key);
                    return raw === null ? fallback : JSON.parse(raw);
                } catch (e) {
                    return fallback;
                }
            },
            set(key, value) {
                try {
                    localStorage.setItem(PREFIX + key, JSON.stringify(value));
                    return true;
                } catch (e) {
                    return false;
                }
            },
            remove(key) {
                try {
                    localStorage.removeItem(PREFIX + key);
                } catch (e) { /* private browsing */ }
            }
        }
    };
    if (typeof window !== 'undefined') window.DetectLabToolsStore = store;
    if (typeof module === 'object' && module.exports) module.exports = store;
})();
