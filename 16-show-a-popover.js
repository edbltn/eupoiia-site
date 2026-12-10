// Shared popovers for header and card info buttons and leaderboard name links. Mouse hover and keyboard focus
// preview them; buttons pin on click, while phone board names navigate directly.
// Escape or a click outside closes the preview. A lazy box is filled on first open from eupoiiaPopover.provide.
// In a table (a leaderboard, a contender's match-ups) the preview is the lead's first sentence and its source.
(function () {
    'use strict';
    var current = null, attached = new WeakSet(), nextId = 0;

    function boxOf(button) {
        var id = button.getAttribute('aria-describedby'), named = id && document.getElementById(id);
        if (named) return named;
        var next = button.nextElementSibling, scope = button.closest('.name-line, td');
        return next && next.classList.contains('info-text') ? next : scope && scope.querySelector('.info-text');
    }

    // When the text has to be shorter than it is, the box ends at a whole line of .info-main with a short fade, and the source line
    // below it stays: never a line cut in half.
    function uncut(box) { var main = box.querySelector('.info-main'); if (main) { main.style.maxHeight = ''; main.classList.remove('cut'); } }
    function cut(box, room) {
        var main = box.querySelector('.info-main'), from = box.querySelector('.from');
        if (!main) { box.style.maxHeight = Math.max(80, room) + 'px'; return; }
        var chrome = box.offsetHeight - main.offsetHeight, budget = room - chrome;
        if (main.offsetHeight <= budget) return;
        var top = main.getBoundingClientRect().top, end = 0, range = document.createRange();
        range.selectNodeContents(main);
        Array.prototype.forEach.call(range.getClientRects(), function (r) { var bottom = r.bottom - top; if (r.height > 2 && bottom <= budget && bottom > end) end = bottom; });
        main.style.maxHeight = Math.max(end, 20) + 'px'; main.classList.add('cut');
    }

    // A box under a card's name or a board row's name is laid out here, in pixels from the card (or the row's cell): about 22rem
    // wide, centred under the icon, kept inside the card (or the table) and the screen, below the name unless that would run
    // past the card's bottom edge and there is room above it. Cards clip what hangs outside them, so it must fit inside.
    function place(button, box) {
        if (!box.classList.contains('info-text')) return;
        var parent = box.offsetParent || document.body, pr = parent.getBoundingClientRect();
        var card = button.closest('.card'), frame = (card || button.closest('table') || document.documentElement).getBoundingClientRect();
        var line = (button.closest('.name-line, td') || button).getBoundingClientRect(), at = button.getBoundingClientRect();
        var low = Math.max(frame.left, 0) + 6, high = Math.min(frame.right, document.documentElement.clientWidth) - 6;
        var width = Math.min(352, high - low);
        if (box.classList.contains('footnote')) {  // a footnote's box is as wide as its sentence, up to the same limit
            box.style.width = 'max-content';
            width = Math.min(width, Math.ceil(box.getBoundingClientRect().width));
        }
        box.style.width = width + 'px';
        box.style.maxHeight = ''; uncut(box);
        var left = Math.min(Math.max(at.left + at.width / 2 - width / 2, low), high - width);
        // Below the name if it fits above the vote buttons, else above the name if it fits there, else below (and scrolls).
        var buttons = card && card.querySelector('.buttons'), floor = (buttons ? buttons.getBoundingClientRect().top : frame.bottom) - 6;
        var height = box.offsetHeight, top = line.bottom + 4;
        if (card && top + height > floor) {
            if (line.top - 4 - height > frame.top + 6) top = line.top - 4 - height;
            else if (top + height > frame.bottom - 6) cut(box, Math.min(frame.bottom - 6 - top, frame.height - 12));
        }
        box.style.left = (left - pr.left - parent.clientLeft) + 'px';
        box.style.top = (top - pr.top - parent.clientTop) + 'px';
    }

    // A picture is an empty span carrying its address until its text is opened; then it becomes an img and loads.
    function draw(box) {
        box.querySelectorAll('.info-image[data-src]').forEach(function (span) {
            var img = document.createElement('img'); img.alt = span.dataset.alt || ''; img.decoding = 'async'; img.draggable = false;
            img.src = span.dataset.src; span.replaceWith(img);
        });
    }

    // Where the lead's first sentence ends. A stop doesn't count inside brackets ("[O.S. 5 March]"), after an initial, a
    // dotted or listed abbreviation ("S.A.", "Dr."), a one or two digit number ("1."), or so early that it can't be a sentence ("1. FC Köln"). When in doubt
    // the text runs on, so the preview never breaks off in the middle of a name or a date.
    var ABBREVIATIONS = 'mr mrs ms dr st jr sr prof mt ft fr gen col sen rep gov lt sgt capt rev hon vs etc ca no inc ltd co corp pp pl bros'.split(' ');
    function firstSentence(text) {
        var stop = /([.!?]["')\]”]*)\s+(?=[A-Z"“(])/g, found;
        while ((found = stop.exec(text))) {
            var sentence = text.slice(0, found.index + found[1].length);
            if (sentence.split(/[(\[]/).length > sentence.split(/[)\]]/).length || sentence.length < 25) continue;
            var word = text.slice(0, found.index + 1).replace(/[.!?]+$/, '').split(/[\s(\[]/).pop().toLowerCase();
            if (found[1][0] === '.' && (/^\p{L}$/u.test(word) || /^\d{1,2}$/.test(word) || word.indexOf('.') >= 0 || ABBREVIATIONS.indexOf(word) >= 0)) continue;
            return sentence;
        }
        return text;
    }
    function shorten(box) {
        var lead = box.closest('.board') && box.querySelector('.info-main p');
        if (!lead || !/[.!?]["')\]”]*$/.test(lead.textContent.trim())) return;  // a broken stored lead is shown whole
        while (lead.nextSibling) lead.nextSibling.remove();
        var text = firstSentence(lead.textContent);
        if (text !== lead.textContent) lead.textContent = text;
    }

    function attach(button) {
        var box = boxOf(button);
        if (!box || attached.has(button)) return;
        attached.add(button);
        if (button.classList.contains('board-name')) {
            if (!box.id) box.id = 'board-info-' + (++nextId);
            button.setAttribute('aria-describedby', box.id);
        }
        var boardName = button.classList.contains('board-name'), boardIcon = button.matches('.board td button.info');
        function activeTrigger() { return !(boardName && matchMedia('(max-width: 540px)').matches) && !(boardIcon && !matchMedia('(max-width: 540px)').matches); }
        var hovered = false, focused = false, pinned = false, dismissed = false, leaving = 0, filled = !box.hasAttribute('data-lazy');
        var self = {
            button: button, box: box,
            contains: function (node) { return button.contains(node) || box.contains(node); },
            near: function (e) {
                var a = button.getBoundingClientRect(), b = box.getBoundingClientRect();
                return e.clientY > a.bottom - 2 && e.clientY < b.top + 2 && e.clientX >= Math.min(a.left, b.left) - 6 && e.clientX <= Math.max(a.right, b.right) + 6;
            },
            hold: function () { clearTimeout(leaving); hovered = true; render(); },
            isHeld: function () { return hovered || !!leaving; },
            close: close
        };
        function fill() {
            if (filled) return;
            filled = true;
            var provide = window.eupoiiaPopover.provide, got = provide ? provide(button) : null;
            box.removeAttribute('data-lazy');
            Promise.resolve(got).then(function (html) {
                if (html) { box.innerHTML = html; shorten(box); draw(box); }
                else box.textContent = 'There is no summary here. Open the name for its matches.';
                place(button, box);
            }, function () { box.textContent = 'The summary could not be loaded. Try again in a moment.'; filled = false; box.setAttribute('data-lazy', ''); });
        }
        function render() {
            var open = pinned || (!dismissed && (hovered || focused)), opening = open && box.hidden;
            if (open && current && current !== self) current.close();
            box.hidden = !open;
            button.setAttribute('aria-expanded', open ? 'true' : 'false');
            // The box is placed once, as it opens. Hover, focus and a click each render again, and placing it again each time
            // moved it whenever anything it is placed against had changed in between (a scrollbar shrinking the page, the card
            // narrowing): it jumped as it was pinned. It is placed again only when the page is resized or its text arrives.
            if (open) { current = self; fill(); shorten(box); draw(box); if (opening) place(button, box); } else if (current === self) current = null;
        }
        function close() { pinned = false; dismissed = true; hovered = false; render(); }
        function enter(e) { if (!activeTrigger() || e.pointerType !== 'mouse' || box.hidden && e.currentTarget === box) return; clearTimeout(leaving); hovered = true; if (e.currentTarget === button) dismissed = false; render(); }
        // A short grace lets the mouse cross from the icon to the text without the preview closing.
        function leave(e) { if (!activeTrigger() || e.pointerType !== 'mouse') return; clearTimeout(leaving); leaving = setTimeout(function () { leaving = 0; hovered = false; render(); }, 200); }
        [button, box].forEach(function (el) { el.addEventListener('pointerenter', enter); el.addEventListener('pointerleave', leave); });
        button.addEventListener('focus', function () { if (!activeTrigger()) return; focused = button.matches(':focus-visible'); dismissed = false; render(); });
        button.addEventListener('blur', function () { focused = false; render(); });
        var touchActivation = false;
        button.addEventListener('pointerdown', function (e) { touchActivation = e.pointerType === 'touch'; });
        button.addEventListener('click', function (e) {
            if (button.classList.contains('board-name')) {
                if (!activeTrigger()) return;
                if (touchActivation && !pinned) { e.preventDefault(); pinned = true; dismissed = false; render(); }
                touchActivation = false;
                return;
            }
            if (pinned) { focused = false; close(); } else { pinned = true; dismissed = false; render(); }
        });
    }

    // The text hangs below the icon with a gap between them. While the preview is open, a mouse anywhere in the band
    // that joins the two (the icon's width to the text's) counts as still on them, so a slow move across the gap never closes it.
    document.addEventListener('pointermove', function (e) {
        if (e.pointerType !== 'mouse' || !current || current.box.hidden || !current.isHeld()) return;
        if (current.near(e)) current.hold();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && current && !current.box.hidden) current.close(); });
    document.addEventListener('pointerdown', function (e) { if (current && !current.box.hidden && !current.contains(e.target)) current.close(); });
    window.addEventListener('resize', function () { if (current && !current.box.hidden) place(current.button, current.box); });

    function scan(root) {
        (root || document).querySelectorAll('button.info, #name-info, a.board-name').forEach(attach);
    }
    window.eupoiiaPopover = { attach: attach, scan: scan, close: function () { if (current) current.close(); }, provide: null };
    scan();
    // Cards and board rows are drawn after the page loads, so new triggers are picked up as they appear.
    new MutationObserver(function (records) {
        records.forEach(function (r) { r.addedNodes.forEach(function (n) {
            if (n.nodeType !== 1) return;
            if (n.matches('button.info, #name-info, a.board-name')) attach(n); else scan(n);
        }); });
    }).observe(document.documentElement, { childList: true, subtree: true });
})();
