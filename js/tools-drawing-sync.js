/* ==========================================================================
 * DetectLab Tools — per-user cloud copy of the drawings.
 *
 * The drawing engine (js/tools-drawing.js) already keeps its layers and
 * features in this browser between visits. This module adds the signed-in
 * user's own copy in Supabase (public.user_drawings, one row per user):
 * whatever is drawn — points, lines, polygons — follows the account
 * between devices. Last write wins, by the row's updated_at.
 *
 *   - The tools load lazily (first fold opened, or the pin button's
 *     Drawing window), so the module polls cheaply for the engine global
 *     and attaches the moment it appears; it never forces the tools to
 *     load.
 *   - On sign-in it fetches the user's row: a cloud copy newer than the
 *     marker this browser last synced at replaces the kept drawings
 *     (restoreSnapshot); with no cloud copy yet, the local drawings are
 *     pushed up as the seed.
 *   - Every later engine change is debounced and upserted.
 *   - Anonymous use changes nothing: the local copy alone carries on,
 *     exactly as before this module existed.
 *
 * Failures are swallowed (a warning in the console): sync must never be
 * able to break drawing.
 * ========================================================================== */
(function () {
    'use strict';

    const TABLE = 'user_drawings';
    const MARKER_PREFIX = 'dl-drawings-synced-at:';

    let installed = false;
    let user = null;
    let quiet = false;          // a restore is applying: do not echo it back up
    let lastJson = '';          // snapshot JSON last known to be in the cloud
    let remoteJson = '';        // the cloud copy as last read/pushed (for the guard below)
    let pushTimer = null;

    const engine = () => {
        const D = window.DetectLabToolsDrawing;
        return D && typeof D.snapshot === 'function' && typeof D.restoreSnapshot === 'function' &&
            typeof D.subscribe === 'function' ? D : null;
    };
    const client = () => window.supabaseClient || null;

    const markerKey = (uid) => MARKER_PREFIX + uid;
    const readMarker = (uid) => {
        try { return localStorage.getItem(markerKey(uid)) || ''; } catch (e) { return ''; }
    };
    const writeMarker = (uid, ts) => {
        try { localStorage.setItem(markerKey(uid), ts); } catch (e) { /* private mode */ }
    };
    const epoch = (ts) => {
        const t = Date.parse(ts || '');
        return Number.isFinite(t) ? t : 0;
    };
    const snapshotJson = () => {
        try { return JSON.stringify(engine().snapshot()); } catch (e) { return ''; }
    };
    const featureCount = (json) => {
        try {
            const snap = JSON.parse(json);
            return snap && Array.isArray(snap.features) ? snap.features.length : 0;
        } catch (e) { return 0; }
    };

    function schedulePush() {
        if (pushTimer) clearTimeout(pushTimer);
        pushTimer = setTimeout(push, 800);
    }

    async function push() {
        pushTimer = null;
        if (!user || quiet) return;
        const D = engine();
        const db = client();
        if (!D || !db) return;
        let snap;
        try { snap = D.snapshot(); } catch (e) { return; }
        const json = JSON.stringify(snap);
        if (json === lastJson) return;
        /* Never overwrite a cloud copy that holds drawings with a trivial
         * (one default layer, no features) snapshot: that shape is what a
         * fresh, untouched engine reports, and it must not erase work made
         * on another device. */
        if (!snap.features.length && snap.layers.length <= 1 && featureCount(remoteJson) > 0) return;
        const uid = user.id;
        try {
            const res = await db.from(TABLE)
                .upsert({ user_id: uid, drawings: snap, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
                .select('updated_at')
                .single();
            const saved = res && res.data && res.data.updated_at ? res.data.updated_at : new Date().toISOString();
            if (user && user.id === uid) {
                lastJson = json;
                remoteJson = json;
                writeMarker(uid, saved);
            }
        } catch (error) {
            console.warn('[Drawings] cloud save failed:', error);
        }
    }

    async function loadForUser(signedIn) {
        const D = engine();
        const db = client();
        if (!D || !db) return;
        try {
            const res = await db.from(TABLE)
                .select('drawings, updated_at')
                .eq('user_id', signedIn.id)
                .maybeSingle();
            const row = res && res.data;
            if (!row || !row.drawings) {
                /* First visit for this account: the local drawings become
                 * the cloud copy (push() keeps its trivial-snapshot guard,
                 * which cannot fire while remoteJson is empty). */
                remoteJson = '';
                lastJson = '';
                schedulePush();
                return;
            }
            remoteJson = JSON.stringify(row.drawings);
            const mine = readMarker(signedIn.id);
            if (epoch(row.updated_at) && epoch(row.updated_at) <= epoch(mine)) {
                lastJson = remoteJson;   // this browser already holds the cloud copy
                return;
            }
            quiet = true;
            try {
                await D.restoreSnapshot(row.drawings);
            } finally {
                quiet = false;
            }
            lastJson = snapshotJson();
            if (row.updated_at) writeMarker(signedIn.id, row.updated_at);
        } catch (error) {
            console.warn('[Drawings] cloud load failed:', error);
        }
    }

    function adopt(sessionUser) {
        if (!sessionUser) return;
        if (user && user.id === sessionUser.id) return;
        user = sessionUser;
        lastJson = '';
        remoteJson = '';
        loadForUser(sessionUser);
    }

    function install() {
        if (installed) return true;
        const D = engine();
        if (!D) return false;
        installed = true;
        D.subscribe(() => { if (!quiet && user) schedulePush(); });
        const db = client();
        if (db && db.auth) {
            if (typeof db.auth.getSession === 'function') {
                db.auth.getSession()
                    .then((res) => adopt(res && res.data && res.data.session ? res.data.session.user : null))
                    .catch(() => {});
            }
            if (typeof db.auth.onAuthStateChange === 'function') {
                db.auth.onAuthStateChange((event, session) => {
                    if (event === 'SIGNED_OUT') {
                        user = null;
                        lastJson = '';
                        remoteJson = '';
                        return;
                    }
                    adopt(session ? session.user : null);
                });
            }
        }
        return true;
    }

    /* The tools load lazily, on first use: watch for the engine global
     * (a cheap property check) and attach whenever it appears — through
     * the terrain sheet, the pin button's window, or anything else. */
    const poll = setInterval(() => {
        if (install()) clearInterval(poll);
    }, 500);

    window.DetectLabDrawingSync = {
        /** Diagnostics: is the engine here (and sync attached)? */
        ready: () => !!engine(),
        /** Diagnostics: the signed-in user this module syncs for, or null. */
        userId: () => (user ? user.id : null)
    };
})();
