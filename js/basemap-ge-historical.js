/* =====================================================================
 * basemap-ge-historical.js — Google Earth "Time Machine" historical imagery.
 *
 * The basemap of the terrain viewer called "Google Earth Historical": every
 * dated capture Google Earth holds at a place, read from its own quadtree
 * packets. There is no catalogue to query: the dbRoot carries the XOR key,
 * each quadtree packet carries the node's capture dates, and a tile is named
 * by the Keyhole (plate-carrée) path of its node.
 *
 * Ported from Iconem's terrain-viewer (MIT licence, (c) Iconem):
 * lib/ge-timemachine/ge-historical.js and lib/ge-timemachine/ge-decrypt.js,
 * which follow GEHistoricalImagery / Open GEE for the wire format.
 *
 * What changed for DetectLab:
 *   • no protobufjs and no pako — a small wire-format reader walks the same
 *     fields, and DecompressionStream inflates the zlib body;
 *   • a tile is composed on a canvas and handed over as it is (the 2D map
 *     draws that canvas, the 3D mirror snapshots it), instead of being
 *     encoded to PNG first;
 *   • a request the browser refuses cross-origin is retried through the
 *     same-origin tile relay (netlify/lib/map3d-tile.mjs, `?raw=1`), because
 *     Google's hosts are not guaranteed to answer CORS headers.
 * ===================================================================== */
