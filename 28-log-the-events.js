// Tell the service what a player saw and did with each pair, for the event store (97-log-the-events).
// An impression is one pair on top of the deck, with a random id. In order: pair_shown (dealt), pair_visible (its
// frame painted in a visible tab), first_interaction, drag_reversal (each change of direction in a drag),
// info_open / read_more_open / link_open, hidden (the tab went to the background), then vote, skip or abandon.
// This script only watches. 20-play-the-cards.js marks a card .dragging while it is dragged and .leaving with
// .leave-<choice> when it is voted on or skipped, and that is all this reads, so nothing here stands between a
// player and a vote. Events wait in memory and leave in batches by sendBeacon: 0.4 s after a pair is shown (with the
// previous pair's vote), 3 s after anything else, and when the tab is hidden or closed. No answer is read. Intervals come from performance.now(); the
// wall clock goes along so the service can line them up. The only ids sent are the ones a vote already sends.
(function () {
    'use strict';
    var game = document.getElementById('game'), deck = game && game.querySelector('.deck');
    if (!deck || !game.dataset.api || !window.MutationObserver || !window.crypto || !crypto.getRandomValues) return;
    if (typeof navigator.sendBeacon !== 'function' || !window.URLSearchParams || !window.performance) return;
    var url = game.dataset.api + '/events', self = document.currentScript;
    var pageVersion = (/[?&]v=([0-9a-f]{8})\b/.exec(self && self.src || '') || [])[1];
    var KIND = { pool: 'random', daily: 'daily10', link: 'link' }, PAGE = { infinite: 'random', daily: 'daily10', pair: 'link' };
    var KEYS = { ArrowLeft: 1, ArrowRight: 1, ArrowDown: 1, '=': 1, ' ': 1 };
    var waiting = [], size = 150, timer = 0, due = 0, cur = null, counted = 0;

    function randomId() {
        var bytes = crypto.getRandomValues(new Uint8Array(16)), text = '';
        for (var i = 0; i < 16; i++) text += (bytes[i] + 256).toString(16).slice(1);
        return text;
    }
    function tab() {  // the per-tab id the page already votes with
        if (window.cgiEarlyDeck && window.cgiEarlyDeck.tab) return window.cgiEarlyDeck.tab;
        try { return localStorage.getItem('cgi_tab') || sessionStorage.getItem('cgi_tab') || ''; } catch (e) { return ''; }
    }
    function send() {
        clearTimeout(timer); timer = 0;
        if (!waiting.length) return;
        var session = tab(), take = Math.min(size, waiting.length), batch, body, sent = false;
        if (!session) { waiting.splice(0, 150); return; }  // a window without storage has no id to vote under that this script can read
        try {
            var signedIn = document.cookie.match(/(?:^|; )cgi_session=([A-Za-z0-9_-]+)/);
            for (;;) {  // the service reads nothing past 64 KiB: a batch stays well under it
                batch = waiting.slice(0, take);
                body = new URLSearchParams({ session: session, sent: String(Date.now()), events: JSON.stringify(batch) });
                if (signedIn) body.set('auth', signedIn[1]);
                if (take === 1 || body.toString().length <= 48000) break;
                take = Math.ceil(take / 2);
            }
            sent = navigator.sendBeacon(url, body);
        } catch (e) { sent = false; }
        if (sent) { waiting.splice(0, batch.length); size = 150; }
        else if (take === 1 && size === 1) waiting.shift();  // one event the browser will not send: let it go
        else size = Math.max(1, Math.ceil(take / 2));  // refused (too much queued in the browser): fewer next time
        if (waiting.length) plan();
    }
    function plan(soon) {  // a pair just shown goes within half a second, so the service reads its ratings as they were
        var at = performance.now() + (soon ? 400 : 3000);
        if (timer && due <= at) return;
        clearTimeout(timer); due = at;
        timer = setTimeout(function () {
            if (window.requestIdleCallback) window.requestIdleCallback(send, { timeout: soon ? 300 : 1500 }); else send();
        }, soon ? 400 : 3000);
    }
    function log(name, impression, fields, at) {
        var now = performance.now(), when = at == null ? now : at;
        var event = { id: randomId(), e: name, imp: impression.id, t: Math.round(Date.now() - (now - when)),
            dt: Math.max(0, Math.round(when - impression.shown)), mode: impression.mode };
        if (impression.exp) { event.exp = impression.exp; event['var'] = impression.variant; }
        for (var key in fields) if (fields[key] != null && fields[key] !== '') event[key] = fields[key];
        waiting.push(event);
        if (waiting.length > 300) waiting.shift();
        plan(name === 'pair_shown');
    }

    function topCard() {
        if (deck.hasAttribute('data-pending')) return null;  // the bundled first frame, not yet dealt
        var card = deck.querySelector('.card:not(.leaving)');
        return card && card.querySelector('[data-choice]') ? card : null;
    }
    function qid(card, side) {
        var half = card.querySelector('.half-' + side);
        return card.dataset[side] || half && half.dataset.qid || '';
    }
    function keyOf(card) { return [card.dataset.kind || '', qid(card, 'a'), qid(card, 'b'), card.dataset.day || '', card.dataset.seed || ''].join('|'); }
    function sideOf(node) { return node.closest('.half-b') ? 'right' : node.closest('.half-a') ? 'left' : ''; }
    function place() {  // how many pairs this tab has been shown before this one
        var n = counted;
        try { n = Number(sessionStorage.getItem('eupoiia-pairs-shown')) || 0; sessionStorage.setItem('eupoiia-pairs-shown', String(n + 1)); } catch (e) {}
        counted = n + 1;
        return n;
    }

    var visible = window.IntersectionObserver ? new IntersectionObserver(function (entries) {
        var impression = cur;
        if (!impression || impression.visible || !entries.some(function (entry) { return entry.target === impression.card && entry.isIntersecting; })) return;
        painted(impression);
    }) : null;
    function painted(impression) {
        requestAnimationFrame(function () { requestAnimationFrame(function () {
            if (impression.visible || impression.done || document.visibilityState !== 'visible') return;
            impression.visible = true;
            if (visible) visible.disconnect();
            log('pair_visible', impression, {});
        }); });
    }
    function adopt(card) {  // the deck draws the same pair again as a new element: still the same impression
        cur.card = card;
        card.dataset.imp = cur.id;  // 22-static-data.js sends it with the vote, so the saved vote joins this impression
        if (cur.exp) card.dataset.imparm = cur.exp + ':' + cur.variant; else delete card.dataset.imparm;
        if (cur.visible) return;
        if (visible) { visible.disconnect(); visible.observe(card); } else painted(cur);
    }
    function begin(card, key) {
        var mode = KIND[card.dataset.kind] || (card.dataset.day ? 'daily10' : PAGE[game.dataset.mode] || 'random');
        cur = { id: randomId(), key: key, card: card, mode: mode, shown: performance.now(), visible: false, first: false, done: false,
            reversals: 0, opens: 0, hides: 0, down: null, acted: null, clicked: null, dragged: 0, swiped: -1e9, drag: null };
        // The experiment variant: a Random pair's is the one whose pool it was dealt from; any other pair's is this browser's.
        var arm = mode === 'random' ? String(card.dataset.arm || '').split(':') : null, mine = window.eupoiiaExperiment;
        if (arm ? arm.length === 2 : mine && mine.id) { cur.exp = arm ? arm[0] : mine.id; cur.variant = arm ? arm[1] : mine.variant; }
        log('pair_shown', cur, { l: qid(card, 'a'), r: qid(card, 'b'), pos: place(), pv: pageVersion,
            sv: card.dataset.sv || (mode === 'daily10' ? 'daily10-v0' : mode === 'link' ? 'link' : 'unversioned'),
            seed: mode === 'daily10' ? card.dataset.seed : card.dataset.sseed,
            day: card.dataset.day, dpos: card.dataset.day && card.dataset.position !== undefined ? Number(card.dataset.position) : null }, cur.shown);
        adopt(card);
    }
    function first(impression, kind, at) {
        if (impression.first) return;
        impression.first = true;
        log('first_interaction', impression, { kind: kind }, at);
    }
    function recent(mark, within) { return mark && performance.now() - mark.at < within ? mark.kind : ''; }
    function finish(impression) {
        impression.done = true;
        var classes = impression.card.classList, now = performance.now(), acted = impression.acted;
        var choice = classes.contains('leave-a') ? 'left' : classes.contains('leave-b') ? 'right' : classes.contains('leave-tie') ? 'tie' : '';
        // A tap or a button press is stamped at its pointer-down, which may be a while before the click.
        var input = now - impression.dragged < 250 || now - impression.swiped < 1000 ? 'swipe' : acted && (acted.kind !== 'key' || now - acted.at < 250) ? acted.kind : 'button';
        first(impression, input === 'swipe' ? 'drag_start' : input, acted ? acted.at : impression.down);
        if (choice) log('vote', impression, { choice: choice, input: input, rev: impression.reversals, op: impression.card.dataset.scoreOp });
        else log('skip', impression, { input: input, rev: impression.reversals });
    }
    function sync(records) {
        try {
            var card = topCard(), key = card ? keyOf(card) : '';
            if (cur && !cur.done) {
                if (cur.card.classList.contains('dragging')) { cur.dragged = performance.now(); first(cur, 'drag_start', cur.down); }
                (records || []).forEach(function (record) {  // an (i) opened, by a tap or by hovering
                    var node = record.target;
                    if (record.attributeName !== 'aria-expanded' || record.oldValue === 'true' || node.getAttribute('aria-expanded') !== 'true' || !cur.card.contains(node)) return;
                    first(cur, 'info_open', recent(cur.clicked, 400) ? cur.clicked.down : null);
                    if (cur.opens++ < 20) log('info_open', cur, { side: sideOf(node) });
                });
                if (cur.card !== card && cur.card.classList.contains('leaving')) finish(cur);
            }
            if (!card) return;
            if (cur && !cur.done && cur.key === key) { if (cur.card !== card) adopt(card); return; }
            if (cur && !cur.done) { cur.done = true; log('replaced', cur, {}); }  // another pair was dealt in its place, unanswered
            begin(card, key);
        } catch (e) { /* the log is never worth an error on the page */ }
    }
    new MutationObserver(sync).observe(deck, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['class', 'data-pending', 'aria-expanded'] });

    function inCard(event) { return cur && !cur.done && event.target && event.target.closest && cur.card.contains(event.target); }
    document.addEventListener('pointerdown', function (event) {
        if (inCard(event) && event.isPrimary) { cur.down = performance.now(); cur.drag = { x: event.clientX, way: 0 }; }
    }, { capture: true, passive: true });
    document.addEventListener('pointermove', function (event) {  // a change of direction: 12 px back from the furthest point
        if (!cur || cur.done || !cur.drag || !cur.card.classList.contains('dragging')) return;
        var drag = cur.drag, x = event.clientX;
        cur.dragged = performance.now();
        if (!drag.way) { if (Math.abs(x - drag.x) >= 12) { drag.way = x > drag.x ? 1 : -1; drag.x = x; } return; }
        if ((x - drag.x) * drag.way > 0) { drag.x = x; return; }
        if ((drag.x - x) * drag.way < 12) return;
        drag.way = -drag.way; drag.x = x; cur.reversals++;
        if (cur.reversals <= 20) log('drag_reversal', cur, { dir: drag.way > 0 ? 'right' : 'left' });
    }, { capture: true, passive: true });
    function let_go() {  // released while being dragged: a swipe, however long the finger rested first
        if (cur && !cur.done && cur.card.classList.contains('dragging')) cur.swiped = performance.now();
    }
    document.addEventListener('pointerup', let_go, { capture: true, passive: true });
    document.addEventListener('pointercancel', let_go, { capture: true, passive: true });
    document.addEventListener('keydown', function (event) {  // counted as an interaction only if the card then leaves
        if (cur && !cur.done && KEYS[event.key] && !event.repeat) cur.acted = { kind: 'key', at: performance.now() };
    }, { capture: true, passive: true });
    document.addEventListener('click', function (event) {
        if (!inCard(event)) return;
        var target = event.target, at = cur.down == null ? performance.now() : cur.down;
        var pressed = !!target.closest('[data-choice], .share'), pointer = event.detail !== 0;
        var kind = target.closest('.info') ? 'info_open' : target.closest('.half > .picture, .half h3') && pointer ? 'tap'
            : target.closest('a[href]') ? 'link_open' : target.closest('summary') ? 'read_more_open' : pressed ? 'button' : 'tap';
        cur.clicked = { kind: kind, at: performance.now(), down: at };
        if (kind === 'tap' || kind === 'button') cur.acted = { kind: kind, at: at };
        if (kind !== 'info_open') first(cur, kind, at);  // an (i) counts once it has opened
    }, { capture: true, passive: true });
    function followed(event) {  // after the page's own handlers: a tap on the picture is a vote, never a link
        var link = inCard(event) && event.target.closest('a[href]');
        if (event.type === 'auxclick' && event.button !== 1) return;  // only the middle button opens a link
        if (!link || event.defaultPrevented || cur.opens++ >= 20) return;
        var href = link.href || '';
        log('link_open', cur, { side: sideOf(link), target: /wikidata\.org\//.test(href) ? 'wikidata'
            : link.classList.contains('picture') || /\/File:|Special:FilePath/.test(href) ? 'picture' : /wikipedia\.org\//.test(href) ? 'wikipedia' : 'website' });
    }
    document.addEventListener('click', followed);
    document.addEventListener('auxclick', followed);
    deck.addEventListener('toggle', function (event) {
        if (inCard(event) && event.target.open && cur.opens++ < 20) log('read_more_open', cur, { side: sideOf(event.target) });
    }, true);
    // The experiment variant this browser is in, once per page and again if it changes (98-run-experiments): a visit
    // counts for its variant even when the player leaves before another pair is dealt.
    var told = '';
    function assigned() {
        try {
            var mine = window.eupoiiaExperiment, name = mine && mine.id ? mine.id + ':' + mine.variant : '';
            if (!name || name === told) return;
            told = name;
            log('assigned', { id: randomId(), shown: performance.now(), mode: PAGE[game.dataset.mode] || 'random', exp: mine.id, variant: mine.variant }, {});
            plan(true);
        } catch (e) {}
    }
    var dailyFailuresSent = 0;
    function dailyLoadFailure() {
        while (dailyFailuresSent < (window.eupoiiaDailyLoadFailures || 0)) {
            dailyFailuresSent++;
            log('daily_load_error', { id: randomId(), shown: performance.now(), mode: 'daily10' }, { pv: pageVersion });
        }
    }
    window.addEventListener('eupoiia-daily-load-error', dailyLoadFailure);
    dailyLoadFailure();
    window.addEventListener('eupoiia-experiment', assigned);
    assigned();
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') { if (cur && !cur.done && cur.hides++ < 5) log('hidden', cur, {}); send(); }
        else if (cur && !cur.done && !cur.visible && cur.card.isConnected) adopt(cur.card);
    });
    window.addEventListener('pagehide', function () {
        if (cur && !cur.done) { log('abandon', cur, { rev: cur.reversals }); cur.done = true; }
        send();
    });
    window.addEventListener('pageshow', function (event) { if (event.persisted) { cur = null; sync(); } });
    sync();
})();
