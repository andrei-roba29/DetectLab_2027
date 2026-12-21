// Smoke test for the detection-switch persistence + 10h auto-OFF state machine
// in js/map-app.js.  Replicates the exact logic with stubbed
// localStorage / Date / _det / toggleDetection so we can fast-forward time.
// Run: node test-detect-persistence.js
//
// Since 2026-12-21 a cold start no longer restores the switch: every layer
// starts off when the site opens, and this switch is what turns the heritage
// layer, its radius circles and the live location on.  The persisted flag is
// cleared and the service worker is told instead.  A resume inside a visit
// (tab back in the foreground, bfcache, window focus) still re-asserts what
// the visitor switched on, and the 10h window still applies there.

'use strict';

const fs = require('fs');
const path = require('path');

// ── The shipped file really has the shape this replica assumes ──
const mapApp = fs.readFileSync(path.join(__dirname, 'js/map-app.js'), 'utf8');
const loadHandlers = mapApp.match(/window\.addEventListener\('load', function \(\) \{[^}]*\}\);/g) || [];
const detectLoad = loadHandlers.filter((h) => /_detColdStartOff|_detRestorePersistedState/.test(h));
if (detectLoad.length !== 1 || !/_detColdStartOff\(\);/.test(detectLoad[0]) ||
    /_detRestorePersistedState/.test(detectLoad[0])) {
    console.error('FAIL — the cold start (load) must call _detColdStartOff() and nothing else of the detection block');
    process.exit(1);
}

// ── Stubs ──
let store = {};
const localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
};

let NOW = Date.parse('2026-08-06T12:00:00Z');
function realNow() { return NOW; }
function advanceHours(h) { NOW += h * 60 * 60 * 1000; }

// Track toggleDetection calls and the live _det flag like the real code does.
let _det = { active: false };
let toggleCalls = [];
let uiSyncs = [];
let swMessages = [];
const worker = { postMessage: m => { swMessages.push(m); } };
const navigatorStub = { serviceWorker: { controller: worker, ready: Promise.resolve({ active: worker }) } };

function toggleDetection(on) {
    toggleCalls.push(on);
    _det.active = on;
    // exact storage behaviour copied from window.toggleDetection in map-app.js
    if (on) {
        localStorage.setItem('detection_enabled', 'true');
        if (!localStorage.getItem('detection_enabled_at')) {
            localStorage.setItem('detection_enabled_at', String(realNow()));
        }
    } else {
        localStorage.setItem('detection_enabled', 'false');
        localStorage.removeItem('detection_enabled_at');
    }
}

// ── Logic copied verbatim (adapted to stubs) from the block in map-app.js ──
const DETECT_MAX_AGE_MS = 10 * 60 * 60 * 1000; // 10 hours

function _syncDetectSwitchUI(on) { uiSyncs.push(on); }

function _detPersistedState() {
    try {
        return {
            on: localStorage.getItem('detection_enabled') === 'true',
            since: parseInt(localStorage.getItem('detection_enabled_at') || '0', 10) || 0
        };
    } catch (e) {
        return { on: false, since: 0 };
    }
}

function _detEnforceExpiry() {
    const st = _detPersistedState();
    if (!st.on) return false;
    const expired = !st.since || (realNow() - st.since) >= DETECT_MAX_AGE_MS;
    if (!expired) return true;
    try {
        localStorage.setItem('detection_enabled', 'false');
        localStorage.removeItem('detection_enabled_at');
    } catch (e) {}
    if (_det.active) {
        try { toggleDetection(false); } catch (e) {}
    }
    _syncDetectSwitchUI(false);
    return false;
}

function _detRestorePersistedState() {
    if (!_detEnforceExpiry()) return;
    if (_det.active) return;
    if (!_detPersistedState().on) return;
    _syncDetectSwitchUI(true);
    toggleDetection(true);
}

function _detColdStartOff() {
    try {
        localStorage.setItem('detection_enabled', 'false');
        localStorage.removeItem('detection_enabled_at');
    } catch (e) {}
    try {
        if ('serviceWorker' in navigatorStub) {
            var tellWorker = function (w) {
                if (w) w.postMessage({ type: 'SET_DETECTION', enabled: false });
            };
            tellWorker(navigatorStub.serviceWorker.controller);
            if (navigatorStub.serviceWorker.ready && navigatorStub.serviceWorker.ready.then) {
                navigatorStub.serviceWorker.ready.then(function (reg) {
                    tellWorker(reg && reg.active);
                }).catch(function () {});
            }
        }
    } catch (e) {}
    _syncDetectSwitchUI(false);
}

// ── Tiny test framework ──
let failures = 0;
function check(name, cond) {
    console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name);
    if (!cond) failures++;
}

