// Static snapshots supply every first frame. Only saving a choice and account state use the API.
(function () {
    'use strict';
    function stored(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch (e) { return fallback; } }
    function keep(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; } }
    function key(a, b) { return [a, b].sort().join('-'); }
    function mergeDaily(server, published, saved) {
        if (server) return server;
        if (!published) return null;
        if (!saved || !saved.pairs || saved.pairs.length !== published.length) return published;
        var handled = new Set((saved.voted || []).concat(saved.skipped || []));
        return published.map(function (pair, i) {
            var old = saved.pairs[i];
            return old && handled.has(key(old[0], old[1])) ? old : pair;
        });
    }
    function nyDay() {
        var parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
        var date = {}; parts.forEach(function (part) { date[part.type] = part.value; });
        return date.year + '-' + date.month + '-' + date.day;
    }
    function escape(value) { var e = document.createElement('span'); e.textContent = value == null ? '' : String(value); return e.innerHTML; }
    function read(url, patience) {
        var controller = new AbortController(), timer = setTimeout(function () { controller.abort(); }, patience || 1200);
        return fetch(url, { signal: controller.signal }).then(function (r) { if (!r.ok) throw new Error('static'); return r.json(); }).finally(function () { clearTimeout(timer); });
    }
    function create(options) {
        var base = options.base, fallback = options.fallback, memory = new Map(), bootstrap = options.bootstrap;
        var owner = null, identityVersion = 0, serverDaily = null, dailyData = null, dailyState = null;
        var boardKey = null;  // the caller's own Players row: an account's, or a signed-out tab's under its funny name
        var pool = [], poolCards = {}, poolLoaded = false, movedFor = null, poolChecked = Date.now(), template = '', selectedDay = '', selectedSeed = '', sharedPair = false;
        var startDraw = Math.random();  // one shard per visit, independent of other visitors
        var seen = new Set(), paused = false, flushing = false, timer = null, meContext = {}, playerBoards = null;
        var personalScores = null;
        var QUEUE = 'eupoiia-vote-queue-v1', attempts = 0, boardUpdate = null, playersOpen = false;
        var ledger = window.eupoiiaDailyResult;
        function ledgerKey(day, originalScope) { return 'eupoiia-daily-' + day + '-' + (originalScope || scope()) + '-ledger'; }
        function rememberDaily(card, op, answer) {
            if (!ledger || card.dataset.kind !== 'daily') return;
            ledger.record(ledgerKey(card.dataset.day), {a:card.dataset.a,b:card.dataset.b,op:op,created:Date.now(),seed:card.dataset.seed,position:Number(card.dataset.position)},answer,false);
        }
        function localDaily(day, seed, dayScore) {
            if (!ledger) return null;
            var state = dayState(), expected = Math.max(10,state && state.voted ? state.voted.length : 0);
            return ledger.render(ledger.summary(ledgerKey(day),expected,dayScore),day,seed);
        }
        function pendingDaily(day) {
            var items = queue().filter(function (item) { return pendingHere(item) && item.form.kind === 'daily' && item.form.day === day; });
            var item = items[items.length-1], state = dayState();
            if (!item || !state || state.done < 10) return null;
            var card = localDaily(day,state.seed); return card ? {card:card,op:item.op} : null;
        }
        function updateLedger(item, answer) {
            if (!ledger || item.form.kind !== 'daily') return;
            var key = ledgerKey(item.form.day,item.ledgerScope || item.owner || item.session);
            if (answer.status === 'saved' && answer.score && answer.vote)
                ledger.record(key,Object.assign({},item.form,{op:item.op,created:item.created}),answer,true);
            else if (answer.status === 'refused') ledger.reject(key,item.op);
        }
        var pendingMemory = stored(QUEUE, []), memoryOnly = false, currentCredential = '';
        function credential(token) {
            if (!token) return Promise.resolve('');
            return crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)).then(function (bytes) {
                return Array.from(new Uint8Array(bytes)).map(function (n) { return n.toString(16).padStart(2, '0'); }).join('');
            });
        }
        function scope() {
            // An unconfirmed cookie must not inherit another visitor's saved browser day.
            return owner ? owner.handle : options.deferCachedOwner && options.token() && currentCredential
                ? options.tab + '-unconfirmed-' + currentCredential : options.tab;
        }
        function dailyKey(day) { return 'eupoiia-daily-' + day + '-' + scope(); }
        function seenKey() { return 'eupoiia-voted-pairs-v1-' + scope(); }
        // A saved deck keeps each card's HTML as it was drawn, so its key carries the card markup's version: when the markup
        // changes, bump it so old decks are dropped (v4: description-only contender info, 11/29;
        // v5: pairs say how they were drawn, and decks saved before the similarity sampler are dropped, 12/02).
        var DECK_VERSION = 5;
        function deckKey() { return 'eupoiia-deck-v' + DECK_VERSION + '-' + scope(); }
        try { Object.keys(localStorage).forEach(function (k) { var m = /^eupoiia-deck-v([0-9]+)-/.exec(k); if (m && +m[1] < DECK_VERSION) localStorage.removeItem(k); }); } catch (e) {}
        var cachedIdentity = stored('eupoiia-public-account-v1', null), initialToken = options.token();
        var identityBoot = credential(initialToken).then(function (stamp) {
            if (options.token() === initialToken) currentCredential = stamp;
            if (!options.deferCachedOwner && cachedIdentity && stamp && cachedIdentity.credential === stamp && options.token() === initialToken) owner = cachedIdentity.player;
            seen = new Set(stored(seenKey(), []));
            restorePool();
        });
        var primary = read(base + 'manifest.json').then(function (manifest) { return { manifest: manifest, base: base }; })
            .catch(function (error) { if (bootstrap) return { manifest: bootstrap.manifest, base: fallback }; throw error; });
        primary.catch(function () {});
        // A bundle published today is immediately useful; a newer CDN generation is adopted for later reads.
        // A bundle from an earlier day has no card set for today and an old Today board, so the page waits
        // for the published manifest and keeps the bundle for when that can't be reached.
        var bundled = bootstrap && bootstrap.manifest ? { manifest: bootstrap.manifest, base: fallback } : null;
        var bundledToday = !!bundled && bundled.manifest.today === nyDay();
        var ready = bundledToday ? Promise.resolve(bundled) : primary;
        var current = bundledToday ? bundled : null, patient = null;
        primary.then(function (fresh) { current = fresh; noteArm(); }).catch(function () {});
        function published() {  // the published manifest; asked once more, with patience, if the quick read failed
            return primary.then(function (source) { if (source.base === base) return source; throw new Error('bundled'); }).catch(function () {
                if (!patient) patient = read(base + 'manifest.json', 8000).then(function (manifest) { current = { manifest: manifest, base: base }; noteArm(); return current; })
                    .catch(function (error) { patient = null; throw error; });
                return patient;
            });
        }
        // The running experiment (98-run-experiments). This browser's variant is sticky: the same hash of the experiment's
        // id and the browser's id as read_the_config.bucket, and the variants take the 100 buckets in the order written.
        function bucket(id, unit) {
            var bytes = new TextEncoder().encode(id + ':' + unit), h = 0x811c9dc5;
            for (var i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
            h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
            return (h >>> 0) % 100;
        }
        function arm(source) {  // this browser's variant in the experiment the manifest names, or null
            try {
                // Only the published manifest: the page's bundle holds the ordinary files alone, whatever its manifest names.
                var experiment = isPublished(source) && source.manifest.experiment, upto = 0;
                if (!experiment || !options.tab) return null;
                var place = bucket(experiment.id, options.tab);
                for (var i = 0; i < experiment.variants.length; i++) {
                    var one = experiment.variants[i];
                    upto += one.percent;
                    if (place < upto) return { id: experiment.id, variant: one.name, files: one.files || {}, starts: one.deck_starts || [], samplers: one.samplers || null };
                }
            } catch (e) {}
            return null;
        }
        function armName(source) { var mine = arm(source); return mine ? mine.id + ':' + mine.variant : ''; }
        function isPublished(source) { return !!source && source.base === base; }
        function noteArm() {  // for the event log: the variant the published manifest puts this browser in
            if (!isPublished(current)) return;
            var mine = arm(current);
            window.eupoiiaExperiment = mine ? { id: mine.id, variant: mine.variant } : null;
            try { window.dispatchEvent(new Event('eupoiia-experiment')); } catch (e) {}
        }
        function file(source, kind, day) {
            var mine = kind.slice(0, 5) === 'deck_' ? arm(source) : null;
            if (kind === 'deck_pool_wide') return mine && mine.files.deck_pool_wide || source.manifest.files.deck_pool_wide || source.manifest.files.deck_pool;
            if (kind === 'deck_start') {
                var starts = mine && mine.starts.length ? mine.starts : source.manifest.deck_starts || [];
                return starts.length ? starts[Math.floor(startDraw * starts.length)] : mine && mine.files.deck_first || source.manifest.files.deck_first;
            }
            if (kind === 'deck_first' && mine && mine.files.deck_first) return mine.files.deck_first;
            return kind === 'daily' || kind === 'results' ? source.manifest[kind][day] : source.manifest.files[kind];
        }
        function from(source, kind, day, patience) {
            var name = file(source, kind, day);
            if (!name) return Promise.reject(new Error('missing static day'));
            var found;
            if (bootstrap && source.base === fallback && bootstrap.files && bootstrap.files[name]) found = Promise.resolve(bootstrap.files[name]);
            else {
                var url = source.base + name;
                if (!memory.has(url)) memory.set(url, read(url, patience).catch(function (error) { memory.delete(url); throw error; }));
                found = memory.get(url);
            }
            if (kind.slice(0, 5) !== 'deck_') return found;
            var name_ = armName(source);  // each pair remembers the variant whose pool it came from
            return found.then(function (value) {
                return Object.assign({}, value, { pairs: (value.pairs || []).map(function (pair) { return name_ ? Object.assign({}, pair, { x: name_ }) : pair; }) });
            });
        }
        function data(kind, day) {
            return ready.then(function (initial) {
                var source = current || initial;
                // A day the bundle predates is listed only in the published manifest: wait for it, don't give up.
                var first = (file(source, kind, day) || source.base === base) ? from(source, kind, day)
                    : published().then(function (fresh) { return from(fresh, kind, day, 8000); });
                function fallback(error) {
                    if (kind.slice(0, 5) === 'deck_' && arm(source)) throw new Error('assigned deck unavailable');
                    if (bootstrap) return from({ manifest: bootstrap.manifest, base: fallback }, kind, day);
                    throw error;
                }
                function retryDaily(attempt) {
                    if (attempt >= 3) return fallback(new Error('snapshot unavailable'));
                    return new Promise(function (resolve) { setTimeout(resolve, attempt ? 500 * Math.pow(2, attempt - 1) : 0); })
                        .then(function () { return read(base + 'manifest.json', 8000); })
                        .then(function (manifest) {
                            current = { manifest: manifest, base: base }; noteArm();
                            return from(current, kind, day, 8000);
                        }).catch(function () { return retryDaily(attempt + 1); });
                }
                return first.catch(function (error) { return kind === 'daily' ? retryDaily(0) : fallback(error); });
            });
        }
        function queue() { if (!memoryOnly) pendingMemory = stored(QUEUE, pendingMemory); return pendingMemory; }
        function saveQueue(items) { pendingMemory = items; memoryOnly = !keep(QUEUE, items); return !memoryOnly; }
        function remove(op) { saveQueue(queue().filter(function (item) { return item.op !== op; })); }
        function mark(a, b, originalScope) {
            var name = originalScope ? 'eupoiia-voted-pairs-v1-' + originalScope : seenKey();
            var values = !originalScope || originalScope === scope() ? seen : new Set(stored(name, []));
            values.add(key(a,b)); keep(name,Array.from(values).slice(-4000));
        }
        function pendingHere(item) {
            if (item.owner) return owner && item.owner === owner.handle;
            if (item.credential) return item.credential === currentCredential;
            return owner || item.session === options.tab;
        }
        function later(delay) { clearTimeout(timer); timer = setTimeout(function () { timer = null; flush(); }, delay); }
        function flush() {
            if (flushing || paused) return;
            flushing = true;
            var activeToken = options.token();
            credential(activeToken).then(function (stamp) {
            if (activeToken !== options.token()) { flushing = false; later(25); return; }
            var items = queue(), item = items.find(function (entry) {
                return entry.owner ? owner && entry.owner === owner.handle : !entry.credential || entry.credential === stamp;
            });
            if (!item) { flushing = false; return; }
            var version = identityVersion, body = new URLSearchParams(item.form);
            body.set('op', item.op); body.set('session', item.session);
            if (item.owner) body.set('owner', item.owner);
            options.send('/votes', { method: 'POST', body: body }).then(function (response) {
                if (response.status === 503) {
                    if (options.previewFailed) options.previewFailed(item,{retry:true,current:version === identityVersion && pendingHere(item)});
                    if (version === identityVersion && pendingHere(item)) options.notice('Your vote is waiting for the server. It will save automatically.', 'drain');
                    later(1000); return;
                }
                return response.json().then(function (answer) {
                    if (answer.status === 'saved' || (answer.status === 'refused' && answer.reason === 'already_voted')) {
                        if (item.form.kind === 'daily') updateLedger(item,answer); remove(item.op); attempts = 0;
                        if (version === identityVersion && (!item.owner || (owner && item.owner === owner.handle))) {
                            if (answer.daily) setDaily(answer.daily);
                            if (answer.status === 'saved' && item.form.choice !== 'skip') {
                                try { localStorage.setItem('eupoiia-score-changed', String(Date.now()) + '-' + item.op); } catch (e) {}
                            }
                            options.saved(answer, item);
                        } else options.refresh();
                    } else if (answer.reason === 'auth_required' || answer.reason === 'account_changed') {
                        paused = true; if (options.previewFailed) options.previewFailed(item); options.notice('Sign in again to save your waiting votes.');
                    } else if (answer.status === 'refused') {
                        if (item.form.kind === 'daily') updateLedger(item,answer); remove(item.op);
                        if (version === identityVersion && (!item.owner || owner && item.owner === owner.handle)) {
                            if (answer.daily) setDaily(answer.daily);
                            options.refused(answer, item);
                        } else options.refresh();
                    } else {
                        if (options.previewFailed) options.previewFailed(item,{retry:true,current:version === identityVersion && pendingHere(item)});
                        attempts++; later(Math.min(60000, 1000 * Math.pow(2, Math.min(attempts, 6))) + Math.random() * 300);
                    }
                });
            }).catch(function () { if (options.previewFailed) options.previewFailed(item,{retry:true,current:version === identityVersion && pendingHere(item)}); attempts++; later(Math.min(60000, 1000 * Math.pow(2, Math.min(attempts, 6))) + Math.random() * 300); })
                .finally(function () { flushing = false; if (!timer && !paused && queue().length) later(25); });
            }).catch(function () { flushing = false; later(2000); });
        }
        function setDaily(state) {
            if (!state || !state.day) return;
            serverDaily = state;
            var saved = stored(dailyKey(state.day), {});
            var pending = queue().filter(function (item) { return pendingHere(item) && item.form.kind === 'daily' && item.form.day === state.day && item.form.seed === state.seed; })
                .map(function (item) { return key(item.form.a, item.form.b); });
            var ownPairs = state.pairs || saved.pairs || [];
            var ownKeys = new Set(ownPairs.map(function (pair) { return key(pair[0], pair[1]); }));
            var voted = Array.from(new Set((state.voted || []).concat(pending.filter(function (pair) { return !ownKeys.size || ownKeys.has(pair); }))));
            var pendingSkips = queue().filter(function (item) { return pendingHere(item) && item.form.kind === 'daily' && item.form.day === state.day && item.form.choice === 'skip'; }).map(function (item) { return key(item.form.a, item.form.b); });
            var skipped = Array.from(new Set((state.skipped || []).concat(pendingSkips)));
            dailyState = { day: state.day, seed: state.seed || saved.seed, voted: voted, skipped: skipped, done: Math.max(state.done || 0, voted.length),
                finished: state.finished, result_html: state.result_html || null,
                pairs: state.pairs || (saved.seed === state.seed ? saved.pairs : null) };
            if (state.seed) selectedSeed = state.seed;
            selectedDay = state.day; keep(dailyKey(state.day), dailyState);
        }
        function identity(me) {
            var token = options.token();
            return credential(token).then(function (stamp) {
            if (token !== options.token()) return false;
            currentCredential = stamp;
            var previous = owner && owner.handle, changed = previous !== (me.player && me.player.handle);
            owner = me.player || null; if (changed) { identityVersion++; if (options.identityChanged) options.identityChanged(); }
            keep('eupoiia-public-account-v1', { player: owner, credential: stamp }); paused = false;
            if (changed) { seen = new Set(stored(seenKey(), [])); restorePool(); poolLoaded = false; serverDaily = null; dailyState = null; playerBoards = null; }
            meContext = me; playerBoards = me.player_boards || playerBoards; personalScores = me.personal_scores || null;
            serverDaily = me.daily || null;
            if (owner) saveQueue(queue().map(function (item) { if (!item.owner && item.credential && item.credential === stamp) item.owner = owner.handle; return item; }));
            (me.voted || []).forEach(function (pair) { seen.add(pair); });
            keep(seenKey(), Array.from(seen));
            if (me.daily && me.daily.seed) setDaily(me.daily);
            if (me.board_key && owner) owner.board_key = me.board_key;
            boardKey = me.board_key || null;
            if (boardUpdate) boardUpdate();
            flush(); return changed;
            });
        }
        function imagesRequired() {
            var source = current || (bootstrap && {manifest:bootstrap.manifest});
            return !source || source.manifest.require_images !== false;
        }
        function pictured(pair, records) {
            if (!imagesRequired()) return true;
            var a=records[pair.a],b=records[pair.b];
            if (a && b) return !!(String(a.image_file || '').trim() && String(b.image_file || '').trim());
            if (!pair.html) return false;
            var box=document.createElement('div');box.innerHTML=pair.html;
            return box.querySelectorAll('.half > .picture img').length===2;
        }
        function cardHtml(pair, kind, day, seed, position) {
            var box = document.createElement('div'); box.innerHTML = pair.html || renderPair(pair.a, pair.b, poolCards);
            var article = box.querySelector('.card');
            if (imagesRequired() && article.querySelectorAll('.half > .picture img').length!==2) return '';
            article.dataset.kind = kind || 'pool'; article.dataset.a = pair.a; article.dataset.b = pair.b;
            if (pair.proof) article.dataset.proof = pair.proof;
            if (pair.sv) { article.dataset.sv = pair.sv; if (pair.seed != null) article.dataset.sseed = pair.seed; }  // how the pair was drawn, for the event log
            if (pair.x) article.dataset.arm = pair.x;  // and the experiment variant whose pool it came from
            if (day) { article.dataset.day = day; article.dataset.seed = seed; article.dataset.position = position; }
            return article.outerHTML;
        }
        function shuffled(pairs) {
            var out = pairs.slice();
            for (var i = out.length - 1; i > 0; i--) {
                var j = Math.floor(Math.random() * (i + 1)), value = out[i]; out[i] = out[j]; out[j] = value;
            }
            return out;
        }
        function availablePool() {
            var pending = new Set(queue().filter(pendingHere).map(function (item) { return key(item.form.a, item.form.b); }));
            return pool.filter(function (pair) { return pictured(pair,poolCards) && !seen.has(key(pair.a, pair.b)) && !pending.has(key(pair.a, pair.b)); });
        }
        // A kept pair the service would now refuse is dropped before it is shown (12/11: a tab kept Random cards from an
        // older build at the front of its saved deck through every reload, and each vote on them was refused): one drawn
        // by a sampler this variant's published pool no longer uses (off today's graph), one naming a graph contender
        // retired since, or one whose proof is within a day of its 7 (10-sign-the-pairs.py PROOF_AGE).
        function stillPlayable(pair, source) {
            var epoch = Number(String(pair.proof || '').split('.')[1]);
            if (!(epoch > Date.now() / 1000 - 6 * 86400)) return false;
            var mine = arm(source), samplers = mine ? mine.samplers : source.manifest.samplers, unplayable = source.manifest.unplayable || [];
            if (!samplers) return true;  // a manifest written before 12/11 names none
            return samplers.indexOf(String(pair.sv || '').split('/')[0]) >= 0 && unplayable.indexOf(pair.a) < 0 && unplayable.indexOf(pair.b) < 0;
        }
        function keepPlayable() {  // this browser's variant's pairs that the service would still take
            if (!isPublished(current)) return;
            var assigned = armName(current);
            pool = pool.filter(function (pair) { return (pair.x || '') === assigned && stillPlayable(pair, current); });
        }
        function restorePool() {
            var saved = stored(deckKey(), {});
            pool = saved.pairs || []; poolCards = saved.cards || {}; template = saved.template || '';
        }
        function savePool() {
            var pairs = availablePool().slice(0, 240), cards = {};
            pairs.forEach(function (p) { [p.a, p.b].forEach(function (q) { if (poolCards[q]) cards[q] = poolCards[q]; }); });
            keep(deckKey(), { pairs:pairs, cards:cards, template:template });
        }
        function fillPool() {
            return data('deck_pool_wide').then(function (value) {
                // Keep the cards already on screen / prefetched; replace the tail so a long visit
                // also benefits from this minute's coverage priorities. Pair proofs stay intact.
                var front = availablePool().slice(0, 3), have = new Set(front.map(function (pair) { return key(pair.a, pair.b); }));
                var retained = {};
                front.forEach(function (p) { [p.a, p.b].forEach(function (q) { if (poolCards[q]) retained[q] = poolCards[q]; }); });
                poolCards = Object.assign({}, value.cards, retained);
                template = value.template || template || value.pairs[0] && value.pairs[0].html || '';
                pool = front.concat(shuffled(value.pairs).filter(function (pair) { return !have.has(key(pair.a, pair.b)); }));
                poolLoaded = true; savePool();
                memory.forEach(function (_, url) { if (/\/deck-(pool|wide|start)-/.test(url)) memory.delete(url); });
            });
        }
        function randomCards() {
            // Assignment is only authoritative in the published manifest. Wait for its bounded
            // initial fetch even when a bundled or saved deck is immediately available.
            return primary.catch(function () { return null; }).then(function () {
                keepPlayable();
                return pool.length ? null : data('deck_start').catch(function () { return data('deck_first'); });
            }).then(function (value) {
                if (!pool.length && value) { pool = shuffled(value.pairs); poolCards = value.cards || {}; template = value.template || pool[0] && pool[0].html || ''; }
                var refresh = Date.now() - poolChecked >= 60000;
                // A pool saved under another variant (the experiment began, ended or moved this browser) is replaced now.
                var want = isPublished(current) ? armName(current) : null;
                var moved = want !== null && movedFor !== want && availablePool().some(function (pair) { return (pair.x || '') !== want; });
                var replenish = availablePool().length < 3 || refresh || moved;
                var replenished = replenish ? ((poolLoaded || refresh) ? read(base + 'manifest.json').then(function (m) { current = { manifest: m, base: base }; noteArm(); }).catch(function () {}) : Promise.resolve())
                    .then(function () { poolChecked = Date.now(); movedFor = want; keepPlayable(); return fillPool(); }).catch(function () {}) : Promise.resolve();
                return replenished.then(function () {
                    savePool();
                    return availablePool().slice(0, 3).map(function (pair) { return cardHtml(pair); }).join('') || '<p class="note">You have played this saved deck. More matchups will be ready when the connection returns.</p>';
                });
            });
        }
        function dailyCards(day, seed, preferred) {
            day = /^\d{4}-\d{2}-\d{2}$/.test(day || '') && day <= nyDay() ? day : nyDay();
            return data('daily', day).then(function (value) {
                dailyData = value; selectedDay = day;
                if (!template) template = Object.values(value.html)[0] || '';
                var saved = stored(dailyKey(day), {});
                var own = serverDaily && serverDaily.day === day && serverDaily.seed && serverDaily.done > 0 ? serverDaily : saved;
                if (own.seed && own.seed === saved.seed) {
                    own = Object.assign({},own,{voted:Array.from(new Set((own.voted || []).concat(saved.voted || []))),
                        skipped:Array.from(new Set((own.skipped || []).concat(saved.skipped || []))),
                        pairs:own.pairs || saved.pairs,result_html:own.result_html || saved.result_html});
                    own.done = Math.max(own.done || 0,own.voted.length);
                }
                selectedSeed = own.done > 0 && own.seed ? own.seed : seed || own.seed || value.bank[Math.floor(Math.random() * value.bank.length)] || 'legacy';
                var serverPairs = serverDaily && serverDaily.seed === selectedSeed && serverDaily.pairs;
                var publishedPairs = value.orders[selectedSeed] ||
                    (serverDaily && serverDaily.requested && serverDaily.requested.seed === selectedSeed && serverDaily.requested.pairs);
                var pairs = mergeDaily(serverPairs, publishedPairs, saved.seed === selectedSeed ? saved : null);
                if (!pairs) throw new Error('unknown seed');
                dailyState = { day: day, seed: selectedSeed, voted: own.seed === selectedSeed ? own.voted || [] : [], skipped: own.skipped || [], done: own.seed === selectedSeed ? own.done || 0 : 0,
                    finished: own.seed === selectedSeed && own.finished, result_html: own.seed === selectedSeed ? own.result_html : null, pairs:pairs };
                keep(dailyKey(day), dailyState);
                // Play again: once the player's own ten are done, another of the day's sets, with its own count of ten.
                var round = dailyState.finished ? stored(againKey(day), null) : null, again = round && value.orders[round.seed] && roundOpen(round, day);
                if (dailyState.result_html && !again) return dailyState.result_html;
                var set = again ? value.orders[round.seed] : pairs, setSeed = again ? round.seed : selectedSeed, voted = again ? round.voted : dailyState.voted;
                var done = new Set(voted.concat(dailyState.skipped || [])), remaining = set.map(function (pair, index) { return { pair: pair, index: index }; })
                    .filter(function (item) { return pictured({a:item.pair[0],b:item.pair[1]},value.contenders) && !done.has(key(item.pair[0], item.pair[1])); });
                function priority(item) { var k = key(item.pair[0], item.pair[1]); return preferred === k && (!seed || seed === selectedSeed) ? -1 : 0; }
                remaining.sort(function (a, b) { return priority(a) - priority(b) || a.index - b.index; });
                var progress = '<div class="progress-now" hidden data-day="' + day + '" data-seed="' + escape(selectedSeed) + '" data-done="' + (again ? roundDone(round) : dailyState.done) + '"></div>';
                return progress + remaining.slice(0, 3).map(function (item) {
                    var pair = item.pair, html = value.html[pair[0] + '-' + pair[1]] || renderPair(pair[0],pair[1],value.contenders);
                    return cardHtml({ a: pair[0], b: pair[1], html: html }, 'daily', day, setSeed, item.index);
                }).join('') + (!remaining.length ? '<p class="note">Saving your Daily 10 result…</p>' : '');
            });
        }
        // A heading is the name with the (i) glued to its last word (or its last 6 letters when that word is over 9 long); see 32-draw-the-name-info.html.
        function setHeading(h3, name) {
            var button = h3.querySelector('.info'), last = name.split(' ').pop(), tail = last.length <= 9 ? last : last.slice(-6), span = document.createElement('span');
            span.className = 'name-last'; span.append(tail, button);
            h3.replaceChildren(name.slice(0, name.length - tail.length), span);
        }
        function renderPair(a, b, records) {
            if (!pictured({a:a,b:b},records)) throw new Error('missing card image');
            var box = document.createElement('div'); box.innerHTML = template;
            var article = box.querySelector('.card'); if (!article) throw new Error('no card template');
            article.dataset.token = 'static:' + a + '-' + b; article.dataset.pair = a + '-' + b; article.dataset.kind = 'link';
            article.dataset.a = a; article.dataset.b = b; delete article.dataset.proof; delete article.dataset.day; delete article.dataset.seed;
            [a, b].forEach(function (qid, index) {
                var c = records[qid], half = article.querySelector('.half-' + (index ? 'b' : 'a'));
                half.dataset.qid = qid; half.dataset.name = c.name;
                setHeading(half.querySelector('h3'), c.name); half.querySelector('.gist').textContent = c.description;
                var infoButton_ = half.querySelector('h3 .info'); infoButton_.setAttribute('aria-label', 'About ' + c.name); infoButton_.dataset.infoFor = qid;
                var info = half.querySelector('.name-line .info-text'); info.hidden = true; info.innerHTML = c.info_html || '';
                var more = half.querySelector('.more-line'), wiki = c.wikipedia_url.includes('wikipedia.org/'), picture_file = c.image_file;
                var entity = /^Q[0-9]+$/.test(qid) ? 'https://www.wikidata.org/wiki/' + qid : '';
                var credit = !picture_file ? '' : picture_file.includes('/') ? c.wikipedia_url : 'https://en.wikipedia.org/wiki/File:' + encodeURIComponent(picture_file);
                more.replaceChildren();
                if (c.intro) {
                    more.innerHTML = '<details class="sec more"><summary><span><span class="when-closed">Read more</span><span class="when-open">Collapse</span></span><a class="source" target="_blank" rel="noopener"></a></summary><div class="intro"></div></details>';
                    var source = more.querySelector('.source'); source.href = c.wikipedia_url; source.textContent = wiki ? 'Wikipedia' : 'Website';
                    var intro = more.querySelector('.intro');
                    c.intro.split('\n').filter(function (line) { return line.trim(); }).forEach(function (line) { var p = document.createElement('p'); p.textContent = line.trim().replace(/(\d)\s?[-—]\s?(c\. )?(\d)/g, '$1–$2$3'); intro.append(p); });
                    function link(href, text) { var a = document.createElement('a'); a.href = href; a.target = '_blank'; a.rel = 'noopener'; a.textContent = text; return a; }
                    var from = document.createElement('p'); from.className = 'from';
                    if (wiki) from.append('From ', link(c.wikipedia_url, 'Wikipedia'), ', CC BY-SA. ', link(c.wikipedia_url, 'Read the full article'), '.');
                    else from.append('From ', link(c.wikipedia_url, new URL(c.wikipedia_url).hostname));
                    intro.append(from);
                    if (entity || credit) {
                        var sources = document.createElement('p'); sources.className = 'from'; sources.append('Sources: ');
                        if (entity) sources.append('the one-line description is from ', link(entity, 'Wikidata'), credit ? '; ' : '');
                        if (credit) sources.append('the picture\'s author and license are on ', link(credit, 'its file page'));
                        sources.append('.'); intro.append(sources);
                    }
                } else {
                    var only = document.createElement('a'); only.className = 'source'; only.href = c.wikipedia_url; only.target = '_blank'; only.rel = 'noopener';
                    only.textContent = wiki ? 'Wikipedia' : 'Website'; more.append(only);
                }
                var picture = half.querySelector('.picture'); if (picture) picture.remove();
                if (records[a].image_file && records[b].image_file) {
                    picture = document.createElement('a'); picture.className = 'picture'; picture.target = '_blank'; picture.rel = 'noopener'; picture.draggable = false;
                    picture.href = c.image_file.includes('/') ? c.wikipedia_url : 'https://en.wikipedia.org/wiki/File:' + encodeURIComponent(c.image_file);
                    var image = document.createElement('img'); image.alt = c.name; image.loading = 'lazy'; image.decoding = 'async'; image.draggable = false;
                    image.src = c.image_file.includes('/') ? options.home + c.image_file.split('/').pop() : 'https://en.wikipedia.org/wiki/Special:FilePath/' + encodeURIComponent(c.image_file) + '?width=400';
                    picture.append(image); half.prepend(picture);
                }
                article.querySelector('[data-choice="' + (index ? 'b' : 'a') + '"]').setAttribute('aria-label', 'Vote for ' + c.name);
            });
            return article.outerHTML;
        }
        function catalog(qid) {
            return crypto.subtle.digest('SHA-256', new TextEncoder().encode(qid)).then(function (hash) {
                var shard = new Uint8Array(hash)[31] % 32;
                return ready.then(function (initial) {
                    var source = current || initial, url = source.base + source.manifest.catalog[shard];
                    if (!memory.has(url)) memory.set(url, read(url));
                    return memory.get(url);
                });
            }).then(function (value) { return value.cards[qid]; });
        }
        function pairCards(value, day, seed) {
            return data('deck_first').then(function (first) {
                template = first.pairs[0].html;
                if (value.length > 256) throw new Error('missing pair');
                var candidates = [], offset = value.indexOf('-');
                while (offset > 0 && candidates.length < 8) {
                    (function (a,b) { candidates.push(Promise.all([catalog(a),catalog(b)]).then(function (rows) { return rows[0] && rows[1] ? {a:a,b:b,rows:rows} : null; })); })(value.slice(0,offset),value.slice(offset+1));
                    offset = value.indexOf('-',offset+1);
                }
                return Promise.all(candidates).then(function (matches) {
                    var match = matches.find(Boolean); if (!match) throw new Error('missing pair');
                    var a = match.a, b = match.b, rows = match.rows;
                    if (rows[0].image_hidden || rows[1].image_hidden || !pictured({a:a,b:b},Object.fromEntries([[a,rows[0]],[b,rows[1]]]))) return '<p class="note">These contenders are not available for a matchup.</p>';
                    sharedPair = true;
                    if (day && meContext.pair && meContext.pair.past_html) return meContext.pair.past_html;
                    if (day) return dailyCards(day, seed, key(a,b));
                    return renderPair(a, b, Object.fromEntries([[a, rows[0]], [b, rows[1]]]));
                });
            });
        }
        function load(mode, day, seed, pair) {
            return identityBoot.then(function () {
                if (mode === 'daily') return dailyCards(day, seed);
                if (mode === 'pair') return pairCards(pair || '', day, seed);
                return randomCards();
            });
        }
        function choose(choice, card, previewOp) {
            var a = card.dataset.a || card.querySelector('.half-a').dataset.qid, b = card.dataset.b || card.querySelector('.half-b').dataset.qid;
            if (choice === 'skip' && card.dataset.kind !== 'daily') {
                var index = pool.findIndex(function (p) { return p.a === a && p.b === b; }); if (index >= 0) pool.push(pool.splice(index, 1)[0]);
                savePool();
                return Promise.resolve();
            }
            var token = options.token(), choiceOwner = owner && owner.handle, choiceScope = scope();
            return credential(token).then(function (fingerprint) {
            var items = queue(), item = { op: previewOp || crypto.randomUUID().replace(/-/g, ''), session: options.tab, owner: choiceOwner || null, credential: fingerprint,
                form: { kind: card.dataset.kind || 'pool', a: a, b: b, choice: choice, proof: card.dataset.proof || '', imp: card.dataset.imp || '', arm: card.dataset.imparm || '' }, created: Date.now() };
            card.dataset.scoreOp = item.op;  // the feedback belongs to this exact gesture, even when timestamps coincide
            if (item.form.kind === 'daily') {
                item.ledgerScope = choiceScope;
                Object.assign(item.form, { day: card.dataset.day, seed: card.dataset.seed, position: card.dataset.position });
                var localKey = 'eupoiia-daily-' + item.form.day + '-' + choiceScope;
                var local = stored(localKey, { day: item.form.day, seed: item.form.seed, voted: [], done: 0 });
                if (choice === 'skip') local.skipped = Array.from(new Set((local.skipped || []).concat([key(a, b)])));
                var round = stored(localKey + '-again', null);
                if (round && round.seed === item.form.seed) {  // a Play again card: its own set's count, and the day's pairs so far
                    round.voted = Array.from(new Set(round.voted.concat([key(a, b)]))); round.all = Array.from(new Set((round.all || []).concat([key(a, b)])));
                    keep(localKey + '-again', round); keep(localKey, local);
                } else { local.voted = Array.from(new Set(local.voted.concat([key(a, b)]))); local.done = local.voted.length; keep(localKey, local); }
            }
            items.push(item);
            if (!saveQueue(items)) { options.notice('Keep this tab open until your vote is saved.'); }
            if (choice !== 'skip') mark(a, b, choiceScope); paused = false; flush();
            });
        }
        // Play again (Eric, 11/28). A day is twenty contenders and a seed pairs them into ten; the day's file holds a bank of
        // seeds beside the player's own. Kept per day and player in this browser: {seed, voted (this set), played (seeds),
        // all (every pair voted in Play again that day)}. The service takes a vote from another stored order only once the
        // player's ten are done, and a pair that comes back replaces the earlier vote there (record_the_vote).
        function againKey(day) { return dailyKey(day) + '-again'; }
        function waiting(day) { return queue().some(function (item) { return pendingHere(item) && item.form.kind === 'daily' && item.form.day === day; }); }
        function roundDone(round) {
            var handled = new Set(round.voted.concat(dailyState && dailyState.skipped || []));
            var pairs = dailyData && dailyData.orders[round.seed];
            return pairs ? pairs.filter(function (pair) { return handled.has(key(pair[0], pair[1])); }).length : round.voted.length;
        }
        function roundOpen(round, day) { return roundDone(round) < 10 || waiting(day); }  // cards left, or its last answer still due
        function nextSet() {  // an order not played yet, with the fewest pairs already voted on that day; null when none is left
            if (!dailyState || !dailyState.finished || !dailyData || dailyData.day !== dailyState.day) return null;
            var round = stored(againKey(dailyState.day), {}), played = new Set([dailyState.seed].concat(round.played || []));
            var met = new Set((dailyState.voted || []).concat(round.all || [])), best = [], fewest = 11;
            Object.keys(dailyData.orders).forEach(function (seed) {
                if (played.has(seed)) return;
                var repeats = dailyData.orders[seed].filter(function (pair) { return met.has(key(pair[0], pair[1])); }).length;
                if (repeats < fewest) { best = [seed]; fewest = repeats; } else if (repeats === fewest) best.push(seed);
            });
            return best.length ? { seed: best[Math.floor(Math.random() * best.length)], voted: [], played: Array.from(played).slice(1), all: round.all || [] } : null;
        }
        function again() {
            var next = nextSet();
            if (!next) return false;
            next.played.push(next.seed); keep(againKey(dailyState.day), next);
            return true;
        }
        function dayState() {  // while a Play again set is open: its own count, and no result until its last vote is saved
            var round = dailyState && dailyState.finished ? stored(againKey(dailyState.day), null) : null;
            if (!round || !round.seed) return dailyState;
            return Object.assign({}, dailyState, { done: Math.min(10, roundDone(round)), result_html: roundOpen(round, dailyState.day) ? null : dailyState.result_html });
        }
        // The next `n` cards this visit will deal, in order (the ones already on the deck first): the page asks /cards for their score
        // inputs ahead of time. Only Random and an unfinished Daily 10 know their order; anything else is empty.
        function upcoming(mode, n) {
            if (mode === 'infinite') return availablePool().slice(0, n).map(function (pair) { return { a: pair.a, b: pair.b, kind: 'pool' }; });
            if (mode !== 'daily' || !dailyState || dailyState.finished || !dailyState.pairs) return [];
            var done = new Set((dailyState.voted || []).concat(dailyState.skipped || []));
            return dailyState.pairs.filter(function (pair) { return !done.has(key(pair[0], pair[1])); }).slice(0, n)
                .map(function (pair) { return { a: pair[0], b: pair[1], kind: 'daily', day: dailyState.day }; });
        }
        function idle() { return queue().filter(pendingHere).length === 0; }  // every vote this visit made has been answered (an answered one leaves the queue before saved() runs)
        function shared(day, handle, seed) {
            day = day || nyDay();
            function find(value) { var result = value.results[handle]; return result && (!seed || seed === result.seed) ? result.result_html : null; }
            return data('results',day).then(find).then(function (html) {
                return html || primary.then(function (source) { return from(source,'results',day).then(find); });
            }).catch(function () { return null; });
        }
        // One more number column goes in the two places below marked 'columns'; a long heading takes class "num wide".
        // Board names share the lazy catalog description with the server-rendered rows.
        function rowName(row) {
            var href = '?c=' + encodeURIComponent(row.qid);
            return '<a class="board-name" href="' + href + '" data-info-for="' + escape(row.qid).replace(/"/g, '&quot;') + '" aria-expanded="false">' + escape(row.name) + '</a><button type="button" class="info" aria-label="About ' + escape(row.name).replace(/"/g, '&quot;') + '" aria-expanded="false" data-info-for="' + escape(row.qid).replace(/"/g, '&quot;') + '"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="9.5"/><path d="M12 11v6" stroke-linecap="round"/><circle cx="12" cy="7.6" r="0.6" fill="currentColor"/></svg></button><div class="info-text" role="tooltip" hidden data-lazy></div>';
        }
        if (window.eupoiiaPopover) window.eupoiiaPopover.provide = function (button) { return catalog(button.dataset.infoFor).then(function (row) { return row && row.info_html || ''; }); };
        function rowsTable(rows, players, mount, page, view, searching) {
            page = page || 1; var limit = 50, all = rows.length, shown = rows.slice((page - 1) * limit, page * limit), votesColumn = players;
            var html = '<table class="board"><thead><tr><th class="num">#</th><th>Name</th>' + (players ? (votesColumn ? '<th class="num">Votes</th>' : '') + '<th class="num wide">Foresight</th>' : '<th class="num">Rating</th><th class="num" title="wins, draws, losses">W–D–L</th><th class="num">Votes</th>') + '</tr></thead><tbody>';
            shown.forEach(function (row) {
                html += '<tr' + (players && boardKey && row.key === boardKey ? ' class="me"' : '') + '><td class="num">' + (row.rank == null ? '—' : row.rank) + '</td><td>';
                if (players) html += escape(row.name);
                else html += rowName(row);
                html += '</td>' + (players ? (votesColumn ? '<td class="num">' + Number(row.n) + '</td>' : '') + '<td class="num wide">' + (row.foresight == null ? '—' : Math.round(row.foresight)) + '</td>' : '<td class="num">' + Math.round(row.rating) + '</td><td class="num">' + row.wins + '–' + row.ties + '–' + row.losses + '</td><td class="num">' + row.votes + '</td>') + '</tr>';
            });
            if (!shown.length) html += '<tr><td colspan="' + (players ? (votesColumn ? 4 : 3) : 5) + '">' + (searching ? 'No matching names.'
                : !players ? 'No votes yet.' : (view === 'today' || view === 'daily-today') ? "No players have 5 votes in the Daily 10 yet." : 'No players have 5 votes yet.') + '</td></tr>';
            html += '</tbody></table>';
            if (all > limit) html += '<nav class="pagination" aria-label="Leaderboard pages"><button type="button" data-static-page="' + Math.max(1, page - 1) + '"' + (page <= 1 ? ' disabled' : '') + '>Previous</button><span>Page ' + page + ' of ' + Math.ceil(all / limit) + '</span><button type="button" data-static-page="' + (page + 1) + '"' + (page * limit >= all ? ' disabled' : '') + '>Next</button></nav>';
            mount.innerHTML = html + (players ? '<p class="note">Players appear after 5 votes.</p>' : '');
            mount.querySelectorAll('[data-static-page]').forEach(function (button) { button.addEventListener('click', function () { rowsTable(rows, players, mount, Number(button.dataset.staticPage), view, searching); }); });
        }
        // Older bundles can contain player rows that predate the five-vote display cutoff.
        function visiblePlayers(rows) { return rows.filter(function (row) { return Number(row.n) >= 5; }); }
        function visiblePlayerHtml(html, view) {
            var template = document.createElement('template'); template.innerHTML = html;
            template.content.querySelectorAll('table.board tbody').forEach(function (body) {
                body.querySelectorAll('tr').forEach(function (row) {
                    var cells = row.querySelectorAll('td');
                    if (cells.length >= 4 && Number(cells[2].textContent.trim()) < 5) row.remove();
                });
                if (!body.querySelector('tr')) {
                    var row = document.createElement('tr'), cell = document.createElement('td');
                    cell.colSpan = 4; cell.textContent = (view === 'today' || view === 'daily-today') ? 'No players have 5 votes in the Daily 10 yet.' : 'No players have 5 votes yet.';
                    row.appendChild(cell); body.appendChild(row);
                }
            });
            return template.innerHTML;
        }
        function board(container, players, view, math) {
            playersOpen = players;
            var alive = true, search, table = document.createElement('div'), control = document.createElement('div'), explanation = document.createElement('div'), note = document.createElement('p');
            table.innerHTML = players ? visiblePlayerHtml(container.innerHTML, view) : container.innerHTML; note.className = 'score-explainer note';
            container.replaceChildren(control, table, note, explanation);
            var rows = [], drawnFrom = current;
            function fill() { return data('top').then(function (top) {
                if (!alive) return;
                var part = players ? top.players[view] : top.contenders[view];
                if (!search) {
                    table.innerHTML = players ? visiblePlayerHtml(part.html, view) : part.html;
                    table.querySelectorAll('.score-method,.pagination').forEach(function (e) { e.remove(); });
                }
                explanation.innerHTML = (view === 'daily-today' ? '<p class="note">Counts today’s Daily 10 votes.</p>' : '') + part.explanation_html;
                // Public snapshots can still carry the older wording until the next API release.
                if (players) explanation.querySelectorAll('p').forEach(function (p) {
                    if (p.textContent.includes('Think of your votes as an investment.')) p.textContent = p.textContent.replace('Think of your votes as an investment.', 'Your votes are investments. As more votes change the ratings, a past pick can improve your score if the crowd moves toward it, or can also lower it if the crowd moves away.');
                });
                math(explanation);
                return data(players ? 'players_' + view : view === 'daily-today' ? 'contenders_daily-today' : 'contenders').then(function (full) {
                    if (!alive) return;
                    rows = players ? visiblePlayers(full.rows) : ['all', 'daily-today'].includes(view) ? full.rows : full.rows.filter(function (row) { return row.kind === view; });
                    if (search) { if (boardUpdate) boardUpdate(); return; }
                    function render(filtered, state) { if (alive) rowsTable(filtered, players, table, state && state.page || 1, view, !!(state && state.query)); }
                    search = window.eupoiiaSearch(control, { rows: rows, render: render });
                    boardUpdate = function () {
                        if (!alive) return;
                        var fresh = players && playerBoards && playerBoards[view];
                        if (fresh) rows = visiblePlayers(fresh);
                        search.setRows(rows);
                        var personal = players && personalScores && personalScores[view];
                        note.textContent = personal ? 'Your current score: ' + Number(personal.foresight).toFixed(2) + ' (' + personal.n + (personal.n === 1 ? ' vote' : ' votes') + '). Rankings and table scores update separately.' : '';
                    };
                    boardUpdate();
                });
            }).catch(function () { /* The pre-rendered board remains usable while its snapshot is unavailable. */ }); }
            // A board drawn from the bundle is filled again, in place, once a newer published snapshot arrives.
            var filled = fill();
            primary.then(function (fresh) {
                if (!drawnFrom || fresh.base !== base || fresh.manifest.revision === drawnFrom.manifest.revision) return;
                return filled.then(function () { if (alive) return fill(); });
            }).catch(function () {});
            return function () { alive = false; if (search) search.destroy(); };
        }
        // A contender's match-ups name each opponent as the leaderboard does, so the same preview opens there.
        function opponents(html) {
            var page = document.createElement('template'); page.innerHTML = html;
            page.content.querySelectorAll('.history td > a[href^="?c="]').forEach(function (link) {
                var name = document.createElement('template');
                name.innerHTML = rowName({ qid: new URLSearchParams(link.getAttribute('href')).get('c'), name: link.textContent });
                link.replaceWith(name.content);
            });
            return page.innerHTML;
        }
        function contender(qid) {
            return catalog(qid).then(function (row) { return row && row.detail_html ? opponents(row.detail_html) : '<p class="note">There is no such contender.</p>'; });
        }
        window.addEventListener('online', function () { paused = false; timer = null; flush(); });
        window.addEventListener('storage', function (event) { if (event.key === QUEUE) flush(); if (event.key === 'eupoiia-score-changed' && playersOpen) options.refresh(); });
        return { ready: ready, data: data, load: load, choose: choose, identity: identity, shared: shared, board: board, contender: contender,
            state: dayState, upcoming: upcoming, idle: idle, rememberDaily:rememberDaily, localDaily:localDaily, pendingDaily:pendingDaily, again: again, more: function () { return !!nextSet(); }, fillPool: fillPool, flush: flush };
    }
    window.eupoiiaStatic = { create: create, today: nyDay, mergeDaily: mergeDaily };
})();