(function (root, factory) {
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.DetectLabGEHistorical = api;
}(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (root) {
    'use strict';

    var TM_HOST = 'https://khmdb.google.com';
    var KH_HOST = 'https://kh.google.com';
    var DBROOT_URL = TM_HOST + '/dbRoot.v5?db=tm&hl=en&gl=us&output=proto';
    var MIN_JPEG_DATE = 545;
    var COMPRESS_MAGIC = 0x7468dead;
    var COMPRESS_MAGIC_SWAP = 0xadde6874;
    var TILE_PX = 256;
    var LAYER_TYPE = { IMAGERY: 0, TERRAIN: 1, VECTOR: 2, IMAGERY_HISTORY: 3 };
    /* The two hosts whose packets may be read through the tile relay. */
    var RELAY_HOSTS = ['khmdb.google.com', 'kh.google.com'];
    var RELAY_PATH = '/api/map3d/tile';
    /* How many tiles are composed at once. Each one walks packets and fetches
     * up to four images; more than this only queues requests at Google. */
    var MAX_TILE_JOBS = 4;

    /* ═══════════════════════════════════════════════════════════════════
     *  THE WIRE FORMAT — varints, length-delimited fields, one real group
     * ═══════════════════════════════════════════════════════════════════ */
    function readVarint(bytes, pos, end) {
        var result = 0;
        var multiplier = 1;
        var b;
        do {
            if (pos >= end) throw new Error('ge: truncated varint');
            b = bytes[pos];
            pos += 1;
            result += (b & 0x7f) * multiplier;
            multiplier *= 128;
        } while (b & 0x80);
        return { value: result, next: pos };
    }

    /** Skip a group (start tag … matching end tag), whatever it contains. */
    function skipGroup(bytes, pos, end, field) {
        var depth = 1;
        while (pos < end) {
            var key = readVarint(bytes, pos, end);
            pos = key.next;
            var f = Math.floor(key.value / 8);
            var w = key.value & 7;
            if (w === 0) pos = readVarint(bytes, pos, end).next;
            else if (w === 1) pos += 8;
            else if (w === 2) { var len = readVarint(bytes, pos, end); pos = len.next + len.value; }
            else if (w === 3) depth += 1;
            else if (w === 4) { depth -= 1; if (depth === 0 && f === field) return pos; }
            else if (w === 5) pos += 4;
            else throw new Error('ge: bad wire type ' + w);
            if (pos > end) throw new Error('ge: truncated group');
        }
        throw new Error('ge: unterminated group');
    }

    /**
     * Visit every field of a message: visit(field, wire, varintValue, bytes).
     * Stops at an end-group tag (wire 4), which is how the caller leaves a
     * group it walked into.
     */
    function walk(bytes, start, end, visit) {
        var pos = start;
        while (pos < end) {
            var key = readVarint(bytes, pos, end);
            pos = key.next;
            var field = Math.floor(key.value / 8);
            var wire = key.value & 7;
            if (wire === 0) {
                var v = readVarint(bytes, pos, end);
                pos = v.next;
                visit(field, wire, v.value, null);
            } else if (wire === 1) {
                visit(field, wire, null, bytes.subarray(pos, pos + 8));
                pos += 8;
            } else if (wire === 2) {
                var len = readVarint(bytes, pos, end);
                pos = len.next;
                var stop = pos + len.value;
                if (stop > end) throw new Error('ge: truncated field');
                visit(field, wire, null, bytes.subarray(pos, stop));
                pos = stop;
            } else if (wire === 3) {
                pos = skipGroup(bytes, pos, end, field);
            } else if (wire === 4) {
                return pos;
            } else if (wire === 5) {
                visit(field, wire, null, bytes.subarray(pos, pos + 4));
                pos += 4;
            } else {
                throw new Error('ge: bad wire type ' + wire);
            }
            if (pos > end) throw new Error('ge: truncated field');
        }
        return pos;
    }

    function utf8(bytes) {
        if (typeof TextDecoder === 'function') return new TextDecoder().decode(bytes);
        var out = '';
        for (var i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]);
        return out;
    }

    function uint32le(bytes) {
        return (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
    }

    /* QuadtreeImageryDatedTile { 1 date, 2 dated_tile_epoch, 3 provider } */
    function parseDatedTile(bytes) {
        var tile = { date: 0, datedTileEpoch: 0, provider: 0 };
        walk(bytes, 0, bytes.length, function (f, w, v) {
            if (w !== 0) return;
            if (f === 1) tile.date = v;
            else if (f === 2) tile.datedTileEpoch = v;
            else if (f === 3) tile.provider = v;
        });
        return tile;
    }

    /* QuadtreeImageryDates { 1 dated_tile*, 2 shared_tile_date,
     *                        3 coarse_tile_dates*, 4 shared_tile_milliseconds } */
    function parseImageryDates(bytes) {
        var dates = { datedTiles: [], sharedTileDate: 0, coarseTileDates: [], sharedTileMilliseconds: 0 };
        walk(bytes, 0, bytes.length, function (f, w, v, b) {
            if (f === 1 && w === 2) dates.datedTiles.push(parseDatedTile(b));
            else if (f === 2 && w === 0) dates.sharedTileDate = v;
            else if (f === 3 && w === 0) dates.coarseTileDates.push(v);
            else if (f === 4 && w === 0) dates.sharedTileMilliseconds = v;
        });
        return dates;
    }

    /* QuadtreeLayer { 1 type, 2 layer_epoch, 3 provider, 4 dates_layer } */
    function parseQuadtreeLayer(bytes) {
        var layer = { type: 0, layerEpoch: 0, provider: 0, dates: null };
        walk(bytes, 0, bytes.length, function (f, w, v, b) {
            if (f === 1 && w === 0) layer.type = v;
            else if (f === 2 && w === 0) layer.layerEpoch = v;
            else if (f === 3 && w === 0) layer.provider = v;
            else if (f === 4 && w === 2) layer.dates = parseImageryDates(b);
        });
        return layer;
    }

    /* QuadtreeChannel { 1 type, 2 channel_epoch } */
    function parseChannel(bytes) {
        var channel = { type: 0, channelEpoch: 0 };
        walk(bytes, 0, bytes.length, function (f, w, v) {
            if (f === 1 && w === 0) channel.type = v;
            else if (f === 2 && w === 0) channel.channelEpoch = v;
        });
        return channel;
    }

    /* QuadtreeNode { 1 flags, 2 cache_node_epoch, 3 layer*, 4 channel* } */
    function parseQuadtreeNode(bytes) {
        var node = { flags: 0, cacheNodeEpoch: 0, layers: [], channels: [] };
        walk(bytes, 0, bytes.length, function (f, w, v, b) {
            if (f === 1 && w === 0) node.flags = v;
            else if (f === 2 && w === 0) node.cacheNodeEpoch = v;
            else if (f === 3 && w === 2) node.layers.push(parseQuadtreeLayer(b));
            else if (f === 4 && w === 2) node.channels.push(parseChannel(b));
        });
        return node;
    }

    /**
     * QuadtreePacket { 1 packet_epoch; 2 GROUP sparse_quadtree_node* }.
     * The group body is { 3 index (varint); 4 node (QuadtreeNode) }, framed
     * by tags 19 (start) and 20 (end): a proto2 group, which no generic
     * decoder reads as a message — so the framing is walked by hand here.
     */
    function parseQuadtreePacket(u8) {
        var nodes = new Map();
        var pos = 0;
        var end = u8.length;
        while (pos < end) {
            var key = readVarint(u8, pos, end);
            pos = key.next;
            var field = Math.floor(key.value / 8);
            var wire = key.value & 7;
            if (field === 2 && wire === 3) {
                var index = 0;
                var node = null;
                while (pos < end) {
                    var k2 = readVarint(u8, pos, end);
                    pos = k2.next;
                    var f2 = Math.floor(k2.value / 8);
                    var w2 = k2.value & 7;
                    if (w2 === 4) break;                       /* end group */
                    if (f2 === 3 && w2 === 0) {
                        index = readVarint(u8, pos, end).value;
                    } else if (f2 === 4 && w2 === 2) {
                        var len = readVarint(u8, pos, end);
                        pos = len.next;
                        var stop = pos + len.value;
                        if (stop > end) throw new Error('ge: truncated node');
                        node = parseQuadtreeNode(u8.subarray(pos, stop));
                        pos = stop;
                    } else if (w2 === 0) {
                        pos = readVarint(u8, pos, end).next;
                    } else if (w2 === 1) {
                        pos += 8;
                    } else if (w2 === 2) {
                        var l2 = readVarint(u8, pos, end);
                        pos = l2.next + l2.value;
                    } else if (w2 === 5) {
                        pos += 4;
                    } else if (w2 === 3) {
                        pos = skipGroup(u8, pos, end, f2);
                    } else {
                        throw new Error('ge: bad wire type ' + w2);
                    }
                    if (pos > end) throw new Error('ge: truncated group');
                }
                if (node) nodes.set(index | 0, node);
            } else if (wire === 0) {
                pos = readVarint(u8, pos, end).next;
            } else if (wire === 1) {
                pos += 8;
            } else if (wire === 2) {
                var l = readVarint(u8, pos, end);
                pos = l.next + l.value;
            } else if (wire === 5) {
                pos += 4;
            } else if (wire === 3) {
                pos = skipGroup(u8, pos, end, field);
            } else {
                throw new Error('ge: bad wire type ' + wire);
            }
            if (pos > end) throw new Error('ge: truncated packet');
        }
        return { nodes: nodes };
    }

    /* EncryptedDbRootProto { 1 encryption_type, 2 encryption_data,
     *                        3 dbroot_data } */
    function parseEncryptedDbRoot(u8) {
        var out = { encryptionType: 0, encryptionData: null, dbrootData: null };
        walk(u8, 0, u8.length, function (f, w, v, b) {
            if (f === 1 && w === 0) out.encryptionType = v;
            else if (f === 2 && w === 2) out.encryptionData = b;
            else if (f === 3 && w === 2) out.dbrootData = b;
        });
        return out;
    }

    /* DbRootProto { 13 database_version { 1 quadtree_version },
     *               3 provider_info*, 8 translation_entry* } */
    function parseDbRoot(u8) {
        var quadtreeVersion = 1;
        var translations = new Map();
        var providers = [];
        walk(u8, 0, u8.length, function (f, w, v, b) {
            if (f === 13 && w === 2) {
                walk(b, 0, b.length, function (f2, w2, v2) {
                    if (f2 === 1 && w2 === 0) quadtreeVersion = v2;
                });
            } else if (f === 3 && w === 2) {
                /* ProviderInfoProto { 1 provider_id,
                 *   2 copyright_string (StringIdOrValueProto), 3 … } */
                var info = { id: null, value: null, stringId: null };
                walk(b, 0, b.length, function (f2, w2, v2, b2) {
                    if (f2 === 1 && w2 === 0) info.id = v2;
                    else if (f2 === 2 && w2 === 2) {
                        walk(b2, 0, b2.length, function (f3, w3, v3, b3) {
                            if (f3 === 1 && w3 === 5) info.stringId = uint32le(b3);
                            else if (f3 === 2 && w3 === 2) info.value = utf8(b3);
                        });
                    }
                });
                providers.push(info);
            } else if (f === 8 && w === 2) {
                /* StringEntryProto { 1 string_id (fixed32), 2 string_value } */
                var entry = { stringId: null, value: null };
                walk(b, 0, b.length, function (f2, w2, v2, b2) {
                    if (f2 === 1 && w2 === 5) entry.stringId = uint32le(b2);
                    else if (f2 === 2 && w2 === 2) entry.value = utf8(b2);
                });
                if (entry.stringId != null && entry.value != null) translations.set(entry.stringId, entry.value);
            }
        });
        /* providerId → the copyright string Google's own dbRoot lists. */
        var table = new Map();
        providers.forEach(function (info) {
            var text = info.value || (info.stringId != null ? translations.get(info.stringId) : null);
            if (info.id != null && text) table.set(info.id, text);
        });
        return { quadtreeVersion: quadtreeVersion, providers: table };
    }

    /* EarthImageryPacket { 1 image_type, 2 image_data, 3 alpha_type } */
    function decodeImageryPacket(u8) {
        var packet = { imageType: 0, imageData: null };
        try {
            walk(u8, 0, u8.length, function (f, w, v, b) {
                if (f === 1 && w === 0) packet.imageType = v;
                else if (f === 2 && w === 2) packet.imageData = b;
            });
        } catch (e) {
            return null;                                   /* not an imagery packet */
        }
        if (!packet.imageData || !packet.imageData.length) return null;
        return { data: packet.imageData, type: packet.imageType === 4 ? 'image/png' : 'image/jpeg' };
    }

    function sniffImageType(b) {
        if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
        if (b[6] === 0x4a && b[7] === 0x46 && b[8] === 0x49 && b[9] === 0x46) return 'image/jpeg';
        if (b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
        return undefined;
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  DECRYPT + INFLATE
     * ═══════════════════════════════════════════════════════════════════ */
    /**
     * The byte-wise XOR keystream Google applies to dbRoot, quadtree packets
     * and image tiles (GEHistoricalImagery's DbRoot.cs `Encode`). XOR is
     * symmetric, so this both encrypts and decrypts, IN PLACE.
     */
    function geDecrypt(key, dataBuffer) {
        var k = key instanceof Uint8Array ? key : new Uint8Array(key);
        var keyLength = k.length;
        if (keyLength === 0) throw new Error('ge-decrypt: empty key');
        var data = new Uint8Array(dataBuffer);
        /* Occasionally assets come back already decoded (zlib magic first). */
        if (data.length >= 4) {
            var magic = new DataView(dataBuffer).getUint32(0, true);
            if (magic === COMPRESS_MAGIC || magic === COMPRESS_MAGIC_SWAP) return dataBuffer;
        }
        var off = 16;
        for (var j = 0; j < data.length; j += 1) {
            data[j] ^= k[off];
            off += 1;
            if ((off & 7) === 0) off += 16;               /* skip 16 bytes every 8 */
            if (off >= keyLength) off = (off + 8) % 24;   /* rotate base 16, 0, 8, … */
        }
        return dataBuffer;
    }

    /** uint32 magic + uint32 size, then a zlib body from offset 8. */
    function uncompress(arrayBuffer) {
        var dv = new DataView(arrayBuffer);
        var magic = dv.getUint32(0, true);
        if (magic !== COMPRESS_MAGIC && magic !== COMPRESS_MAGIC_SWAP) {
            return Promise.reject(new Error('ge: bad compression magic'));
        }
        var size = dv.getUint32(4, magic === COMPRESS_MAGIC);
        return inflate(new Uint8Array(arrayBuffer, 8)).then(function (inflated) {
            if (inflated.length !== size) throw new Error('ge: inflated size mismatch');
            return inflated;
        });
    }

    function inflate(bytes) {
        if (typeof DecompressionStream !== 'function' || typeof Blob !== 'function' || typeof Response !== 'function') {
            return Promise.reject(new Error('ge: this browser cannot inflate (DecompressionStream)'));
        }
        var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
        return new Response(stream).arrayBuffer().then(function (buf) { return new Uint8Array(buf); });
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  KEYHOLE QUADTREE PATH MATH
     * ═══════════════════════════════════════════════════════════════════ */
    /** row/col/level → the path Google names the tile by (level + 1 chars). */
    function rowColToPath(row, col, level) {
        var chars = new Array(level + 1);
        var r = row >>> 0;
        var c = col >>> 0;
        for (var i = level; i >= 0; i -= 1) {
            var rb = r & 1;
            var cb = c & 1;
            r >>>= 1;
            c >>>= 1;
            chars[i] = String.fromCharCode((rb << 1) | (rb ^ cb) | 0x30);
        }
        return chars.join('');
    }

    /** Inverse of rowColToPath. */
    function decodePath(path) {
        var row = 0;
        var col = 0;
        for (var i = 0; i < path.length; i += 1) {
            var cell = path.charCodeAt(i) & 3;
            var r = cell >> 1;
            var c = r ^ (cell & 1);
            row = (row << 1) | r;
            col = (col << 1) | c;
        }
        return { row: row, col: col, level: path.length - 1 };
    }

    function getRootSubIndex(p) {
        var s = 0;
        for (var i = 1; i < p.length; i += 1) s = s * 4 + (p.charCodeAt(i) - 0x30 + 1);
        return s;
    }

    function getTreeSubIndex(p) {
        return getRootSubIndex(p) + (p.charCodeAt(0) - 0x30) * 85 + 1;
    }

    /** Where a node sits in the packet that holds it. */
    function subIndex(path) {
        if (path.length <= 4) return getRootSubIndex(path);
        return getTreeSubIndex(path.slice(Math.floor((path.length - 1) / 4) * 4));
    }

    /** The 4-char prefixes whose packets lead to a node. */
    function navPrefixes(path) {
        var out = [];
        for (var end = 4; end < path.length; end += 4) out.push(path.slice(0, end));
        return out;
    }

    /** A lng/lat → the Keyhole (WGS84-square) tile path at that level. */
    function keyholePathAtLngLat(lng, lat, level) {
        var n = 1 << level;
        var col = Math.max(0, Math.min(n - 1, Math.floor(((lng + 180) / 360) * n)));
        var row = Math.max(0, Math.min(n - 1, Math.floor(((lat + 180) / 360) * n)));
        return { row: row, col: col, level: level, path: rowColToPath(row, col, level) };
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  DATES — packed as year << 9 | month << 5 | day
     * ═══════════════════════════════════════════════════════════════════ */
    function unpackDate(packed) {
        return { packed: packed, year: packed >> 9, month: (packed >> 5) & 0xf, day: packed & 0x1f };
    }

    function dayNumber(d) {
        return Math.floor(Date.UTC(d.year, Math.max(0, (d.month || 1) - 1), Math.max(1, d.day || 1)) / 86400000);
    }

    function dateKey(d) {
        var month = String(d.month).padStart(2, '0');
        var day = String(d.day).padStart(2, '0');
        return d.year + '-' + month + '-' + day;
    }

    function dateParts(value) {
        if (value == null) return null;
        if (value instanceof Date) {
            return { year: value.getUTCFullYear(), month: value.getUTCMonth() + 1, day: value.getUTCDate() };
        }
        if (typeof value === 'number') {
            var dt = new Date(value);
            return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
        }
        return { year: Number(value.year), month: Number(value.month), day: Number(value.day) };
    }

    function mercYNormToLat(yNorm) {
        return (Math.atan(Math.sinh(Math.PI * (1 - 2 * yNorm))) * 180) / Math.PI;
    }

    function makeCanvas(w, h) {
        if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
        var c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        return c;
    }

    /** The same-origin relay for a Google packet, or '' when there is none. */
    function relayUrl(rawUrl) {
        var m = /^https:\/\/([^/?#]+)/i.exec(String(rawUrl || ''));
        if (!m || RELAY_HOSTS.indexOf(m[1].toLowerCase()) === -1) return '';
        if (!root || !root.location || !/^https?:$/.test(String(root.location.protocol || ''))) return '';
        return RELAY_PATH + '?raw=1&u=' + encodeURIComponent(rawUrl);
    }

    /* ═══════════════════════════════════════════════════════════════════
     *  THE SOURCE
     * ═══════════════════════════════════════════════════════════════════ */
    function GEHistoricalSource(opts) {
        opts = opts || {};
        var doFetch = opts.fetch || (root && typeof root.fetch === 'function' ? root.fetch.bind(root) : null);
        this._fetch = doFetch;
        this.maxLevel = opts.maxLevel == null ? 23 : opts.maxLevel;
        this.targetDate = dateParts(opts.date);
        this.key = null;
        this.rootEpoch = 1;
        this.providers = new Map();
        this._packetCache = new Map();
        this._packetInflight = new Map();
        this._dateCache = new Map();
        this._dateInflight = new Map();
        this._jpegCache = new Map();
        this._jpegInflight = new Map();
        this._jpegCacheMax = opts.jpegCacheMax == null ? 400 : opts.jpegCacheMax;
        this._tileInflight = new Map();
        this._readyPromise = null;
        this._queue = [];
        this._running = 0;
    }

    GEHistoricalSource.prototype.setDate = function (value) {
        this.targetDate = dateParts(value);
        return this;
    };

    GEHistoricalSource.prototype._curDateKey = function () {
        return this.targetDate ? dateKey(this.targetDate) : 'newest';
    };

    GEHistoricalSource.prototype._fetchBuf = function (rawUrl, label, signal) {
        var self = this;
        if (typeof self._fetch !== 'function') return Promise.reject(new Error('ge: no fetch'));
        var init = { mode: 'cors', credentials: 'omit' };
        if (signal) init.signal = signal;
        return Promise.resolve(self._fetch(rawUrl, init)).catch(function (error) {
            if (error && error.name === 'AbortError') throw error;
            /* No CORS headers from Google: read the packet through the relay. */
            var relay = relayUrl(rawUrl);
            if (!relay) throw error;
            return self._fetch(relay, signal ? { signal: signal, credentials: 'same-origin' } : { credentials: 'same-origin' });
        }).then(function (res) {
            if (!res || !res.ok) throw new Error(label + ' HTTP ' + ((res && res.status) || 0));
            return res.arrayBuffer();
        }).then(function (buf) {
            if (!buf || !buf.byteLength) throw new Error(label + ' empty body');
            return buf;
        });
    };

    GEHistoricalSource.prototype.ready = function () {
        var self = this;
        if (!self._readyPromise) {
            self._readyPromise = self._loadDbRoot().catch(function (error) {
                self._readyPromise = null;                   /* asked again next time */
                throw error;
            });
        }
        return self._readyPromise;
    };

    GEHistoricalSource.prototype._loadDbRoot = async function () {
        var buf = await this._fetchBuf(DBROOT_URL, 'dbRoot');
        var parsed = parseEncryptedDbRoot(new Uint8Array(buf));
        if (!parsed.encryptionData || !parsed.dbrootData) throw new Error('ge: malformed dbRoot');
        this.key = parsed.encryptionData.slice().buffer;
        if (this.key.byteLength % 4 !== 0) {
            throw new Error('ge: key length ' + this.key.byteLength + ' not multiple of 4');
        }
        var body = parsed.dbrootData.slice().buffer;
        geDecrypt(this.key, body);
        var dbRoot = parseDbRoot(await uncompress(body));
        this.rootEpoch = dbRoot.quadtreeVersion || 1;
        this.providers = dbRoot.providers;
        return this;
    };

    GEHistoricalSource.prototype._getPacket = function (path, epoch) {
        var self = this;
        var ck = path + '@' + epoch;
        if (self._packetCache.has(ck)) return Promise.resolve(self._packetCache.get(ck));
        if (self._packetInflight.has(ck)) return self._packetInflight.get(ck);
        var p = (async function () {
            var buf = await self._fetchBuf(TM_HOST + '/flatfile?db=tm&qp-' + path + '-q.' + epoch, 'packet ' + path);
            geDecrypt(self.key, buf);
            var packet = parseQuadtreePacket(await uncompress(buf));
            self._packetCache.set(ck, packet);
            return packet;
        })().finally(function () { self._packetInflight.delete(ck); });
        self._packetInflight.set(ck, p);
        return p;
    };

    /** The node of a Keyhole tile path, or null where the tree is sparse. */
    GEHistoricalSource.prototype.getNode = async function (path) {
        await this.ready();
        var packet = await this._getPacket('0', this.rootEpoch);
        var prefixes = navPrefixes(path);
        for (var i = 0; i < prefixes.length; i += 1) {
            var branch = packet.nodes.get(subIndex(prefixes[i]));
            if (!branch || !branch.cacheNodeEpoch) return null;
            packet = await this._getPacket(prefixes[i], branch.cacheNodeEpoch);
            if (!packet) return null;
        }
        return packet.nodes.get(subIndex(path)) || null;
    };

    /** Every capture of a Keyhole tile path, newest first (cached, de-duped). */
    GEHistoricalSource.prototype.getDatesForPath = function (path) {
        var self = this;
        if (self._dateCache.has(path)) return Promise.resolve(self._dateCache.get(path));
        if (self._dateInflight.has(path)) return self._dateInflight.get(path);
        var job = self._computeDatesForPath(path).finally(function () { self._dateInflight.delete(path); });
        self._dateInflight.set(path, job);
        return job;
    };

    GEHistoricalSource.prototype._computeDatesForPath = async function (path) {
        var node;
        try {
            node = await this.getNode(path);
        } catch (e) {
            /* Transient: an empty answer is NOT cached, so a later request retries. */
            return [];
        }
        var dated = [];
        if (node) {
            var hist = null;
            var imagery = null;
            node.layers.forEach(function (layer) {
                if (layer.type === LAYER_TYPE.IMAGERY_HISTORY) hist = layer;
                else if (layer.type === LAYER_TYPE.IMAGERY) imagery = layer;
            });
            var histTiles = hist && hist.dates ? hist.dates.datedTiles : null;
            if (histTiles && histTiles.length) {
                for (var i = 0; i < histTiles.length; i += 1) {
                    var dt = histTiles[i];
                    if (dt.date <= MIN_JPEG_DATE) continue;
                    var d = unpackDate(dt.date);
                    if (dt.provider) {
                        dated.push({ packed: d.packed, year: d.year, month: d.month, day: d.day, epoch: dt.datedTileEpoch || 0, provider: dt.provider, kind: 'tm' });
                    } else if (imagery) {
                        dated.push({ packed: d.packed, year: d.year, month: d.month, day: d.day, epoch: imagery.layerEpoch || 0, provider: imagery.provider || 0, kind: 'default' });
                    }
                }
            } else if (imagery) {
                dated.push({ packed: 0, year: 0, month: 0, day: 0, epoch: imagery.layerEpoch || 0, provider: imagery.provider || 0, kind: 'default' });
            }
        }
        dated.sort(function (a, b) { return dayNumber(b) - dayNumber(a); });
        this._dateCache.set(path, dated);
        return dated;
    };

    /** The copyright string Google's dbRoot lists for a provider id, or null. */
    GEHistoricalSource.prototype.getProviderCopyright = function (providerId) {
        if (!providerId) return null;
        return this.providers.get(providerId) || null;
    };

    GEHistoricalSource.prototype._pickDate = function (dated) {
        if (!dated.length) return null;
        if (!this.targetDate) return dated[0];
        var tn = dayNumber(this.targetDate);
        /* The newest capture on or before the target date, never a newer one. */
        var best = null;
        var bestD = Infinity;
        for (var i = 0; i < dated.length; i += 1) {
            var dn = dayNumber(dated[i]);
            if (dn <= tn && tn - dn < bestD) { bestD = tn - dn; best = dated[i]; }
        }
        if (best) return best;
        var oldest = dated[0];
        for (var j = 0; j < dated.length; j += 1) if (dayNumber(dated[j]) < dayNumber(oldest)) oldest = dated[j];
        return oldest;
    };

    /**
     * Which Keyhole tile shows the set date at `path`: the node's own capture
     * of exactly that date, else the nearest ancestor's capture of that date
     * (coarser, cropped), else the newest capture on or before it.
     */
    GEHistoricalSource.prototype._pickTileForPath = async function (path) {
        var dated = await this.getDatesForPath(path);
        var tn = this.targetDate ? dayNumber(this.targetDate) : null;
        if (tn == null) {
            var d0 = this._pickDate(dated);
            return d0 ? { path: path, date: d0, up: 0 } : null;
        }
        var exact = function (list) {
            for (var i = 0; i < list.length; i += 1) {
                if (list[i].packed && dayNumber(list[i]) === tn) return list[i];
            }
            return null;
        };
        var d = exact(dated);
        if (d) return { path: path, date: d, up: 0 };
        for (var up = 1; path.length - up >= 2; up += 1) {
            var anc = path.slice(0, path.length - up);
            d = exact(await this.getDatesForPath(anc));
            if (d) return { path: anc, date: d, up: up };
        }
        d = this._pickDate(dated);
        return d ? { path: path, date: d, up: 0 } : null;
    };

    GEHistoricalSource.prototype._getTileImageBytes = function (path, chosen, signal) {
        var self = this;
        var key = path + '@' + chosen.epoch + '@' + (chosen.packed || 0);
        if (self._jpegCache.has(key)) return Promise.resolve(self._jpegCache.get(key));
        if (self._jpegInflight.has(key)) return self._jpegInflight.get(key);
        var job = (async function () {
            var url = (chosen.kind === 'tm' && chosen.packed)
                ? TM_HOST + '/flatfile?db=tm&f1-' + path + '-i.' + chosen.epoch + '-' + chosen.packed.toString(16)
                : KH_HOST + '/flatfile?f1-' + path + '-i.' + chosen.epoch;
            var buf = await self._fetchBuf(url, 'tile ' + path, signal);
            geDecrypt(self.key, buf);
            var bytes = new Uint8Array(buf);
            var type = sniffImageType(bytes);
            if (!type) {
                var packet = decodeImageryPacket(bytes);
                if (packet) { bytes = packet.data; type = packet.type; }
            }
            if (!type) return null;                          /* not an image after decode */
            var rec = { bytes: bytes, type: type };
            if (self._jpegCache.size >= self._jpegCacheMax) {
                self._jpegCache.delete(self._jpegCache.keys().next().value);
            }
            self._jpegCache.set(key, rec);
            return rec;
        })().catch(function () { return null; })
            .finally(function () { self._jpegInflight.delete(key); });
        self._jpegInflight.set(key, job);
        return job;
    };

    GEHistoricalSource.prototype._fetchTileBitmap = async function (path, chosen, signal) {
        var rec = await this._getTileImageBytes(path, chosen, signal);
        if (!rec) return null;
        try {
            return await createImageBitmap(new Blob([rec.bytes], { type: rec.type }));
        } catch (e) {
            return null;
        }
    };

    /** Bounded concurrency for whole tiles (see MAX_TILE_JOBS). */
    GEHistoricalSource.prototype._enqueue = function (run, signal) {
        var self = this;
        return new Promise(function (resolve, reject) {
            self._queue.push({ run: run, resolve: resolve, reject: reject, signal: signal });
            self._pump();
        });
    };

    GEHistoricalSource.prototype._pump = function () {
        var self = this;
        while (self._running < MAX_TILE_JOBS && self._queue.length) {
            var job = self._queue.shift();
            if (job.signal && job.signal.aborted) { job.resolve(null); continue; }
            self._running += 1;
            Promise.resolve().then(job.run).then(job.resolve, job.reject).then(function () {
                self._running -= 1;
                self._pump();
            });
        }
    };

    /**
     * One Web-Mercator z/x/y tile as a canvas, or null where Google has no
     * imagery for it. With `hd` the tile is built from Keyhole level z + 1
     * (512 px, two columns wide): the variant a HiDPI screen can show.
     */
    GEHistoricalSource.prototype.getMercatorTile = function (z, x, y, signal, hd) {
        var self = this;
        if (z < 1 || z > self.maxLevel) return Promise.resolve(null);
        hd = !!hd && z + 1 <= self.maxLevel;
        var ck = z + '/' + x + '/' + y + '@' + self._curDateKey() + (hd ? '@hd' : '');
        if (self._tileInflight.has(ck)) return self._tileInflight.get(ck);
        var job = self._enqueue(function () { return self._buildMercatorTile(z, x, y, signal, hd); }, signal)
            .then(function (canvas) {
                return (signal && signal.aborted) ? null : canvas;
            })
            .finally(function () { self._tileInflight.delete(ck); });
        self._tileInflight.set(ck, job);
        return job;
    };

    GEHistoricalSource.prototype._buildMercatorTile = async function (z, x, y, signal, hd) {
        var self = this;
        /* The Keyhole grid is plate carrée: a level-L tile spans 360 / 2^L
         * degrees of longitude AND of latitude in 256 px, while a Mercator z
         * tile spans that longitude but only cos(lat) times that latitude. */
        var L = hd ? z + 1 : z;
        var cols = 1 << (L - z);
        var OUT = TILE_PX * cols;
        var n = 1 << L;
        var col0 = x << (L - z);
        var latN = mercYNormToLat(y / (1 << z));
        var latS = mercYNormToLat((y + 1) / (1 << z));
        var rowTop = Math.min(n - 1, Math.floor(((latN + 180) / 360) * n));
        var rowBot = Math.max(0, Math.floor(((latS + 180) / 360) * n));
        var numRows = rowTop - rowBot + 1;
        if (numRows < 1) return null;

        var strip = makeCanvas(OUT, numRows * TILE_PX);
        var sctx = strip.getContext('2d');
        var drew = false;
        var cells = [];
        for (var k = 0; k < numRows; k += 1) {
            for (var c = 0; c < cols; c += 1) cells.push({ row: rowBot + k, geCol: col0 + c });
        }
        await Promise.all(cells.map(async function (cell) {
            var path = rowColToPath(cell.row, cell.geCol, L);
            var pick = await self._pickTileForPath(path);
            if (!pick) return;
            var bmp = await self._fetchTileBitmap(pick.path, pick.date, signal).catch(function () { return null; });
            if (!bmp) return;
            /* An ancestor's capture is cropped to this node's quadrant and
             * scaled up. Keyhole rows count northward while the bitmap's y
             * runs down, hence the flip. */
            var up = pick.up;
            var sub = 1 << up;
            var sw = TILE_PX / sub;
            var sx = (cell.geCol & (sub - 1)) * sw;
            var sy = ((sub - 1) - (cell.row & (sub - 1))) * sw;
            sctx.drawImage(bmp, sx, sy, sw, sw, (cell.geCol - col0) * TILE_PX, (rowTop - cell.row) * TILE_PX, TILE_PX, TILE_PX);
            if (bmp.close) bmp.close();
            drew = true;
        }));
        if (!drew) return null;

        /* Resample the plate-carrée strip into the Web-Mercator tile, in
         * horizontal bands: latitude is non-linear in Mercator, and a single
         * linear stretch drifts when a tile spans a lot of latitude. */
        var stripTopLat = ((rowTop + 1) * 360) / n - 180;
        var latPerPx = 360 / n / TILE_PX;
        var out = makeCanvas(OUT, OUT);
        var octx = out.getContext('2d');
        var SEG = 32 * cols;
        var nz = 1 << z;
        for (var s = 0; s < SEG; s += 1) {
            var dyTop = (s / SEG) * OUT;
            var dyBot = ((s + 1) / SEG) * OUT;
            var latTop = mercYNormToLat((y + s / SEG) / nz);
            var latBot = mercYNormToLat((y + (s + 1) / SEG) / nz);
            var sy0 = (stripTopLat - latTop) / latPerPx;
            var sy1 = (stripTopLat - latBot) / latPerPx;
            octx.drawImage(strip, 0, sy0, OUT, Math.max(1, sy1 - sy0), 0, dyTop, OUT, dyBot - dyTop);
        }
        return out;
    };

    /**
     * The real capture dates at a place, oldest first. The list is read at
     * Keyhole level round(zoom) + 1, the level the tiles on screen are built
     * from (a 256 px raster source is asked one level finer than the view).
     */
    GEHistoricalSource.prototype.listDates = async function (lng, lat, zoom) {
        await this.ready();
        var level = Math.max(1, Math.min(23, Math.round(zoom) + 1));
        var at = keyholePathAtLngLat(lng, lat, level);
        var dated = await this.getDatesForPath(at.path);
        var seen = {};
        var out = [];
        dated.forEach(function (d) {
            if (!d.packed) return;                           /* the "no history" sentinel */
            var ms = Date.UTC(d.year, d.month - 1, d.day);
            if (seen[ms]) return;
            seen[ms] = true;
            out.push({ dateMs: ms, label: dateKey(d), provider: d.provider });
        });
        out.sort(function (a, b) { return a.dateMs - b.dateMs; });
        return out;
    };

    function create(opts) {
        return new GEHistoricalSource(opts);
    }

    return {
        create: create,
        rowColToPath: rowColToPath,
        decodePath: decodePath,
        subIndex: subIndex,
        navPrefixes: navPrefixes,
        keyholePathAtLngLat: keyholePathAtLngLat,
        unpackDate: unpackDate,
        dayNumber: dayNumber,
        dateKey: dateKey,
        geDecrypt: geDecrypt,
        uncompress: uncompress,
        parseQuadtreePacket: parseQuadtreePacket,
        parseQuadtreeNode: parseQuadtreeNode,
        parseEncryptedDbRoot: parseEncryptedDbRoot,
        parseDbRoot: parseDbRoot,
        decodeImageryPacket: decodeImageryPacket,
        sniffImageType: sniffImageType,
        relayUrl: relayUrl,
        LAYER_TYPE: LAYER_TYPE
    };
}));
