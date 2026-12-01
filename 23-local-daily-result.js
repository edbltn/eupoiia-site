// A pending Daily result uses the server's template and title table. Nothing here sends a vote.
(function () {
    'use strict';
    var RULE = 'post-vote-1796133223.830479';
    var memory = new Map();
    function read(key) {
        try {
            var raw = localStorage.getItem(key + '-' + RULE);
            if (raw) {
                var value = JSON.parse(raw);
                if (value && !Array.isArray(value) && typeof value === 'object' && Object.values(value).every(function (row) {
                    return row && row.score_rule === RULE;
                })) { memory.set(key, value); return value; }
                memory.delete(key); return {};
            }
        } catch (e) {}
        return memory.get(key) || {};
    }
    function write(key, value) { memory.set(key, value); try { localStorage.setItem(key + '-' + RULE, JSON.stringify(value)); } catch (e) {} }
    function pair(a,b) { return [a,b].sort().join('-'); }
    function entries(key) { return Object.fromEntries(Object.entries(read(key)).filter(function (row) { return row[1] && !row[1].void; })); }
    function record(key, meta, answer, confirmed) {
        if (!meta || !meta.a || !meta.b || !meta.op) return false;
        var rows = read(key), name = pair(meta.a,meta.b), prior = rows[name];
        if (prior && prior.op !== meta.op && (confirmed || Number(meta.created) < prior.created)) return false;
        if (prior && prior.void && prior.op === meta.op) return false;
        var score = answer && answer.score, vote = answer && answer.vote;
        var absolute = !!(vote && Number.isFinite(vote.winner_after) && Number.isFinite(vote.loser_after));
        var probability = score && score.breakdown && score.breakdown.probability_after;
        var gap = absolute ? vote.winner_after-vote.loser_after : Number.isFinite(probability) && probability > 0 && probability < 1 ? 400*Math.log10(probability/(1-probability)) : null;
        var valid = !!(score && vote && Number.isFinite(score.bits) && Number.isFinite(gap) && typeof vote.winner_name === 'string' && vote.winner_name.length > 0 && typeof vote.loser_name === 'string' && vote.loser_name.length > 0);
        var existing = Object.values(rows), first = existing.find(Boolean), firstSeed = first ? first.firstSeed : meta.seed;
        var position = prior ? prior.position : meta.seed === firstSeed ? Number(meta.position) : Math.max(9, ...existing.map(function (row) { return row.position || 0; })) + 1;
        rows[name] = {score_rule:RULE, op:meta.op, created:Number(meta.created), firstSeed:firstSeed, position:position, valid:valid,
            bits:valid ? score.bits : null, pick:valid ? vote.winner_name : '', other:valid ? vote.loser_name : '',
            winner_before:valid && absolute ? vote.winner_after : null, loser_before:valid && absolute ? vote.loser_after : null,
            gap_before:valid ? gap : null, derived_gap:valid && !absolute, tie:valid && !!vote.tie,
            dayVotes:score && score.day && Number.isFinite(score.day.votes) ? score.day.votes : 0,
            previous:confirmed ? null : prior && prior.op === meta.op ? prior.previous : prior && !prior.void ? prior : null};
        write(key, rows); return true;
    }
    function reject(key, op) {
        var rows = read(key), name = Object.keys(rows).find(function (name) { return rows[name].op === op; });
        if (!name) return;
        rows[name] = rows[name].previous || Object.assign({},rows[name],{void:true,previous:null}); write(key,rows);
    }
    function score(total,n) { return 100 / (1 + Math.pow(2, -12 * total / (n + 10))); }
    function roundedGap(gap) { var low = Math.floor(gap); return gap-low === .5 ? low + low%2 : Math.round(gap); }
    function summary(key, expected, dayScore) {
        var rows = Object.values(entries(key)).sort(function (a,b) { return a.position-b.position; });
        var n = Math.max(expected || 0, rows.length, ...rows.map(function (row) { return row.dayVotes || 0; }));
        if (!n || rows.length !== n || rows.some(function (row) { return !row.valid || !Number.isFinite(row.bits) || !Number.isFinite(row.gap_before) || (row.derived_gap ? row.winner_before !== null || row.loser_before !== null : !Number.isFinite(row.winner_before) || !Number.isFinite(row.loser_before)) || !Number.isFinite(row.position) || typeof row.pick !== 'string' || typeof row.other !== 'string'; })) return null;
        var value = dayScore && dayScore.votes === n && Number.isFinite(dayScore.after) && dayScore.after >= 0 && dayScore.after <= 100 ? dayScore.after : score(rows.reduce(function (sum,row) { return sum+row.bits; },0),n);
        var highlights = {contrarian:null, mainstream:null}, gaps = {};
        rows.forEach(function (row) {
            if (row.tie || row.gap_before === 0) return;
            var gap = Math.abs(row.gap_before), kind = row.gap_before < 0 ? 'contrarian' : 'mainstream';
            if (!(kind in gaps) || gap > gaps[kind] + 1e-9) { gaps[kind] = gap; highlights[kind] = {pick:row.pick,other:row.other,gap:roundedGap(gap),rating_gap:gap}; }
        });
        return Object.assign({foresight:value,n:n},highlights);
    }
    function render(data, day, seed) {
        var template = document.getElementById('daily-result-template'), titles = document.getElementById('daily-result-titles');
        if (!data || !template || !titles) return null;
        var card = template.content.firstElementChild.cloneNode(true), whole = Math.round(data.foresight);
        var title = JSON.parse(titles.textContent).find(function (row) { return row[0] <= whole && whole <= row[1]; });
        if (!title) return null;
        card.dataset.day = day; card.dataset.seed = seed || '';
        card.querySelector('.number').textContent = whole; card.querySelector('.title').textContent = title[2]; card.querySelector('.description').textContent = title[3];
        var blocks = card.querySelectorAll('.score-factoids > div'), values = {};
        ['contrarian','mainstream'].forEach(function (kind,index) {
            var value = data[kind];
            if (!value) { if (blocks[index]) blocks[index].remove(); return; }
            var signedGap = (Number.isFinite(value.rating_gap) ? value.rating_gap : value.gap) * (kind === 'contrarian' ? -1 : 1);
            values[kind+'_preferred'] = signedGap >= 0 ? value.pick : value.other;
            values[kind+'_less_preferred'] = signedGap >= 0 ? value.other : value.pick;
            var percent = Math.round(100 / (1 + Math.pow(10, -Math.abs(signedGap) / 400)));
            values[kind+'_percent'] = percent >= 100 ? 'over 99' : String(percent);
            ['pick','other','gap'].forEach(function (field) { values[kind+'_'+field] = String(value[field]); });
        });
        var walker = document.createTreeWalker(card,NodeFilter.SHOW_TEXT), text;
        while ((text = walker.nextNode())) text.nodeValue = text.nodeValue.replace(/\[\[DAILY:([a-z_]+)\]\]/g,function (_,name) { return values[name] || ''; });
        var section = card.querySelector('.score-factoids'); if (section && !section.children.length) section.remove();
        return card;
    }
    window.eupoiiaDailyResult = {score:score,record:record,reject:reject,entries:entries,summary:summary,render:render};
})();
