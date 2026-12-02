// Say "today" where a Daily 10 day is the reader's own today. One check (isToday), a few wordings, one mark.
//
// The mark:   <time datetime="2026-12-01" data-day-label="short">Dec 1, 2026</time>
// Its text is what a reader without scripts sees, and what everyone sees on any other day (empty: the date). On the
// reader's own calendar date the text becomes the wording its label names. A mark with an empty datetime takes the
// day of the nearest data-day ancestor (a result card). Marks are found wherever they are, also in nodes added later,
// and are checked again at the reader's midnight and whenever the page comes back into view.
//
// In a sentence built here:   eupoiiaDay.write(node, 'Done for {mid|this day}.', day)
//
// The Daily 10 day rolls over on New York time; "today" is the reader's own date (Eric, Dec 1). Text frozen when it is
// made (link previews, their titles and pictures) keeps the date, because its reader's date is not known.
(function () {
    'use strict';
    var WORDINGS = {
        short: 'Today',                      // a label on its own, or the start of a sentence
        mid: 'today',                        // inside a sentence
        title: 'Today’s Daily 10',           // the start of a sentence
        'title-mid': 'today’s Daily 10'      // inside a sentence
    };
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var MARK = 'time[data-day-label]', DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

    function two(n) { return (n < 10 ? '0' : '') + n; }
    function localDay(now) {  // the reader's calendar date, in the browser's own time zone
        now = now || new Date();
        return now.getFullYear() + '-' + two(now.getMonth() + 1) + '-' + two(now.getDate());
    }
    function isToday(day, now) { return DAY.test(day || '') && day === localDay(now); }
    function longDay(day) {  // 2026-11-20 → Nov 20, 2026, as the server's long_day writes it
        var parts = DAY.exec(day || '');
        return parts && MONTHS[parts[2] - 1] ? MONTHS[parts[2] - 1] + ' ' + Number(parts[3]) + ', ' + Number(parts[1]) : day || '';
    }
    function label(day, wording, otherwise, now) {
        return isToday(day, now) && WORDINGS[wording] ? WORDINGS[wording] : otherwise || longDay(day);
    }

    function dayOf(mark) {
        var holder = mark.getAttribute('datetime') ? null : mark.closest('[data-day]');
        return holder ? holder.getAttribute('data-day') : mark.getAttribute('datetime');
    }
    function show(mark) {
        if (!mark.hasAttribute('data-day-other')) mark.setAttribute('data-day-other', mark.textContent);
        var text = label(dayOf(mark), mark.getAttribute('data-day-label'), mark.getAttribute('data-day-other'));
        if (mark.textContent !== text) mark.textContent = text;
    }
    function refresh(root) {
        root = root && root.querySelectorAll ? root : document;
        if (root.matches && root.matches(MARK)) show(root);
        root.querySelectorAll(MARK).forEach(show);
    }
    function mark(day, wording, otherwise) {
        var element = document.createElement('time');
        element.setAttribute('datetime', day || ''); element.setAttribute('data-day-label', wording);
        element.textContent = otherwise || ''; show(element);
        return element;
    }
    // A sentence with its days marked: each {wording|text on any other day} names `day` (or, given a list, its own).
    function write(node, sentence, day) {
        var parts = String(sentence).split(/\{([a-z-]+)(?:\|([^{}]*))?\}/), place = 0;
        node.textContent = '';
        for (var i = 0; i < parts.length; i += 3) {
            if (parts[i]) node.appendChild(document.createTextNode(parts[i]));
            if (i + 1 < parts.length) node.appendChild(mark(Array.isArray(day) ? day[place++] : day, parts[i + 1], parts[i + 2]));
        }
        return node;
    }

    window.eupoiiaDay = { WORDINGS: WORDINGS, localDay: localDay, isToday: isToday, longDay: longDay, label: label,
        mark: mark, write: write, refresh: refresh };
    if (typeof document === 'undefined') return;

    var timer;
    function again() {  // now, and at the reader's next midnight
        var now = new Date(), midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
        refresh();
        clearTimeout(timer); timer = setTimeout(again, Math.max(1000, midnight - now + 1000));
    }
    new MutationObserver(function (records) {
        records.forEach(function (record) {
            if (record.type === 'attributes') refresh(record.target);
            else record.addedNodes.forEach(function (node) { if (node.nodeType === 1) refresh(node); });
        });
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['datetime', 'data-day', 'data-day-label'] });
    // A page left open overnight: a sleeping tab's timer is late, so look again when the reader comes back.
    document.addEventListener('visibilitychange', function () { if (!document.hidden) again(); });
    window.addEventListener('focus', again);
    window.addEventListener('pageshow', again);
    again();
})();