(async function main() {
    // ── Scenario 1: turn ON → state + timestamp persisted ──
    store = {}; toggleCalls = []; uiSyncs = []; swMessages = []; _det = { active: false };
    toggleDetection(true);
    check('1. ON persists detection_enabled=true', store['detection_enabled'] === 'true');
    check('1. ON stores activation timestamp', store['detection_enabled_at'] === String(NOW));

    // ── Scenario 2: resume from background 3h later → switch stays ON, original timestamp kept ──
    advanceHours(3);
    _det = { active: false }; // the page was discarded in the background, the switch state is in storage
    const tsBefore = store['detection_enabled_at'];
    _detRestorePersistedState();
    check('2. resume turns detection back ON', _det.active === true && toggleCalls[toggleCalls.length - 1] === true);
    check('2. resume syncs switch UI ON', uiSyncs[uiSyncs.length - 1] === true);
    check('2. resume does NOT reset the 10h window', store['detection_enabled_at'] === tsBefore);

    // ── Scenario 3: resume at 9h59m → still ON ──
    advanceHours(6); advanceHours(0.983); // now ~9h59m elapsed since activation
    _det = { active: false };
    check('3. 9h59m elapsed → enforce keeps ON', _detEnforceExpiry() === true);
    _detRestorePersistedState();
    check('3. 9h59m elapsed → resume re-enables', _det.active === true);

    // ── Scenario 4: resume at exactly 10h → auto OFF, storage cleared, UI synced ──
    advanceHours(0.017); // now >10h elapsed
    _det = { active: true }; // switch was left ON in memory (app backgrounded)
    check('4. 10h elapsed → enforce returns false', _detEnforceExpiry() === false);
    check('4. 10h elapsed → detection stopped (toggleDetection(false))', _det.active === false && toggleCalls[toggleCalls.length - 1] === false);
    check('4. 10h elapsed → storage cleared', store['detection_enabled'] === 'false' && !('detection_enabled_at' in store));
    check('4. 10h elapsed → UI synced OFF', uiSyncs[uiSyncs.length - 1] === false);

    // ── Scenario 5: cold start with a still-valid flag → OFF, cleared, SW told ──
    store = {}; toggleCalls = []; uiSyncs = []; swMessages = []; _det = { active: false };
    localStorage.setItem('detection_enabled', 'true');
    localStorage.setItem('detection_enabled_at', String(NOW));
    advanceHours(2); // well inside the 10h window
    _detColdStartOff();
    await Promise.resolve(); await Promise.resolve();
    check('5. cold start inside the window → stays OFF, no toggleDetection call',
        _det.active === false && toggleCalls.length === 0);
    check('5. cold start → the persisted flag is cleared',
        store['detection_enabled'] === 'false' && !('detection_enabled_at' in store));
    check('5. cold start → UI synced OFF', uiSyncs[uiSyncs.length - 1] === false);
    check('5. cold start → the service worker is told OFF (controller and registration)',
        swMessages.length === 2 && swMessages.every((m) => m.type === 'SET_DETECTION' && m.enabled === false));
    _detRestorePersistedState();
    check('5. a resume right after a cold start is a no-op', _det.active === false && toggleCalls.length === 0);

    // ── Scenario 6: cold start with an expired flag → OFF, cleared ──
    store = {}; toggleCalls = []; uiSyncs = []; swMessages = []; _det = { active: false };
    localStorage.setItem('detection_enabled', 'true');
    localStorage.setItem('detection_enabled_at', String(NOW));
    advanceHours(12); // phone off / app killed for 12h, then reopened
    _detColdStartOff();
    await Promise.resolve(); await Promise.resolve();
    check('6. cold start 12h later → stays OFF', _det.active === false && toggleCalls.length === 0);
    check('6. cold start 12h later → storage cleared', !('detection_enabled_at' in store));
    check('6. cold start 12h later → UI forced OFF', uiSyncs[uiSyncs.length - 1] === false);

    // ── Scenario 7: manual OFF clears state; next ON starts a fresh 10h window ──
    store = {}; toggleCalls = []; uiSyncs = []; swMessages = []; _det = { active: false };
    toggleDetection(true);
    toggleDetection(false);
    check('7. manual OFF clears timestamp', !('detection_enabled_at' in store));
    advanceHours(5);
    toggleDetection(true);
    check('7. re-ON starts a fresh window', store['detection_enabled_at'] === String(NOW));
    advanceHours(9);
    _det = { active: false };
    check('7. 9h after re-ON → still valid', _detEnforceExpiry() === true);

    // ── Scenario 8: nothing persisted → resume is a no-op ──
    store = {}; toggleCalls = []; uiSyncs = []; swMessages = []; _det = { active: false };
    _detRestorePersistedState();
    check('8. no persisted state → no toggle calls', toggleCalls.length === 0 && _det.active === false);

    // ── Scenario 9: storage unavailable (throws) → fails safe to OFF, no crash ──
    const realGet = localStorage.getItem;
    const realSet = localStorage.setItem;
    const realRemove = localStorage.removeItem;
    localStorage.getItem = () => { throw new Error('storage blocked'); };
    localStorage.setItem = () => { throw new Error('storage blocked'); };
    localStorage.removeItem = () => { throw new Error('storage blocked'); };
    try {
        _detRestorePersistedState();
        _detColdStartOff();
        await Promise.resolve(); await Promise.resolve();
        check('9. storage error tolerated', _det.active === false && swMessages.every((m) => m.enabled === false));
    } catch (e) {
        check('9. storage error tolerated', false);
    } finally {
        localStorage.getItem = realGet;
        localStorage.setItem = realSet;
        localStorage.removeItem = realRemove;
    }

    console.log(failures === 0 ? '\nALL TESTS PASSED' : '\n' + failures + ' TEST(S) FAILED');
    process.exit(failures === 0 ? 0 : 1);
})();
