// Every page of the section runs this script; #game's data-mode says which page it is:
// - infinite: matchups as a feed of cards, one at a time. A card has two halves and its own buttons: swipe
//   left (or ←, or the left button) votes for the left one, right for the right one, up (or ↓, or Skip)
//   skips, and Draw (or = or space) is a tie. The next two are loaded ahead, and their tickets are kept in
//   localStorage, so the same pairs come back after a visit to the leaderboard.
// - daily: the Daily 10, the same cards with a progress bar, then the result in a modal.
// - pair: a shared card first, then the Daily 10 it came from, or infinite mode.
// - board, players, result: the tables, and a shared Daily 10 result.
// Players sign in with email or Bluesky. A signed-out voter is on the leaderboard under a funny name;
// signing in lets them pick a username (required for email, optional for Bluesky, which shows its
// @handle without one).
// The first-party sign-in cookie stays out of public snapshots and
// persistent vote queues. Static pages send credentials in form bodies; older pages retain their headers.
// A signed-out tab has a per-tab id so its eligible votes can join the account when it signs in.
(async function () {
    'use strict';
    if (window.eupoiiaHandoff) await window.eupoiiaHandoff;
    var game = document.getElementById('game');
    if (window.eupoiiaHandoffFailed) {
        var prompt = document.createElement('p'); prompt.className = 'note'; prompt.textContent = 'Please sign in to continue.';
        game.before(prompt);
    }
    var api = game.dataset.api;
    var mode = game.dataset.mode;
    var accountDaily = null;
    var randomLink = document.querySelector('.tab-group .sub-tabs a[href="' + game.dataset.home + '"]');
    if (randomLink) randomLink.href = game.dataset.home + '?mode=random';
    var query = new URLSearchParams(location.search);
    var defaultMode = mode === 'infinite' && !query.toString();
    if (mode === 'infinite' && !query.has('mode') && query.get('d') && query.get('seed')) mode = 'daily';
    if (mode === 'infinite' && query.get('mode') === 'daily') mode = 'daily';
    var early = window.cgiEarlyDeck;
    var day = query.get('d') || query.get('daily') || '';
    var seed = query.get('seed') || '';
    var staticMode = !!(game.dataset.staticBase && window.eupoiiaStatic), staticClient;

    var home = game.dataset.home;
    var publicHome = game.dataset.publicHome || new URL(home, location.href).href;
    function cookie(name, value, seconds) {
        document.cookie = name + '=' + value + '; Path=' + home + '; Max-Age=' + seconds + '; SameSite=Lax' +
            (location.protocol === 'https:' ? '; Secure' : '');
    }
    cookie('cgi_player', '', 0);  // the old anonymous cookie: gone
    function sessionToken() {
        var found = document.cookie.match(/(?:^|; )cgi_session=([A-Za-z0-9_-]+)/);
        return found ? found[1] : '';
    }
    var tab = (function () {
        if (early) return early.tab;
        var id = null;
        try {
            id = localStorage.getItem('cgi_tab');
            if (!id) { try { id = sessionStorage.getItem('cgi_tab'); } catch (e) {} }
            if (!id) id = crypto.randomUUID();
            localStorage.setItem('cgi_tab', id);
            try { sessionStorage.setItem('cgi_tab', id); } catch (e) {}
        } catch (e) { id = crypto.randomUUID(); }
        return id;
    })();

    function offline() {
        return '<p class="note">Couldn\'t reach the server. Reload the page to try again.</p>';
    }

    // A drain retries the same body/ticket/op for up to 20 s; each connection has a 10 s limit.
    function send(path, options) {
        options = Object.assign({}, options);
        if (staticMode) {
            options.method = options.method || 'POST';
            var form = new URLSearchParams(options.body || '');
            if (!form.has('session')) form.set('session', tab);
            if (sessionToken()) form.set('auth', sessionToken());
            options.body = form;
        } else {
            var who = { 'X-Session': tab };
            if (sessionToken()) who['X-Auth'] = sessionToken();
            options.headers = Object.assign(who, options.headers);
        }
        var deadline = Date.now() + 20000, requestToken = sessionToken();
        function attempt() {
            var controller = new AbortController();
            var timer = setTimeout(function () { controller.abort(); }, Math.min(10000, Math.max(1, deadline - Date.now())));
            return fetch(api + path, Object.assign({}, options, { signal: controller.signal }))
                .finally(function () { clearTimeout(timer); })
                .then(function (response) {
                    if (response.status !== 503) return response;
                    if (path === '/votes') {
                        var waitingForm = new URLSearchParams(options.body || '');
                        if (requestToken === sessionToken() && waitingForm.get('kind') === 'daily') {
                            dailyWaitingDay = waitingForm.get('day');
                            if (dailyPrediction && dailyPrediction.card.dataset.day === dailyWaitingDay)
                                staticNotice('Your vote is waiting for the server. It will save automatically.','drain');
                        }
                        if (window.eupoiiaScore) window.eupoiiaScore.failed(waitingForm.get('op'));
                    }
                    var wait = Math.max(250, (Number(response.headers.get('Retry-After')) || 1) * 1000);
                    if (Date.now() + wait >= deadline) return response;
                    return new Promise(function (resolve) { setTimeout(resolve, wait); }).then(attempt);
                });
        }
        return attempt();
    }

    function get(path) {
        var request;
        if (staticMode && path === '/me') {
            request = send(path, { body: new URLSearchParams({context:'static', day:day || window.eupoiiaStatic.today(), seed:seed,
                p:query.get('p') || '', daily:defaultMode || mode === 'daily' || mode === 'pair' && day ? '1' : '',
                board:mode === 'players' ? query.get('board') || 'today' : ''}) });
        } else if (early && early.request && early.path === path) {
            request = early.request.then(function (response) {
                return response.status === 503 ? send(path) : response;
            });
            early.request = null;
        } else request = send(path);
        return request.then(function (response) {
            if (!response.ok && response.status !== 400 && response.status !== 409 && response.status !== 429) throw new Error(response.status);
            return response.text();
        });
    }

    // Sharing a card copies a public URL immediately, preserving the tap's clipboard permission.
    function publicShare(form) {
        var target = new URL('pair/', publicHome);
        target.searchParams.set('p', form.p);
        if (form.daily) target.searchParams.set('daily', form.daily);
        if (form.seed) target.searchParams.set('seed', form.seed);
        return target.href;
    }
    function legacyCopy(url) {
        var active = document.activeElement, x = window.scrollX, y = window.scrollY;
        var selection = window.getSelection(), ranges = [];
        if (selection) for (var i = 0; i < selection.rangeCount; i++) ranges.push(selection.getRangeAt(i).cloneRange());
        var field = document.createElement('textarea');
        field.value = url; field.readOnly = true; field.tabIndex = -1; field.setAttribute('aria-hidden', 'true');
        field.style.cssText = 'position:fixed;left:-10000px;top:0;width:1px;height:1px;font-size:16px;';
        document.body.appendChild(field);
        try {
            field.focus({ preventScroll: true }); field.select(); field.setSelectionRange(0, field.value.length);
            if (!document.execCommand('copy')) throw new Error('Copy refused');
        } finally {
            field.remove();
            if (active && active.isConnected) active.focus({ preventScroll: true });
            if (selection) { selection.removeAllRanges(); ranges.forEach(function (range) { selection.addRange(range); }); }
            window.scrollTo({ left: x, top: y, behavior: 'instant' });
        }
    }
    function copyNotice(where, message) {
        clearTimeout(where.copyTimer); where.textContent = message;
        where.copyTimer = setTimeout(function () { where.textContent = ''; }, 2500);
    }
    function shareLink(form, where) {
        var copied;
        try {
            var url = publicShare(form);
            try {
                copied = navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(url) : Promise.reject(new Error('Clipboard unavailable'));
            } catch (error) { copied = Promise.reject(error); }
            return Promise.resolve(copied).catch(function () { legacyCopy(url); })
                .then(function () { copyNotice(where, 'Link copied'); })
                .catch(function () { copyNotice(where, "Couldn't copy link. Try again."); });
        } catch (error) { copyNotice(where, "Couldn't copy link. Try again."); return Promise.resolve(); }
    }

    // A result is shared as a challenge link. The service makes it: a random id it resolves to the name and score.
    function shareChallenge(form, where) {
        var link = send('/share', { method: 'POST', body: new URLSearchParams({ kind: 'result', day: form.day }) })
            .then(function (response) { if (!response.ok) throw new Error(response.status); return response.json(); })
            .then(function (answer) { if (!answer.url) throw new Error('No link'); return answer.url; });
        var copied;
        clearTimeout(where.copyTimer); where.textContent = 'Copying link…';
        try {
            // The tap's clipboard permission outlasts the request only when the clipboard is handed the promise itself.
            copied = window.ClipboardItem && navigator.clipboard && navigator.clipboard.write
                ? navigator.clipboard.write([new ClipboardItem({ 'text/plain': link.then(function (url) { return new Blob([url], { type: 'text/plain' }); }) })])
                : Promise.reject(new Error('Clipboard items unavailable'));
        } catch (error) { copied = Promise.reject(error); }
        return Promise.resolve(copied)
            .catch(function () { return link.then(function (url) { return navigator.clipboard.writeText(url); }); })
            .catch(function () { return link.then(legacyCopy); })
            .then(function () { copyNotice(where, 'Link copied'); })
            .catch(function () { copyNotice(where, "Couldn't copy link. Try again."); });
    }

    // Maths assets start only after a leaderboard has reached a painted frame.
    var mathsReady;
    function boardMath(root) {
        requestAnimationFrame(function () { requestAnimationFrame(function () {
            if (!root.querySelector('[data-tex]')) return;
            performance.mark('leaderboard-list-painted');
            if (!mathsReady) mathsReady = new Promise(function (resolve, reject) {
                performance.mark('leaderboard-maths-requested');
                var css = document.createElement('link'); css.rel = 'stylesheet'; css.href = home + 'katex/katex.min.css';
                document.head.appendChild(css);
                var script = document.createElement('script'); script.async = true; script.src = home + 'katex/katex.min.js';
                script.onload = resolve; script.onerror = reject; document.head.appendChild(script);
            });
            mathsReady.then(function () {
                root.querySelectorAll('[data-tex]').forEach(function (element) {
                    if (element.dataset.mathDone) return;
                    window.katex.render(element.dataset.tex, element, { displayMode: true, throwOnError: false });
                    element.dataset.mathDone = 'true';
                });
            }).catch(function () { /* The literal formula text remains readable if the asset is unavailable. */ });
        }); });
    }

    // One account state drives the header, mobile disclosure and result sign-in actions.
    var account = document.querySelector('.account'), signInRow = document.getElementById('sign-in-row');
    var accountMenu = document.querySelector('.account-menu'), accountPanel = document.getElementById('account-panel');
    var accountToggle = document.getElementById('account-toggle');
    var accountIcon = accountToggle && accountToggle.querySelector('svg') ? accountToggle.querySelector('svg').cloneNode(true) : null;
    var returningToAccount = !!new URLSearchParams(location.hash.slice(1)).get('email') || (!!query.get('login') && query.get('login') !== 'failed');
    // The panel is drawn from authState alone: 'loading' (the "who am I" answer is on its way, for at most LOADING_MS),
    // 'out' (the sign-in links, always) or 'in' (the account and Sign out). `step` is the one form a person opened on top
    // of that: '' | 'email' | 'inbox' | 'name' | 'error'. Nothing else decides what the panel shows.
    var authState = returningToAccount || sessionToken() ? 'loading' : 'out', step = '';
    var currentPlayer = null, signInProviders = [], emailForm, nameForm, inboxBox, failedSignIn, loadingNote, noSignIn;
    var LOADING_MS = 4000, loadingTimer = 0;
    var returnModal = null, deferredAuthResult = false, authEpoch = 0, accountRequest = 0, dismissedName = false;
    // A signed-out tab that has voted: {name: its funny name, votes}. The name is kept for this tab so it can be
    // suggested as a username right after signing in.
    var guest = null, guestLine = null, boardInvite = null, nameKind = '', nameAsked = false;
    var usernames = window.eupoiiaUsername;
    function funnyName() {
        if (guest && guest.name) return guest.name;
        try { return sessionStorage.getItem('cgi_funny') || ''; } catch (e) { return ''; }
    }
    // iOS Safari turns a tap on plain text into a click only when the element itself listens for one, so each
    // sign-in line gets a listener of its own; the page's click handler below does the work.
    function hearsTaps(line) { line.onclick = line.onclick || function () {}; }
    function inviteLine(where) {  // Show the player name without promising a leaderboard row.
        where.replaceChildren();
        if (guest && guest.name) {
            var name = document.createElement('strong'); name.textContent = guest.name;
            where.append("Your player name is ", name, '. ');
        }
        if (where === guestLine) { where.append('Sign in to pick a username.'); return; }  // the buttons are just below
        var open = document.createElement('button'); open.type = 'button'; open.className = 'text-link';
        open.dataset.signIn = 'open'; open.textContent = 'Sign in';
        where.append(open, ' to pick a username.');
    }
    function menuOpen(open, focus) {
        if (!accountMenu) return;
        accountMenu.classList.toggle('is-open', open);
        if (accountToggle) accountToggle.setAttribute('aria-expanded', String(open));
        authViews();
        if (focus) {
            var first = accountPanel.querySelector('input:not([hidden]), [data-sign-in], .sign-out');
            if (first) first.focus();
        }
    }
    function publicName(player) {
        return player && player.name || '';  // the server always stores a name or a pseudonym
    }
    // Result HTML may have been generated before the account response arrived.  Only an
    // own completion gets this local identity; a shared result always keeps its owner's copy.
    function showScoreIdentity(card) {
        if (!card) return;
        // The marker distinguishes our local identity from any owner information in a shared result.
        var identity = card.querySelector('[data-score-identity]');
        if (card.hasAttribute('data-shared-result') || !currentPlayer) {
            if (identity && !(identity.hasAttribute('data-funny-name') && !card.hasAttribute('data-shared-result'))) identity.remove();
            return;
        }
        if (identity) identity.removeAttribute('data-funny-name');
        if (!identity) {
            identity = document.createElement('p'); identity.className = 'score-identity';
            identity.dataset.scoreIdentity = '';
            card.insertBefore(identity, card.firstChild);
        }
        identity.replaceChildren();
        if (currentPlayer.avatar) {
            var avatar = document.createElement('img'); avatar.src = currentPlayer.avatar; avatar.alt = '';
            avatar.className = 'score-avatar'; avatar.referrerPolicy = 'no-referrer'; identity.append(avatar);
        } else if (accountIcon) {
            var fallback = accountIcon.cloneNode(true); fallback.classList.add('score-avatar'); identity.append(fallback);
        }
        var name = document.createElement('strong'); name.textContent = publicName(currentPlayer); name.title = publicName(currentPlayer);
        identity.append(name);
    }
    function refreshScoreIdentities() {
        document.querySelectorAll('.result-card').forEach(showScoreIdentity);
    }
    function authViews() {
        if (!accountMenu) return;
        accountMenu.dataset.authState = authState; accountMenu.dataset.step = step;
        var out = authState === 'out' && !step, open = accountMenu.classList.contains('is-open');
        var resultActions = document.querySelector('.modal:not([hidden]) [data-auth-actions]');
        document.querySelectorAll('[data-auth-actions]').forEach(function (actions) { actions.hidden = !out; });
        document.querySelectorAll('.sign-in-invite').forEach(hearsTaps);
        // The links are in the panel whenever it is open and signed out; an open result already offers them, so only
        // the panel's copy waits until the panel itself is opened.
        if (signInRow) signInRow.hidden = !out || !signInRow.childNodes.length || (!!resultActions && !open);
        if (guestLine) guestLine.hidden = signInRow.hidden;
        if (boardInvite) boardInvite.hidden = !out || !(guest && guest.name) || !signInProviders.length;
        if (account) account.hidden = authState !== 'in' || step === 'name';
        if (loadingNote) loadingNote.hidden = authState !== 'loading' || !!step;
        if (noSignIn) noSignIn.hidden = !out || !!(signInRow && signInRow.childNodes.length);
        if (emailForm) emailForm.hidden = step !== 'email';
        if (nameForm) nameForm.hidden = step !== 'name';
        if (inboxBox) inboxBox.hidden = step !== 'inbox';
        if (failedSignIn) failedSignIn.hidden = step !== 'error';
    }
    function showStep(next) { step = next; authViews(); }
    if (accountPanel) {
        loadingNote = document.createElement('p'); loadingNote.className = 'account-loading'; loadingNote.dataset.authLoading = '';
        loadingNote.setAttribute('aria-live', 'polite'); loadingNote.hidden = true;
        var spinner = document.createElement('span'); spinner.className = 'account-spinner'; spinner.setAttribute('aria-hidden', 'true');
        loadingNote.append(spinner, 'Checking your sign-in…'); accountPanel.append(loadingNote);
        noSignIn = document.createElement('p'); noSignIn.className = 'account-none'; noSignIn.hidden = true;
        noSignIn.textContent = "Sign-in isn't available right now. Try again in a minute."; accountPanel.append(noSignIn);
    }
    function broadcastAccount() {
        try { localStorage.setItem('cgi-auth-update', Date.now() + ':' + Math.random()); } catch (e) {}
    }
    function cookieValue(name) {
        var found = document.cookie.match(new RegExp('(?:^|; )' + name + '=([A-Za-z0-9_-]+)'));
        return found ? found[1] : '';
    }
    function emailBinding() {
        var value = cookieValue('cgi_email_binding');
        if (!value) {
            var bytes = new Uint8Array(32); crypto.getRandomValues(bytes);
            value = Array.from(bytes).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
        }
        cookie('cgi_email_binding', value, 30 * 60);
        return value;
    }
    function formField(form, labelText, id, type, max) {
        var label = document.createElement('label'); label.htmlFor = id; label.textContent = labelText;
        var input = document.createElement('input'); input.id = id; input.name = type === 'email' ? 'email' : 'name';
        input.type = type; input.required = true; if (max) input.maxLength = max;
        input.autocomplete = type === 'email' ? 'email' : 'nickname';
        form.append(label, input); return input;
    }
    function formNote(form, text, id) {
        var note = document.createElement('p'); note.className = 'field-help'; note.textContent = text;
        if (id) note.id = id;
        form.append(note); return note;
    }
    function formButton(text, action, type) {
        var button = document.createElement('button'); button.type = type || 'button'; button.className = 'btn';
        button.textContent = text; if (action) button.addEventListener('click', action); return button;
    }
    function cancelSignIn(restore) {
        ++authEpoch;
        if (step === 'name') {
            dismissedName = true;
            if (nameKind === 'offer' && currentPlayer && currentPlayer.offer_username) keepHandle().catch(function () {});  // closing it is "no, thanks"
        }
        showStep(''); menuOpen(false);
        if ((restore !== false || deferredAuthResult) && returnModal && returnModal.querySelector('.result-card')) {
            returnModal.hidden = false; authViews();
            var first = returnModal.querySelector('[data-sign-in]') || returnModal.querySelector('.modal-box'); if (first) first.focus({ preventScroll: true });
        } else if (restore !== false && accountToggle && accountToggle.offsetParent) accountToggle.focus();
        returnModal = null; deferredAuthResult = false;
    }
    function hideResultForSignIn() {
        var dialog = document.querySelector('.modal:not([hidden])');
        if (dialog) { returnModal = dialog; deferredAuthResult = false; dialog.hidden = true; }
    }
    function showInbox(message) {
        if (!inboxBox) {
            inboxBox = document.createElement('div'); inboxBox.className = 'email-sign-in-form email-inbox';
            var note = document.createElement('p'); note.setAttribute('role', 'status'); inboxBox.append(note);
            inboxBox.append(formButton('Change email', function () { emailSignIn(); }),
                            formButton('Cancel', function () { cancelSignIn(); }));
            accountPanel.append(inboxBox);
        }
        inboxBox.querySelector('[role="status"]').textContent = message;
        showStep('inbox'); menuOpen(true);
    }
    function emailSignIn() {
        if (!signInProviders.some(function (p) { return p.name === 'email'; }) || !accountPanel) return;
        hideResultForSignIn();
        if (!emailForm) {
            emailForm = document.createElement('form'); emailForm.className = 'email-sign-in-form';
            var input = formField(emailForm, 'Email address', 'signin-email', 'email', 254);
            formNote(emailForm, "We'll email you a sign-in link. If you're new, you'll pick a username next.");
            var submit = formButton('Send sign-in link', null, 'submit');
            var status = document.createElement('span'); status.setAttribute('role', 'status');
            emailForm.append(submit, formButton('Cancel', function () { cancelSignIn(); }), status);
            signInRow.insertAdjacentElement('afterend', emailForm);
            emailForm.addEventListener('submit', function (event) {
                event.preventDefault(); var epoch = ++authEpoch; submit.disabled = true; status.textContent = 'Sending…';
                var back = new URL(location.href); back.searchParams.delete('login'); back.hash = '';
                send('/auth/email/start', { method: 'POST', body: new URLSearchParams({ email: input.value,
                    binding: emailBinding(), session: tab, return: back.href }) })
                    .then(function (response) { if (!response.ok) throw new Error('email'); return response.json(); })
                    .then(function (answer) { if (epoch === authEpoch) showInbox(answer.message); })
                    .catch(function () { if (epoch === authEpoch) status.textContent = 'Enter a valid email address and try again.'; })
                    .finally(function () { submit.disabled = false; });
            });
        }
        showStep('email'); menuOpen(true); emailForm.querySelector('input').focus();
    }
    // One username form, three uses. 'required': an email account's first (the only other way out is to sign out);
    // 'offer': a new Bluesky account's optional one; 'change': later, from the account panel.
    // 'decline' only stops the one-time offer; 'keep' also drops a username, so it is sent only when the player
    // presses "Use @handle" on a username this page knows they have.
    function keepHandle(drop) {
        if (currentPlayer) currentPlayer.offer_username = false;
        return send('/auth/name', { method: 'POST', body: new URLSearchParams(drop ? { keep: '1' } : { decline: '1' }) });
    }
    function signOut() {
        send('/auth/logout', { method: 'POST' }).finally(function () { cookie('cgi_session', '', 0); broadcastAccount(); location.reload(); });
    }
    function askUsername(kind) {
        if (!accountPanel || !currentPlayer || !usernames) return;
        hideResultForSignIn();
        if (nameForm) nameForm.remove();
        nameKind = kind; nameAsked = false;
        var bluesky = currentPlayer.provider === 'bluesky', handle = currentPlayer.bluesky_handle || '';
        nameForm = document.createElement('form'); nameForm.className = 'email-sign-in-form name-sign-in-form'; nameForm.noValidate = true;
        if (kind === 'required') formNote(nameForm, "You're signed in. Pick a username to finish.").className = 'form-lead';
        else if (kind === 'offer') formNote(nameForm, "You're signed in as " + handle + ". Pick a username if you'd like one.").className = 'form-lead';
        var input = formField(nameForm, 'Username', 'account-username', 'text');
        input.autocapitalize = 'none'; input.spellcheck = false; input.setAttribute('autocorrect', 'off');
        input.setAttribute('aria-describedby', 'account-username-help account-username-status');
        formNote(nameForm, usernames.helper, 'account-username-help');
        var status = document.createElement('p'); status.className = 'field-status'; status.id = 'account-username-status';
        status.setAttribute('role', 'status'); nameForm.append(status);
        var submit = formButton('Save username', null, 'submit'); nameForm.append(submit);
        if (kind === 'required') nameForm.append(formButton('Sign out', signOut));
        else {
            if (bluesky && (kind === 'offer' || currentPlayer.chosen)) {
                nameForm.append(formButton((currentPlayer.chosen ? 'Use ' : 'Keep ') + handle, function () {
                    var had = currentPlayer.chosen;
                    keepHandle(!!had).then(function () { if (had) { broadcastAccount(); location.reload(); } }, function () {});
                    nameKind = ''; if (!had) cancelSignIn();
                }));
            }
            if (kind === 'change') nameForm.append(formButton('Cancel', function () { cancelSignIn(); }));
        }
        accountPanel.append(nameForm);
        var checking = 0, timer = null;
        function say(text, bad) { status.textContent = text; input.setAttribute('aria-invalid', bad ? 'true' : 'false'); }
        // The same rule the server applies, at once; then, after a pause in typing, whether the name is free.
        function look() {
            var request = ++checking; clearTimeout(timer);
            if (!input.value.trim()) { say('', false); return; }
            var local = usernames.check(input.value);
            if (!local.ok) { say(local.message, true); return; }
            if (currentPlayer.chosen && local.name === currentPlayer.chosen) { say('This is your username now.', false); return; }
            say('Checking…', false);
            timer = setTimeout(function () {
                send('/auth/username/check', { method: 'POST', body: new URLSearchParams({ name: local.name }) })
                    .then(function (response) { return response.json(); })
                    .then(function (answer) { if (request === checking) say(answer.ok ? 'Available.' : answer.message || "That username isn't available.", !answer.ok); })
                    .catch(function () { if (request === checking) say('', false); });  // saving still checks
            }, 300);
        }
        input.addEventListener('input', look);
        nameForm.addEventListener('submit', function (event) {
            event.preventDefault();
            var local = usernames.check(input.value);
            if (!local.ok) { ++checking; clearTimeout(timer); say(local.message, true); input.focus(); return; }
            ++checking; clearTimeout(timer); submit.disabled = true;
            send('/auth/name', { method: 'POST', body: new URLSearchParams({ name: local.name }) })
                .then(function (response) { return response.json().then(function (answer) { return { ok: response.ok, answer: answer }; }, function () { return { ok: false, answer: {} }; }); })
                .then(function (saved) {
                    if (saved.ok) { broadcastAccount(); location.reload(); return; }
                    say(saved.answer.message || "That didn't save. Try again.", true); input.focus();
                })
                .catch(function () { say("That didn't save. Try again.", true); })
                .finally(function () { submit.disabled = false; });
        });
        // Their funny name as a starting point; a username they already have when changing it.
        input.value = kind === 'change' ? currentPlayer.chosen || '' : currentPlayer.suggested || usernames.suggest(funnyName());
        showStep('name'); menuOpen(true); input.focus(); input.select(); look();
    }
    function signInLink(provider) {
        return api + '/auth/' + provider + '/start?session=' + encodeURIComponent(tab) + '&return=' + encodeURIComponent(location.href.split('?')[0] + location.search.replace(/[?&]login=[^&]*/, ''));
    }
    function blueskyButton(label) {
        var link = document.createElement('a'); link.className = 'btn sign-in-button bluesky-sign-in';
        link.dataset.signIn = 'bluesky'; link.href = signInLink('bluesky');
        var icon = document.createElement('img'); icon.src = home + 'bluesky-butterfly-white.svg';
        icon.alt = ''; icon.width = 20; icon.height = 20;
        var text = document.createElement('span'); text.textContent = label;
        link.append(icon, text); return link;
    }
    function retrySignIn() {
        if (!failedSignIn) return;
        var actions = failedSignIn.querySelector('.sign-in-actions'); actions.replaceChildren();
        if (signInProviders.some(function (p) { return p.name === 'email'; })) {
            var renew = formButton('Send a new link', emailSignIn); renew.classList.add('sign-in-button'); actions.append(renew);
        }
        if (signInProviders.some(function (p) { return p.name === 'bluesky'; })) actions.append(blueskyButton(failedSignIn.dataset.provider === 'bluesky' ? 'Try Bluesky sign-in again' : 'Sign in with Bluesky'));
    }
    var accountConfirmed = 0, displayCacheKey = 'cgi-account-display-v1';
    var defaultSignIn = [{name:'bluesky',label:'Bluesky'},{name:'email',label:'Email'}];
    function accountCredential(token) {
        return crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)).then(function (bytes) {
            return Array.from(new Uint8Array(bytes)).map(function (n) { return n.toString(16).padStart(2,'0'); }).join('');
        });
    }
    function cacheAccount(player, token) {
        if (!token || !player) { try { localStorage.removeItem(displayCacheKey); } catch (e) {} return; }
        // Public display fields only; a one-way fingerprint binds them to this cookie without storing it.
        var confirmed = accountConfirmed;
        var display = {name:player.name,handle:player.handle,provider:player.provider,avatar:player.avatar};
        accountCredential(token).then(function (stamp) {
            if (sessionToken() !== token || accountConfirmed !== confirmed) return;
            try { localStorage.setItem(displayCacheKey,JSON.stringify({credential:stamp,player:display})); } catch (e) {}
        }).catch(function () {});
    }
    // No answer in time, or one that is no answer at all: signed out, with the links. A session cookie is kept, since the
    // service never refused it; the next answer (the page regains focus, another tab signs in) can still sign them in.
    function giveUpLoading() {
        clearTimeout(loadingTimer);
        if (authState === 'loading') showAccount({player:null,sign_in:defaultSignIn}, false);
    }
    function paintKnownAccount() {
        var token = sessionToken(), confirmed = accountConfirmed;
        showAccount({player:null,sign_in:defaultSignIn}, true);  // the links are built at once; 'loading' only if a session or a sign-in is on its way
        if (authState === 'loading') loadingTimer = setTimeout(giveUpLoading, LOADING_MS);
        if (!token) return;
        var candidates = [];
        [displayCacheKey,'eupoiia-public-account-v1'].forEach(function (key) {
            try { var value = JSON.parse(localStorage.getItem(key)); if (value) candidates.push(value); } catch (e) {}
        });
        accountCredential(token).then(function (stamp) {
            if (sessionToken() !== token || accountConfirmed !== confirmed || authState !== 'loading') return;
            var cached = candidates.find(function (value) { return value.credential === stamp && value.player; });
            if (cached) showAccount({player:cached.player,sign_in:defaultSignIn}, true);  // the header's name only; the panel stays 'loading'
        }).catch(function () {});
    }
    function showAccount(me, provisional) {
        if (!account) return;
        var prior = currentPlayer; currentPlayer = me.player || null;
        // A provisional paint is never 'in': a name from the cache or a cookie is only the service's answer waiting to come.
        if (!provisional) authState = currentPlayer ? 'in' : 'out';
        if (!provisional) clearTimeout(loadingTimer);
        account.replaceChildren(); if (signInRow) signInRow.replaceChildren(); signInProviders = me.sign_in || [];
        if (currentPlayer) {
            if (currentPlayer.avatar) {
                var img = document.createElement('img'); img.src = currentPlayer.avatar; img.alt = ''; img.className = 'avatar'; img.referrerPolicy = 'no-referrer'; account.append(img);
            }
            var who = document.createElement('span'); who.className = 'account-name'; who.textContent = publicName(currentPlayer) ? 'Signed in as ' + publicName(currentPlayer) : 'Signed in'; who.title = publicName(currentPlayer);
            if (!provisional && usernames && currentPlayer.provider) {
                var change = formButton(currentPlayer.chosen ? 'Change username' : 'Pick a username',
                    function () { askUsername(currentPlayer.needs_name ? 'required' : currentPlayer.chosen || currentPlayer.provider !== 'bluesky' ? 'change' : 'offer'); });
                change.className = 'change-name'; account.append(who, change);
            } else account.append(who);
            account.append(formButton('Sign out', function () {}, 'button')); account.lastChild.className = 'sign-out';
            guest = null;
            // A username being typed stays open, unless the page asked for it and another tab has answered since.
            if (step === 'name' && nameAsked && !provisional && !currentPlayer.needs_name && !currentPlayer.offer_username) { nameAsked = false; step = ''; }
            if (step !== 'error' && step !== 'name') step = '';
            if (accountToggle) {
                accountToggle.replaceChildren(); accountToggle.setAttribute('aria-label', publicName(currentPlayer) ? 'Account: ' + publicName(currentPlayer) : 'Account');
                if (currentPlayer.avatar) {
                    var avatar = document.createElement('img'); avatar.src = currentPlayer.avatar; avatar.alt = ''; avatar.className = 'avatar'; avatar.referrerPolicy = 'no-referrer'; accountToggle.append(avatar);
                } else if (accountIcon) accountToggle.append(accountIcon.cloneNode(true));
                var label = document.createElement('span'); label.className = 'account-label';
                label.textContent = publicName(currentPlayer); label.title = publicName(currentPlayer); accountToggle.append(label);
            }
            if (!provisional && !dismissedName && step !== 'name') {
                if (currentPlayer.needs_name) { askUsername('required'); nameAsked = true; }
                else if (currentPlayer.offer_username) { askUsername('offer'); nameAsked = true; }
            }
        } else {
            if (!provisional && prior) step = '';
            if (accountToggle) {
                var words = authState === 'loading' ? 'Account' : 'Sign in';
                accountToggle.replaceChildren(); accountToggle.setAttribute('aria-label', words);
                if (accountIcon) accountToggle.append(accountIcon.cloneNode(true));
                var label = document.createElement('span'); label.className = 'account-label'; label.textContent = words; accountToggle.append(label);
            }
            guest = me.guest || guest;
            if (guest && guest.name) { try { sessionStorage.setItem('cgi_funny', guest.name); } catch (e) {} }
            if (signInRow && !guestLine) {
                guestLine = document.createElement('p'); guestLine.className = 'guest-line';
                signInRow.insertAdjacentElement('beforebegin', guestLine);
            }
            if (guestLine) inviteLine(guestLine);
            if (boardInvite) inviteLine(boardInvite);
            signInProviders.forEach(function (p) {
                if (p.name === 'bluesky') signInRow.append(blueskyButton('Sign in with Bluesky'));
                else if (p.name === 'email') {
                    var button = formButton('Sign in with email', null); button.className = 'btn sign-in-button email-sign-in';
                    button.dataset.signIn = 'email'; signInRow.append(button);
                } else if (p.name === 'x') {
                    var link = document.createElement('a'); link.className = 'sign-in-button'; link.href = signInLink('x'); link.textContent = 'Sign in with ' + p.label; signInRow.append(link);
                }
            });
        }
        refreshScoreIdentities(); retrySignIn(); authViews();
    }
    function loginFailure(message, provider) {
        if (!accountPanel) return;
        if (!failedSignIn) {
            failedSignIn = document.createElement('div'); failedSignIn.className = 'note account-error';
            var note = document.createElement('p'); note.setAttribute('role', 'status');
            var actions = document.createElement('div'); actions.className = 'sign-in-actions';
            failedSignIn.append(note, actions); accountPanel.append(failedSignIn);
        }
        failedSignIn.dataset.provider = provider || '';
        failedSignIn.querySelector('[role="status"]').textContent = message;
        showStep('error'); retrySignIn(); menuOpen(true);
    }
    function learnFunnyName() {  // after a signed-out tab's first vote, ask once what name it is listed under
        if (!currentPlayer && !(guest && guest.name) && !sessionToken()) refreshAccount(false);
    }
    function refreshAccount(reactive) {
        var request = ++accountRequest, prior = currentPlayer, requestToken = sessionToken();
        return get('/me').then(function (text) {
            if (request !== accountRequest) return;
            if (requestToken !== sessionToken()) return refreshAccount(reactive);
            var me = JSON.parse(text);
            if (!Object.prototype.hasOwnProperty.call(me,'player') || !Array.isArray(me.sign_in)) return giveUpLoading();
            var next = me.player; accountDaily = me.daily || null; accountConfirmed++;
            if (!next && requestToken) { cookie('cgi_session','',0); requestToken = ''; }
            showAccount(me); cacheAccount(next,requestToken);
            var known;
            if (staticClient) {
                var priorDaily = staticClient.state();
                known = staticClient.identity(me).then(function () {
                    if (requestToken !== sessionToken()) return;
                    if (sharedActive && sharedOwner && Object.prototype.hasOwnProperty.call(me,'shared_result')) {
                        sharedFromAccount = true; applyShared(me.shared_result && me.shared_result.html,false);
                    }
                    var nextDaily = staticClient.state();
                    if (!deck || busy || !picked) return;  // not picked yet: the first load() uses this account state
                    // The account's Daily 10 wins over this browser's. A Random card already on screen stays.
                    if ((mode === 'daily' || mode === 'pair' && day) &&
                        (nextDaily && (!priorDaily || priorDaily.seed !== nextDaily.seed || priorDaily.done !== nextDaily.done) ||
                         me.daily && me.daily.requested && (!priorDaily || priorDaily.seed !== me.daily.requested.seed))) load();
                });
            }
            if (reactive && ((prior && prior.handle) !== (next && next.handle) ||
                (prior && prior.name) !== (next && next.name) || (prior && prior.needs_name) !== (next && next.needs_name))
                && step !== 'name') location.reload();
            return known;
        }).catch(function () { giveUpLoading(); });
    }
    paintKnownAccount();
    if (query.get('login') === 'failed') loginFailure("Bluesky sign-in didn't finish. Try again.", 'bluesky');
    function exchangeCode(code) {
        return send('/auth/login', { method: 'POST', body: new URLSearchParams({ code: code }) })
            .then(function (r) { if (!r.ok) throw new Error('login'); return r.json(); })
            .then(function (answer) { cookie('cgi_session', answer.token, 30 * 24 * 3600); broadcastAccount(); });
    }
    var authenticated = (function () {
        var emailToken = new URLSearchParams(location.hash.slice(1)).get('email');
        if (emailToken) {
            history.replaceState(null, '', location.pathname + location.search);
            return send('/auth/email/redeem', { method: 'POST', body: new URLSearchParams({
                token: emailToken, binding: cookieValue('cgi_email_binding') }) })
                .then(function (response) {
                    return response.json().then(function (answer) {
                        if (!response.ok) {
                            var messages = {
                                used: 'This link was already used. Send a new one?',
                                expired: 'This link has expired. Send a new one?',
                                invalid: "This link isn't valid. Send a new one?"
                            };
                            loginFailure(messages[answer.error] || "This link couldn't be checked. Try again or send a new one.", 'email');
                            return null;
                        }
                        return answer;
                    });
                })
                .then(function (answer) { if (answer && !answer.already_signed_in) return exchangeCode(answer.code); })
                .catch(function () { loginFailure("This link couldn't be checked. Try again or send a new one.", 'email'); });
        }
        var code = query.get('login');
        if (!code) return Promise.resolve();
        query.delete('login');
        history.replaceState(null, '', location.pathname + (query.toString() ? '?' + query : '') + location.hash);
        if (code === 'failed') return Promise.resolve();
        return exchangeCode(code).catch(function () { loginFailure("Sign-in didn't finish. Try again."); });
    })();
    var accountKnown = authenticated.then(function () { return refreshAccount(false); }).catch(function () {});
    window.addEventListener('storage', function (event) { if (event.key === 'cgi-auth-update') authenticated.then(function () { refreshAccount(true); }); });
    window.addEventListener('focus', function () { authenticated.then(function () { refreshAccount(true); }); });
    window.addEventListener('pageshow', function (event) { if (event.persisted) refreshAccount(true); });
    document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && ((accountMenu && accountMenu.classList.contains('is-open')) || ['email','name','inbox','error'].includes(step))) {
            event.preventDefault(); event.stopImmediatePropagation(); cancelSignIn();
        } else if (event.key === 'ArrowDown' && accountToggle && event.target === accountToggle) {
            event.preventDefault(); menuOpen(true, true);
        }
    });
    document.addEventListener('click', function (event) {
        var prompt = event.target.closest('[data-sign-in]');
        // The whole line "Sign in to pick a username." is the control, not only its two underlined words.
        var invitation = !prompt && event.target.closest('.sign-in-invite');
        if (invitation) prompt = invitation.querySelector('[data-sign-in="open"]');
        if (accountToggle && accountToggle.contains(event.target)) {
            menuOpen(!accountMenu.classList.contains('is-open')); return;
        }
        // A click elsewhere closes the panel; a result that made way for it comes back.
        if (accountMenu && accountMenu.classList.contains('is-open') && !accountMenu.contains(event.target) && !prompt) cancelSignIn(returnModal ? undefined : false);
        if (event.target.closest('.sign-out')) signOut();
        if (prompt && prompt.dataset.signIn === 'bluesky') {  // a plain full-page redirect: the link itself, with where this page is now
            prompt.href = signInLink('bluesky');
        } else if (prompt) {
            event.preventDefault();
            if (prompt.dataset.signIn === 'open') {  // "Sign in to pick a username."
                hideResultForSignIn(); showStep(''); menuOpen(true, true);
                if (accountPanel && accountPanel.getBoundingClientRect().top < 0) window.scrollTo({ top: 0, left: 0, behavior: 'instant' });  // the panel is under the header
            }
            else if (prompt.dataset.signIn === 'email') emailSignIn();
        }
    });

    if (staticMode) {
        var bootstrapNode = document.getElementById('cgi-static-bootstrap');
        staticClient = window.eupoiiaStatic.create({base:game.dataset.staticBase, fallback:game.dataset.staticFallback,
            bootstrap:bootstrapNode ? JSON.parse(bootstrapNode.textContent) : null, home:home, tab:tab, token:sessionToken, send:send, deferCachedOwner:defaultMode,
            refresh:function () { refreshAccount(false); }, notice:staticNotice,
            saved:function (answer, item) {
                var token = sessionToken();
                function confirmed() {
                    if (token !== sessionToken()) return;
                    if (!item || item.form.choice !== 'skip') learnFunnyName();
                    var waiting = accountPanel.querySelector('.vote-error[data-drain-wait]');
                    if (waiting) waiting.remove();
                    if (!deck) return;
                    if (answer.counted_html) result.innerHTML = answer.counted_html;
                    if (answer.score && window.eupoiiaScore && (!item || item.op !== dailyResultOp)) window.eupoiiaScore.reconcile(answer, item && item.created, item && item.op);
                    prefetchScores();
                    var state = staticClient.state();
                    if (state && mode === 'daily') {
                        showProgress(state.done);
                        // While a vote is leaving, load() opens the result after the transition. Opening it here
                        // lets Play again deal a new set while choose() is still busy, silently swallowing its first vote.
                        if (state.result_html && !busy) take(state.result_html);
                    }
                }
                if (item && item.op === dailyResultOp) afterDailyPaint(confirmed);
                else confirmed();
            },
            identityChanged:function () { dailyWaitingDay = ''; if (dailyPrediction) { withdrawDailyPreview(dailyPrediction.op,true); } scorePreviews = new WeakMap(); previewGeneration++; scoring.generation++; scoring.data = null; scoring.covers = new Set(); scoring.pause = 0; if (window.eupoiiaScore) window.eupoiiaScore.clear(); prefetchScores(); },
            previewFailed:function (item, reason) {
                if (reason && reason.retry) {
                    if (reason.current !== false && item && item.form && item.form.kind === 'daily') {
                        dailyWaitingDay = item.form.day;
                        if (dailyPrediction && dailyWaitingDay === dailyPrediction.card.dataset.day) staticNotice('Your vote is waiting for the server. It will save automatically.','drain');
                    }
                } else { withdrawDailyPreview(item && item.op); scoring.data = null; scoring.covers = new Set(); scoring.pause = 0; ensureScores(); }  // not counted: the running state must not keep it
                if (window.eupoiiaScore) window.eupoiiaScore.failed(item && item.op);
            },
            refused:function (answer, item) {
                withdrawDailyPreview(item && item.op,true);
                scoring.data = null; scoring.covers = new Set(); scoring.pause = 0; ensureScores();  // not counted: the running state must not keep it
                if (window.eupoiiaScore) window.eupoiiaScore.failed(item && item.op);
                if (answer.reason === 'seed_conflict' && deck) {
                    startedNotice(item && item.form && item.form.day);
                    load();
                } else staticNotice(answer.message || "This vote couldn't be saved. Please try another card.");
            }});
    }
    function staticNotice(message, kind) {
        if (kind === 'drain' && dailyPrediction) {
            var waiting = dailyPrediction.card.querySelector('[data-daily-waiting]');
            if (!waiting) { waiting = document.createElement('p'); waiting.className = 'note'; waiting.dataset.dailyWaiting = ''; waiting.setAttribute('role','status'); dailyPrediction.card.appendChild(waiting); }
            waiting.textContent = message; return;
        }
        var note = accountPanel.querySelector('.vote-error');
        if (!note) { note = document.createElement('p'); note.className = 'note vote-error'; note.setAttribute('role','status'); accountPanel.append(note); }
        note.toggleAttribute('data-drain-wait', kind === 'drain');
        note.textContent = message; menuOpen(true);
    }

    function todayBoardNote(container, view) {  // the service's own board HTML names the first vote day; this page does not
        container.querySelectorAll('p.note').forEach(function (note) {
            if (note.textContent.startsWith('Counts votes from ') || note.textContent.trim() === 'No dated votes yet.') {
                if (view === 'daily-today') note.textContent = 'Counts today’s Daily 10 votes.';
                else note.remove();
            }
        });
    }

    if (mode === 'board') {
        if (query.get('c')) {
            if (staticClient) staticClient.contender(query.get('c')).then(function (html) { game.innerHTML = html; boardMath(game); });
            else get('/contender?c=' + encodeURIComponent(query.get('c'))).then(function (html) { game.innerHTML = html; boardMath(game); }, function () { game.innerHTML = offline(); });
            return;
        }
        var contenderBox = game.querySelector('.board-box'), contenderRequest = 0;
        function showContenders(which) {
            game.querySelectorAll('[data-board]').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.board === (which === 'person' || which === 'group' ? 'all' : which)); });
            if (showContenders.stop) showContenders.stop();
            if (staticClient) showContenders.stop = staticClient.board(contenderBox, false, which, boardMath);
            else { var request = ++contenderRequest; get('/leaderboard?board=' + which).then(function (html) { if (request === contenderRequest) { contenderBox.innerHTML = html; todayBoardNote(contenderBox, which); boardMath(contenderBox); } }); }
        }
        function contenderView() { return query.get('board') === 'daily-today' ? 'daily-today' : ['person', 'group'].includes(query.get('kind')) ? query.get('kind') : 'all'; }
        game.querySelectorAll('[data-board]').forEach(function (b) { b.addEventListener('click', function () { query.set('board', b.dataset.board); query.delete('kind'); history.pushState(null, '', '?' + query); showContenders(b.dataset.board); }); });
        window.addEventListener('popstate', function () { query = new URLSearchParams(location.search); showContenders(contenderView()); });
        showContenders(contenderView()); return;
    }
    if (mode === 'result') {  // Legacy static result pages now open the Daily 10 with the shared overlay.
        var legacy = new URL(home + 'daily-10/', location.href);
        if (day) legacy.searchParams.set('d', day);
        if (query.get('p')) legacy.searchParams.set('p', query.get('p'));
        if (seed) legacy.searchParams.set('seed', seed);
        legacy.hash = location.hash;
        location.replace(legacy.href); return;
    }
    if (mode === 'players') {  // the Players table: Daily 10 (the view is still named today in links and files) or All time
        var box = game.querySelector('.board-box'), boardRequest = 0;
        boardInvite = document.createElement('p'); boardInvite.className = 'sign-in-invite'; boardInvite.hidden = true;
        box.insertAdjacentElement('beforebegin', boardInvite); inviteLine(boardInvite); authViews();
        var showBoard = function (which) {
            game.querySelectorAll('[data-board]').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.board === which); });
            var request = ++boardRequest;
            if (staticClient) {
                if (showBoard.stop) showBoard.stop();
                showBoard.stop = staticClient.board(box,true,which,boardMath);
                return;
            }
            get('/players?board=' + which + '&page=' + encodeURIComponent(query.get('page') || '1') + '&day=' + encodeURIComponent(query.get('day') || ''))
                .then(function (html) { if (request === boardRequest) { box.innerHTML = html; todayBoardNote(box, which); boardMath(box); } },
                      function () { if (request === boardRequest) box.innerHTML = offline(); });
        };
        game.querySelectorAll('[data-board]').forEach(function (b) { b.addEventListener('click', function () { query.set('board', b.dataset.board); query.delete('page'); history.pushState(null, '', '?' + query); showBoard(b.dataset.board); }); });
        window.addEventListener('popstate', function () { query = new URLSearchParams(location.search); showBoard(['all', 'random', 'daily-today'].includes(query.get('board')) ? query.get('board') : 'today'); });
        if (staticClient) showBoard(['all', 'random', 'daily-today'].includes(query.get('board')) ? query.get('board') : 'today');
        else authenticated.then(function () { showBoard(['all', 'random', 'daily-today'].includes(query.get('board')) ? query.get('board') : 'today'); });
        return;
    }

    var deck = game.querySelector('.deck');
    var result = game.querySelector('.result');
    var modal = document.querySelector('.modal');
    var progress = game.querySelector('.progress');
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var KEEP = 'common-good-deck', HINTED = 'common-good-hinted';
    var sharedActive = false, deferredOwnResult = null, sharedFromAccount = false;
    var sharedOwner = mode === 'daily' ? query.get('p') : '';
    // A challenge link (?c=<id>): the service says who challenged and their score; the visitor plays the same ten.
    var challengeId = mode === 'daily' && /^[A-Za-z0-9_-]{16,64}$/.test(query.get('c') || '') ? query.get('c') : '';
    var challenge = null;  // {name, score, day}: kept for this tab, so the result can show both scores after a reload
    try { challenge = JSON.parse(sessionStorage.getItem('eupoiia-challenge')); } catch (error) {}
    if (!challenge || typeof challenge.name !== 'string' || typeof challenge.score !== 'number') challenge = null;
    var busy = false;  // one vote at a time: a fast double gesture can't spend two tickets
    // The deck is picked once a page load. Until then a card written into the page is an empty frame
    // (.deck[data-pending]) and can't be voted on; shown() ends that.
    var picked = false;
    var firstDealFrame = 0;
    function shown() {
        if (!deck.hasAttribute('data-pending') || firstDealFrame) return;
        // A DOM layout can precede WebKit's first rendering update by hundreds of ms.
        // Keep the bootstrap frame non-interactive until rendering has started; a real
        // matchup must be presented before its first input can start a score animation.
        firstDealFrame = requestAnimationFrame(function () {
            firstDealFrame = requestAnimationFrame(function () {
                firstDealFrame = 0; deck.removeAttribute('data-pending');
            });
        });
    }

    // localStorage can be missing or throw (a private window): then the page simply draws new pairs.
    function remember(key, value) { try { window.localStorage.setItem(key, value); } catch (e) { /* not kept */ } }
    function recall(key) { try { return window.localStorage.getItem(key); } catch (e) { return null; } }

    function cards() { return Array.prototype.slice.call(deck.querySelectorAll('.card:not(.leaving)')); }
    function top() { return cards()[0] || null; }
    var scorePreviews = new WeakMap(), previewGeneration = 0, previewBusy = false, previewPending = false;
    var dailyPrediction = null, dailyResultOp = '', dailyWaitingDay = '';
    // The browser works out a vote's numbers itself (21-score-a-vote.js) from what /cards sent for the cards it holds: both
    // contenders' Elo, the voter's totals and their earlier votes on those contenders. One request names the next BATCH cards
    // (10: a Daily 10's length, and about a minute of voting) and the page asks again when fewer than REFILL are covered, so the
    // next cards' numbers are in memory before the card is reached. Slightly stale Elo is fine: the vote still goes to /votes, and
    // the service's answer replaces what was shown (21-show-the-score-change.js reconcile). A card the browser cannot score
    // (a pair already voted on, the tenth Daily vote, a service whose stored ratings are not trusted) uses /score-preview as before.
    var BATCH = 10, REFILL = 5;
    var scoring = {data: null, covers: new Set(), busy: false, waiting: false, retrying: false, pause: 0, generation: 0, voted: 0};
    function pairKey(a, b) { return a < b ? a + '-' + b : b + '-' + a; }
    function cardPair(card) {
        return {a: card.dataset.a || card.querySelector('.half-a').dataset.qid, b: card.dataset.b || card.querySelector('.half-b').dataset.qid,
            kind: card.dataset.kind || (card.dataset.day ? 'daily' : 'link'), day: card.dataset.day || ''};
    }
    function upcomingCards() {  // the cards on the deck, then the ones this visit will deal next
        var list = [], seen = {};
        function add(pair) { var k = pairKey(pair.a, pair.b); if (!seen[k] && list.length < BATCH) { seen[k] = 1; list.push(pair); } }
        cards().forEach(function (card) { add(cardPair(card)); });
        if (staticClient && staticClient.upcoming) staticClient.upcoming(mode, BATCH).forEach(add);
        return list;
    }
    // `waiting` is true from the moment the page means to ask until the answer (or a failure): the service's preview does not run for
    // cards the browser is about to score, so a first load does not start the heavy request this replaces.
    function ensureScores() {
        scoring.waiting = false; scoring.retrying = false;
        if (!deck || !window.eupoiiaFormula || !window.eupoiiaScore || Date.now() < scoring.pause) return;
        var list = upcomingCards();
        if (!list.length) return;
        var covered = list.filter(function (pair) { return scoring.covers.has(pairKey(pair.a, pair.b)); }).length;
        if (scoring.covers.has(pairKey(list[0].a, list[0].b)) && covered >= Math.min(REFILL, list.length)) return;
        scoring.waiting = true;
        if (scoring.busy) return;
        if (staticClient && staticClient.idle && !staticClient.idle()) return;  // saved() asks again once the service has every vote
        var generation = scoring.generation, voted = scoring.voted, token = sessionToken();
        var wanted = list.map(function (pair) { return pair.kind === 'daily' ? {a: pair.a, b: pair.b, kind: 'daily', day: pair.day} : {a: pair.a, b: pair.b, kind: pair.kind === 'link' ? 'link' : 'pool'}; });
        scoring.busy = true;
        send('/cards', {method: 'POST', body: new URLSearchParams({pairs: JSON.stringify(wanted)})})
            .then(function (response) { if (!response.ok) throw new Error('cards'); return response.json(); })
            .then(function (data) {
                if (generation !== scoring.generation || token !== sessionToken()) return;  // another visitor: the finally below asks again
                if (voted !== scoring.voted) { scoring.retrying = true; setTimeout(ensureScores, 250); return; }  // a vote went out meanwhile: this answer predates it
                var trusted = data.exact && !data.truncated;  // untrusted ratings, or earlier votes left out: the service's preview is the honest source
                scoring.data = trusted ? data : null;
                scoring.covers = new Set(trusted ? data.cards.filter(function (c) { return !c.unknown && !c.standing; }).map(function (c) { return pairKey(c.a, c.b); }) : []);
                if (!trusted) scoring.pause = Date.now() + 60000;
            }).catch(function () { scoring.pause = Date.now() + 15000; })  // without it the page asks the service, as it always did
            .finally(function () {
                scoring.busy = false; scoring.waiting = scoring.retrying; markCovered();
                if (generation !== scoring.generation) ensureScores();
                previewOnTheService();  // never held back: the Daily's final card needs it at once, and it leaves out the cards still waiting for /cards
            });
    }
    function scoreHere(card, choice) {  // the answer the service would give a first vote on this card, or null
        if (!scoring.data || !window.eupoiiaFormula) return null;
        var pair = cardPair(card);
        if (!scoring.covers.has(pairKey(pair.a, pair.b))) return null;
        var names = {};
        [['a', pair.a], ['b', pair.b]].forEach(function (side) { var half = card.querySelector('.half-' + side[0]); names[side[1]] = half && half.dataset.name || ''; });
        return window.eupoiiaFormula.predict(scoring.data, {a: pair.a, b: pair.b, kind: pair.kind, day: pair.day, names: names}, choice);
    }
    function keepScores(answer, pair) {  // the vote just shown is part of the running state, so the next card builds on it
        var data = scoring.data, vote = answer.vote, daily = pair.kind === 'daily', shift = answer.shift;
        Object.keys(answer.ratings).forEach(function (qid) { data.ratings[qid] = answer.ratings[qid]; });
        data.voter.all.sum += answer.bits + shift.all; data.voter.all.n += 1;
        if (daily) {
            data.voter.daily.sum += answer.bits + shift.daily; data.voter.daily.n += 1;
            var today = data.voter.days[pair.day];
            if (today) { today.sum += answer.bits + shift.day; today.n += 1; }
        }
        data.own.push({w: vote.winner_qid, l: vote.loser_qid, tie: vote.tie ? 1 : 0, then: answer.score.breakdown.probability_before,
            mode: daily ? 'daily' : 'infinite', day: daily ? pair.day : null});
    }
    function markCovered() {  // data-preview-ready: this card's numbers are on hand, from the browser's inputs or the service's preview
        var daily = staticClient && staticClient.state();
        cards().forEach(function (card) {
            if (card.dataset.kind === 'daily' && daily && daily.done === 9) return;  // the tenth Daily result is the service's: ready when its preview arrives (below)
            if (scoring.covers.has(pairKey(cardPair(card).a, cardPair(card).b))) card.dataset.previewReady = '1';
        });
    }
    function prefetchScores() {
        markCovered();
        ensureScores();
        previewOnTheService();
    }
    function previewOnTheService() {  // the old /score-preview, now only for cards the browser cannot score
        if (!deck || !window.eupoiiaScore) return;
        var generation = ++previewGeneration;
        if (previewBusy) { previewPending = true; return; }
        var token0 = sessionToken(), daily0 = staticClient && staticClient.state();
        var offered = cards().slice(0,3).filter(function (card) {
            var final = card.dataset.kind === 'daily' && daily0 && daily0.done === 9;
            return final || !(scoring.waiting || scoring.covers.has(pairKey(cardPair(card).a, cardPair(card).b)));
        });
        if (!offered.length) return;
        var token = token0, daily = daily0;
        var batch = offered.map(function (card) {
            var pair = {a:card.dataset.a || card.querySelector('.half-a').dataset.qid,
                b:card.dataset.b || card.querySelector('.half-b').dataset.qid, kind:card.dataset.kind || (card.dataset.day ? 'daily' : 'link'),
                day:card.dataset.day || ''};
            // A full Daily result needs the whole population's scores. Request it only for the final choice.
            if (pair.kind === 'daily' && daily && daily.done === 9) { pair.seed = card.dataset.seed; pair.position = Number(card.dataset.position); }
            return pair;
        });
        if (!batch.length) return;
        previewBusy = true;
        send('/score-preview', {method:'POST', body:new URLSearchParams({pairs:JSON.stringify(batch)})})
            .then(function (response) { if (!response.ok) throw new Error('preview'); return response.json(); })
            .then(function (data) {
                if (generation !== previewGeneration || token !== sessionToken()) return;
                data.pairs.forEach(function (pair, i) {
                    var card = offered[i]; if (!card || !card.isConnected || !pair.outcomes) return;
                    ['a','b','tie'].forEach(function (choice) {
                        var outcome = pair.outcomes[choice];
                        if (!outcome || !outcome.daily || !outcome.daily.result_html) return;
                        var box = document.createElement('div'); box.innerHTML = outcome.daily.result_html;
                        outcome.dailyCard = box.querySelector('[data-finished]');
                    });
                    scorePreviews.set(card, pair.outcomes); card.dataset.previewReady = '1';
                    card.dataset.dailyPreviewReady = pair.outcomes.a && pair.outcomes.a.daily && pair.outcomes.a.daily.result_html ? '1' : '';
                });
            }).catch(function () {}) // preserve the ordinary queued-vote path if preview is unavailable
            .finally(function () { previewBusy = false; if (previewPending) { previewPending = false; prefetchScores(); } });
    }
    function showPictures(card) {
        if (!card) return;
        card.querySelectorAll('.picture img').forEach(function (picture) {
            picture.fetchPriority = 'high'; picture.loading = 'eager';
        });
    }
    function keepDeck() {  // only infinite mode keeps its queue; a Daily 10 is kept by the service
        if (mode === 'infinite' && !staticClient) remember(KEEP, cards().map(function (card) { return card.dataset.token; }).join(','));
    }

    function showProgress(done) {
        progress.hidden = false;
        progress.querySelector('span').style.width = (done * 10) + '%';
        progress.querySelector('.progress-label').textContent = done + ' / 10 done';
    }

    // A sentence that names a Daily 10 day: {wording|text on any other day}. 27-say-today.js says "today" on the reader's
    // own date, and keeps doing so past midnight. A page that loaded without it keeps the other-day text.
    function sayDay(node, sentence, when) {
        if (window.eupoiiaDay) window.eupoiiaDay.write(node, sentence, when);
        else node.textContent = sentence.replace(/\{[a-z-]+(?:\|([^{}]*))?\}/g, function (place, otherwise) { return otherwise || ''; });
        return node;
    }
    function doneNote(when) { var note = document.createElement('p'); note.className = 'note'; return sayDay(note, 'Done for {mid|this day}.', when || day).outerHTML; }
    function startedNotice(when) {
        sayDay(result, "You already started {title-mid|this day's Daily 10}. Your original set is kept.", when || day);
        sharedNotice("You already started {title-mid|this day's Daily 10}. Continue with your original set.", 'Continue your Daily 10', when);
    }
    function sharedNotice(message, label, when) {
        var card = modal.querySelector('[data-shared-result]');
        if (!card) return;
        var note = card.querySelector('.shared-notice');
        if (!note) { note = document.createElement('p'); note.className = 'note shared-notice'; card.insertBefore(note, card.querySelector('.actions')); }
        sayDay(note, message, when || day);
        var play = card.querySelector('[data-play-shared]'); if (play && label) play.textContent = label;
    }
    // A shared score never becomes the recipient's completion or changes their progress to ten.
    function showShared(card) {
        sharedActive = true;
        modal.querySelector('.modal-body').innerHTML = '';
        modal.querySelector('.modal-body').appendChild(card);
        modal.hidden = ['email', 'name', 'inbox', 'error'].includes(step);
        if (modal.hidden) { returnModal = modal; deferredAuthResult = true; }
        else modal.querySelector('.modal-box').focus({ preventScroll: true });
        authViews();
    }
    function sharedPlaceholder(text) {
        var card = document.createElement('div'); card.className = 'result-card'; card.dataset.sharedResult = '';
        var note = document.createElement('p'); note.className = 'note'; note.textContent = text;
        var play = document.createElement('button'); play.type = 'button'; play.className = 'btn'; play.dataset.playShared = ''; play.textContent = 'Play';
        card.append(note, play);
        return card;
    }
    function startChallenge() {
        sharedActive = true; showShared(sharedPlaceholder('Loading this challenge…'));
        var asked = staticMode ? send('/challenge', { body: new URLSearchParams({ c: challengeId }) })
            : send('/challenge?c=' + encodeURIComponent(challengeId));
        asked.then(function (response) { return response.ok ? response.json() : null; }).catch(function () { return null; }).then(function (found) {
            if (found && !found.own) {
                challenge = { name: found.name, score: found.score, day: found.day };
                try { sessionStorage.setItem('eupoiia-challenge', JSON.stringify(challenge)); } catch (error) {}
            }
            if (!sharedActive) return;  // dismissed while loading: the cards are already in play
            // Their own link: their own result, no challenge. The placeholder goes, so nothing can bring it back.
            if (found && found.own) { modal.querySelector('.modal-body').innerHTML = ''; closeResult(); return; }
            var fragment = document.createElement('div'); fragment.innerHTML = found && found.html || '';
            var card = fragment.querySelector('[data-shared-result]') || sharedPlaceholder('This challenge is unavailable.');
            var old = modal.querySelector('[data-shared-result]'), note = old && old.querySelector('.shared-notice');
            var label = note && old.querySelector('[data-play-shared]');
            showShared(card);
            if (note) sharedNotice(note.textContent, label && label.textContent);
        });
        return firstPick.then(function () { return load(); });
    }
    // On the visitor's own result for that day: their score beside the challenger's.
    function showChallengeScore(card) {
        var old = card.querySelector('.challenge-compare'); if (old) old.remove();
        if (!challenge || card.hasAttribute('data-shared-result') || card.dataset.day !== challenge.day) return;
        var score = card.querySelector('.score'), number = score && score.querySelector('.number');
        var mine = number ? number.textContent.trim() : '';
        if (!/^\d+$/.test(mine)) return;
        var line = document.createElement('p'); line.className = 'note challenge-compare';
        line.textContent = 'You scored ' + mine + '. ' + challenge.name + ' scored ' + challenge.score + '.';
        score.insertAdjacentElement('afterend', line);
    }
    function applyShared(html, waiting) {
        if (!sharedActive || !sharedOwner) return;
        var fragment = document.createElement('div'); fragment.innerHTML = html || '';
        var shared = fragment.querySelector('[data-shared-result]');
        if (!shared) {
            shared = document.createElement('div'); shared.className = 'result-card'; shared.dataset.sharedResult = '';
            var note = document.createElement('p'); note.className = 'note'; note.textContent = waiting ? 'Loading this shared result…' : 'This shared result is unavailable.';
            var play = document.createElement('button'); play.className = 'btn'; play.dataset.playShared = ''; play.textContent = 'Play to find out your own score';
            shared.append(note,play);
        }
        showShared(shared);
    }
    // A finished Daily can paint while its last card is still swiping away.
    function replaceDeck(html, keepLeaving) {
        Array.from(deck.children).forEach(function (node) {
            if (!keepLeaving || !node.classList.contains('leaving')) node.remove();
        });
        deck.insertAdjacentHTML('beforeend', html);
    }
    function afterDailyPaint(work) {
        return new Promise(function (resolve, reject) {
            requestAnimationFrame(function () { requestAnimationFrame(function () {
                setTimeout(function () { Promise.resolve().then(work).then(resolve,reject); }, 0);
            }); });
        });
    }
    function showDailyPreview(card, choice, cached, op) {
        var outcome = cached && cached[choice], html = outcome && outcome.daily && outcome.daily.result_html;
        var finished = outcome && outcome.dailyCard && outcome.dailyCard.cloneNode(true);
        if (!finished && html) { var box = document.createElement('div'); box.innerHTML = html; finished = box.querySelector('[data-finished]'); }
        if (finished && !finished.querySelector('.score .number')) finished = null;
        if (!finished && staticClient && staticClient.localDaily) {
            var state = staticClient.state();
            finished = staticClient.localDaily(card.dataset.day,state && state.seed || card.dataset.seed,outcome && outcome.score && outcome.score.day);
        }
        if (!finished) {
            finished = document.createElement('div'); finished.className = 'result-card';
            finished.innerHTML = '<p class="score"><span class="number">—</span> <span class="title"></span></p><p class="description">Calculating score…</p><p class="actions"><button type="button" class="btn" data-go-random>Go to Random mode</button></p>';
            var current = staticClient && staticClient.state();
            finished.dataset.finished = ''; finished.dataset.day = card.dataset.day; finished.dataset.seed = current && current.seed || card.dataset.seed;
        }
        presentDailyPreview(finished,op);
    }
    function presentDailyPreview(finished,op) {
        dailyResultOp = op;
        var identity = finished.querySelector('[data-score-identity]');
        if (!currentPlayer) {
            if (identity && funnyName()) { identity.dataset.funnyName = ''; identity.querySelector('strong').textContent = funnyName(); }
            else if (identity && !identity.textContent.trim()) identity.remove();
            var share = finished.querySelector('[data-share-result]'); if (share) share.remove();
        }
        var invite = finished.querySelector('[data-auth-actions]'); if (invite && (currentPlayer || !signInProviders.length)) invite.remove();
        if (invite) hearsTaps(invite);
        var number = finished.querySelector('.number');
        if (number && /^\d+$/.test(number.textContent.trim())) finished.dataset.localResult = op;
        finished.querySelectorAll('[data-play-again], [data-go-random], [data-share-result]').forEach(function (action) { action.disabled = true; });
        var rank = finished.querySelector('.rank');
        if (!rank) {
            var template = document.getElementById('daily-result-template');
            rank = template && template.content.querySelector('.rank').cloneNode(true);
            if (rank) finished.insertBefore(rank,finished.querySelector('.description'));
        }
        if (rank) { rank.textContent = '\u00a0'; rank.setAttribute('aria-hidden','true'); }
        finished.dataset.dailyPreview = op;
        showResult(finished);
        dailyPrediction = {op:op, card:finished};
        if (dailyWaitingDay === finished.dataset.day) staticNotice('Your vote is waiting for the server. It will save automatically.','drain');
    }
    function withdrawDailyPreview(op, close) {
        if (!dailyPrediction || dailyPrediction.op !== op) return;
        var card = dailyPrediction.card;
        card.querySelector('.number').textContent = '—';
        card.querySelector('.title').textContent = '';
        card.querySelector('.description').textContent = 'Calculating score…';
        card.removeAttribute('data-local-result');
        card.querySelectorAll('.score-factoids, .rank, .score-identity, .challenge-compare, [data-play-again], [data-share-result]').forEach(function (node) { node.remove(); });
        if (close) { modal.hidden = true; dailyPrediction = null; }
    }
    function showResult(card) {
        result.innerHTML = '';
        if (sharedActive) {
            deferredOwnResult = card; showProgress(10);
            var ownNumber = card.querySelector('.score .number'), ownScore = ownNumber ? ownNumber.textContent.trim() : '';
            if (challengeId) sharedNotice('You already played this one' + (/^\d+$/.test(ownScore) ? ' and scored ' + ownScore : '') + '.', 'See your result');
            else sharedNotice("You already finished {title-mid|this day's Daily 10}. Continue to see your saved result.", 'See your Daily 10', card.dataset.day);
            if (!top()) replaceDeck(doneNote(card.dataset.day), true);
            return;
        }
        modal.style.zIndex = '22';  // the result covers its departing ballot; ordinary deck CSS stays unchanged
        showScoreIdentity(card);
        showChallengeScore(card);
        // Play again needs another of the day's published sets: none on a page without the static data, or once all are played.
        var again = card.querySelector('[data-play-again]'); if (again && !card.hasAttribute('data-daily-preview') && !(staticClient && staticClient.more())) again.remove();
        var existing = dailyPrediction ? dailyPrediction.card : (!modal.hidden && dailyResultOp ? modal.querySelector('.modal-body .result-card') : null);
        if (existing && !card.hasAttribute('data-daily-preview') &&
            existing.dataset.day === card.dataset.day && existing.dataset.seed === card.dataset.seed) {
            var current = existing, focused = document.activeElement;
            var action = focused && ['data-play-again','data-go-random','data-share-result'].find(function (name) { return focused.hasAttribute(name); });
            current.replaceChildren.apply(current, Array.from(card.childNodes));
            Array.from(card.attributes).forEach(function (attr) { current.setAttribute(attr.name,attr.value); });
            current.removeAttribute('data-daily-preview'); current.removeAttribute('data-local-result');
            dailyPrediction = null; dailyWaitingDay = '';
            if (action && current.querySelector('[' + action + ']')) current.querySelector('[' + action + ']').focus({preventScroll:true});
            authViews(); showProgress(10);
            if (!top()) replaceDeck(doneNote(card.dataset.day), true);
            return;
        }
        modal.querySelector('.modal-body').innerHTML = '';
        modal.querySelector('.modal-body').appendChild(card);
        // A confirmed result drawn while its own "Sign in" line has the panel open stays behind the panel.
        var signingIn = returnModal === modal && accountMenu && accountMenu.classList.contains('is-open');
        modal.hidden = signingIn || ['email', 'name', 'inbox', 'error'].includes(step);
        if (modal.hidden) { returnModal = modal; deferredAuthResult = !signingIn; }
        else modal.querySelector('.modal-box').focus({ preventScroll: true });
        authViews();
        showProgress(10);
        if (!top()) replaceDeck(doneNote(card.dataset.day), true);
    }

    // Add the cards in a fragment to the back of the deck, and show what it says was counted or refused, the
    // Daily 10's progress, or its result.
    function take(html, op) {
        var box = document.createElement('div');
        box.innerHTML = html;
        box.querySelectorAll('.card').forEach(function (card) { deck.appendChild(card); });
        showPictures(top());
        var message = box.querySelector('.note:not(.result-card .note)');
        var slow = box.querySelector('[data-slow]');
        var now = box.querySelector('.progress-now');
        var finished = box.querySelector('[data-finished]');
        if (message && !message.closest('.card')) result.innerHTML = message.innerHTML;
        if (window.eupoiiaScore) window.eupoiiaScore.read(box, op);  // what the vote did to the score
        if (now) { mode = 'daily'; day = now.dataset.day; seed = now.dataset.seed || seed; showProgress(Number(now.dataset.done)); }
        if (finished) { mode = 'daily'; day = finished.dataset.day; seed = finished.dataset.seed || seed; showResult(finished); return; }
        if (!top()) {
            var waiting = staticClient && mode === 'daily' && staticClient.pendingDaily && staticClient.pendingDaily(day);
            if (!dailyPrediction && waiting) { presentDailyPreview(waiting.card,waiting.op); return; }
            if (dailyPrediction && dailyPrediction.card.dataset.day === day) {
                if (dailyPrediction.card.hasAttribute('data-local-result')) { result.textContent = ''; replaceDeck(doneNote(),true); }
                else replaceDeck('',true);  // without a number, retain the single honest Saving message
                return;
            }
            if (slow) deck.innerHTML = slow.outerHTML;
            else if (staticClient) { result.innerHTML = ''; var empty = document.createElement('p'); empty.className = 'note'; empty.textContent = message ? message.textContent : 'Saving your Daily 10 result…'; replaceDeck('', true); deck.appendChild(empty); }
            else deck.innerHTML = offline();
        }
        keepDeck(); prefetchScores();
    }

    function dropBallot(card, side) {  // the ballot on that side's button drops into its box
        var button = card && card.querySelector('[data-choice="' + side + '"]');
        if (reduced || !button) return;
        button.classList.remove('drop');
        void button.offsetWidth;  // restart the animation
        button.classList.add('drop');
    }

    // Vote 'a', 'b' or 'tie', or 'skip', on the top card (and only if `card`, when given, is still the top
    // one). Returns false if nothing was sent.
    function choose(choice, card, fromRelease) {
        card = card || top();
        if (!card || !card.querySelector('[data-choice]') || card !== top() || busy || !modal.hidden || deck.hasAttribute('data-pending')) return false;
        if (!fromRelease) clearGlow();  // keyboard/buttons reset feedback; a released swipe keeps its fade
        busy = true;
        var op = crypto.randomUUID().replace(/-/g, ''), cached = scorePreviews.get(card);
        var daily = staticClient && staticClient.state();
        var finalDailyChoice = card.dataset.kind === 'daily' && choice !== 'skip' && daily && daily.done === 9;
        // The numbers come from the browser's own working at once when it holds this card's inputs; else from the service's
        // preview, else the card says it is calculating.
        var here = choice !== 'skip' && !finalDailyChoice ? scoreHere(card, choice) : null;
        if (choice !== 'skip') scoring.voted++;
        if (here) keepScores(here, cardPair(card));
        var shown = here || (cached && cached[choice]);
        if (choice !== 'skip' && card.dataset.kind === 'daily' && staticClient && staticClient.rememberDaily) staticClient.rememberDaily(card,op,shown);
        card.dataset.scoreOp = op;
        var body = new URLSearchParams({ matchup: card.dataset.token });
        if (choice !== 'skip') body.set('choice', choice === 'tie' ? 'tie' : card.querySelector('.half-' + choice).dataset.qid);
        dropBallot(card, choice);
        // The card leaves (up for a skip or a draw, toward the chosen side for a vote) while the next one
        // comes up from below into its place (CSS: .card.leaving + .card). Reduced motion swaps in place.
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });  // back to the top: the next card starts under the header
        card.classList.add('leaving', 'leave-' + choice);
        if (choice !== 'skip' && !finalDailyChoice && window.eupoiiaScore)
            queueMicrotask(function () {
                if (shown && shown.score) window.eupoiiaScore.preview(shown, op);
                else window.eupoiiaScore.pending(op);
            });
        showPictures(top());
        card.style.transform = '';
        setTimeout(function () { cardSizes.unobserve(card); card.remove(); }, reduced ? 0 : 360);
        keepDeck();
        if (staticClient) {
            if (finalDailyChoice) showDailyPreview(card, choice, cached, op);
            var chosen = staticClient.choose(choice, card, op);
            var ready = finalDailyChoice ? chosen : Promise.all([chosen, new Promise(function (resolve) { setTimeout(resolve, reduced ? 0 : 360); })]);
            ready.then(function () { if (mode === 'pair') mode = day ? 'daily' : 'infinite'; return finalDailyChoice ? afterDailyPaint(function () { return load(undefined, true); }) : load(); })
                .catch(function () { withdrawDailyPreview(op); if (window.eupoiiaScore) window.eupoiiaScore.failed(op); staticNotice("This vote couldn't be kept. Please try again."); })
                .finally(function () { busy = false; });
            return true;
        }
        var token = card.dataset.token;
        send(choice === 'skip' ? '/skip' : '/vote', { method: 'POST', body: body, keepalive: true })
            .then(function (response) {
                // Refused (an expired or used ticket): ask for the deck again with that ticket first, so an
                // expired one comes back as a fresh ticket for the same pair and a used one is dropped.
                if (!response.ok && window.eupoiiaScore) window.eupoiiaScore.failed(op);
                if (response.status === 400) return response.text().then(function (html) { take(html); return load(token); });
                if (!response.ok && response.status !== 429) throw new Error(response.status);
                return response.text().then(function (html) {
                    busy = false;  // before the next card shows, so a quick tap on it counts
                    take(html, op);
                    if (choice !== 'skip' && response.ok) learnFunnyName();
                    if (mode === 'pair') { mode = 'infinite'; return load(); }  // a shared card, then infinite mode
                });
            })
            .catch(function () { if (window.eupoiiaScore) window.eupoiiaScore.failed(op); result.innerHTML = offline(); return load(token); })  // refill rather than let the deck run dry
            .then(function () { busy = false; });
        return true;
    }

    var staticLoad = 0;
    function load(first, keepLeaving) {
        picked = true;
        if (staticClient) {
            var request = ++staticLoad;
            return staticClient.load(mode,day,seed,query.get('p')).then(function (html) {
                if (request !== staticLoad) return;
                var current = staticClient.state();
                if (current && (mode === 'daily' || mode === 'pair' && day)) {
                    var changedSeed = seed && seed !== current.seed;
                    day = current.day; seed = current.seed;
                    if (changedSeed) {
                        if (mode === 'pair') mode = 'daily';
                        startedNotice();
                    }
                    showProgress(current.done);
                    // Keep the old-domain recovery page reloadable and safe for sign-in returns.
                    if (!sharedActive && mode === 'daily' && location.pathname !== home + 'stay/') {
                        query.delete('p'); query.delete('daily'); query.set('d',day); query.set('seed',seed);
                        history.replaceState(null,'',home+'daily-10/?'+query+location.hash);
                    }
                }
                replaceDeck('', keepLeaving); take(html); shown(); hint();
            }).catch(function () {  // say which thing failed: a link to a pair that doesn't exist, a day that is gone, or no connection
                if (request !== staticLoad) return;
                if (top() && !deck.hasAttribute('data-pending')) return;
                shown();
                var note = document.createElement('p'), latest = window.eupoiiaStatic.today(); note.className = 'note';
                if (navigator.onLine === false) note.textContent = "You're offline, and this page has no saved cards. Reconnect and reload.";
                else if (mode === 'pair') sayDay(note, 'This link doesn’t lead to a matchup. Try Random or {title-mid|the latest Daily 10}.', latest);
                else if (day && day !== latest) sayDay(note, '{title|That day’s Daily 10} isn’t available. Try Random or {title-mid|the latest Daily 10}.', [day, latest]);
                else {
                    note.textContent = 'The Daily 10 didn’t load. Reload the page to try again.';
                    window.eupoiiaDailyLoadFailures = (window.eupoiiaDailyLoadFailures || 0) + 1;
                    window.dispatchEvent(new Event('eupoiia-daily-load-error'));
                }
                deck.replaceChildren(note);
            });
        }
        var path;
        if (mode === 'daily') {
            path = '/daily?day=' + encodeURIComponent(day) + (seed ? '&seed=' + encodeURIComponent(seed) : '');
        } else if (mode === 'pair') {
            path = '/pair?p=' + encodeURIComponent(query.get('p') || '') + (day ? '&daily=' + encodeURIComponent(day) : '') + (seed ? '&seed=' + encodeURIComponent(seed) : '');
        } else {
            var keep = (first ? [first] : []).concat((recall(KEEP) || '').split(',')).filter(Boolean).slice(0, 3);
            path = '/deck?keep=' + encodeURIComponent(keep.join(','));
        }
        return get(path)
            .then(function (html) {
                var fragment = document.createElement('div'); fragment.innerHTML = html;
                var conflict = fragment.querySelector('[data-daily-conflict]');
                if (conflict && conflict.dataset.seed && seed !== conflict.dataset.seed) {
                    mode = 'daily'; seed = conflict.dataset.seed; day = conflict.dataset.day || day;
                    if (!sharedActive) {
                        query.delete('p'); query.delete('daily'); query.set('d', day); query.set('seed', seed);
                        history.replaceState(null, '', home + 'daily-10/?' + query + location.hash);
                    }
                    startedNotice();
                    return load();
                }
                deck.innerHTML = ''; take(html); shown(); hint();
            }, function () { if (!top() || deck.hasAttribute('data-pending')) deck.innerHTML = offline(); shown(); });
    }

    // Once per browser: wiggle the card and drop a ballot on both sides, to show what the page does.
    function hint() {
        if (reduced || recall(HINTED) || !top()) return;
        remember(HINTED, '1');
        deck.classList.add('hint');
        setTimeout(function () { deck.classList.remove('hint'); }, 1000);
        setTimeout(function () { dropBallot(top(), 'a'); dropBallot(top(), 'b'); }, 300);
    }

    // Touch gestures must read through every visible scroll container before they may drag the card.
    // A mouse or trackpad is a deliberate desktop drag at every viewport size, including on a hybrid laptop.
    function visibleViewport() {
        var view = window.visualViewport;
        var top = view ? Math.max(0, view.offsetTop || 0) : 0;
        var bottom = Math.min(window.innerHeight, view ? (view.offsetTop || 0) + view.height : window.innerHeight);
        return { top: top, bottom: bottom, height: Math.max(0, bottom - top) };
    }
    function contentAtEnd(card) {
        var elements = [card].concat(Array.prototype.slice.call(card.querySelectorAll('*')));
        return elements.every(function (element) {
            if (!element.clientHeight || element.scrollHeight - element.clientHeight <= 2 || !element.getClientRects().length) return true;
            if (!/^(auto|scroll|overlay|hidden)$/.test(getComputedStyle(element).overflowY)) return true;
            return element.scrollHeight - element.clientHeight - Math.max(0, element.scrollTop) <= 2;
        });
    }
    // A closed card that fits the screen drags from wherever the page is scrolled, up to skip as much as sideways to vote.
    // One opened to read more, or taller than the screen, first has to be read down to its bottom.
    function opened(card) { return !!card.querySelector('details[open]'); }
    function mayDrag(card) {
        var view = visibleViewport(), bottom = card.getBoundingClientRect().bottom;
        var fits = !opened(card) && card.offsetHeight <= view.height;
        return (fits || bottom >= view.top && bottom <= view.bottom + 2) && contentAtEnd(card);
    }
    function sizeCard(card) {
        card.classList.toggle('scrollable', card.offsetHeight > visibleViewport().height - 32);
    }
    var cardSizes = new ResizeObserver(function (entries) {
        entries.forEach(function (entry) { sizeCard(entry.target); });
    });
    function watchCards() { cards().forEach(function (card) { sizeCard(card); cardSizes.observe(card); }); }
    new MutationObserver(watchCards).observe(deck, { childList: true });
    window.addEventListener('resize', watchCards);
    deck.addEventListener('toggle', function (event) {
        var card = event.target.closest('.card');
        if (card) { card.classList.toggle('expanded', !!card.querySelector('details[open]')); sizeCard(card); }
    }, true);

    // Capture only an actual drag; taps keep working on every button, summary and link.
    var drag = null, dragged = false;
    // Body-level fixed edges stay at the viewport while the card moves or clips its contents.
    var edgeGlows = {};
    ['left', 'right'].forEach(function (side) {
        var edge = document.createElement('div');
        edge.className = 'swipe-glow swipe-glow-' + side;
        edge.setAttribute('aria-hidden', 'true');
        edge.style.setProperty('--glow-strength', 0);
        document.body.appendChild(edge);
        edgeGlows[side] = edge;
    });
    var feedbackFrame = 0, glowRelease = 0;
    function clearGlow(fade) {
        cancelAnimationFrame(feedbackFrame); feedbackFrame = 0;
        clearTimeout(glowRelease); glowRelease = 0;
        ['left', 'right'].forEach(function (side) {
            var edge = edgeGlows[side];
            edge.classList.toggle('is-releasing', !!fade);
            if (fade) edge.style.opacity = '0';
            else { edge.style.opacity = ''; edge.style.setProperty('--glow-strength', 0); }
        });
        if (fade) glowRelease = setTimeout(function () { clearGlow(); }, 180);
    }
    function threshold(card) { return Math.max(80, card.offsetWidth * 0.28); }  // past this the vote commits
    function lean(card, dx, dy) {
        var sideways = Math.abs(dx) >= Math.abs(dy);
        var progress = sideways ? Math.min(Math.abs(dx) / threshold(card), 1) : 0;
        var strength = 1 - Math.pow(1 - progress, 2);
        edgeGlows.left.style.setProperty('--glow-strength', dx < 0 ? strength : 0);
        edgeGlows.right.style.setProperty('--glow-strength', dx > 0 ? strength : 0);
    }
    function scheduleFeedback() {
        if (feedbackFrame) return;
        feedbackFrame = requestAnimationFrame(function () {
            feedbackFrame = 0;
            if (!drag || drag.state !== 'dragging' || drag.card !== top()) return;
            drag.card.style.transform = reduced ? '' : 'translate(' + drag.dx + 'px, ' + Math.min(drag.dy, 0) + 'px) rotate(' + drag.dx / 25 + 'deg)';
            lean(drag.card, drag.dx, drag.dy);
        });
    }
    function aim(dx, dy, limit) {
        if (-dy > limit && -dy > Math.abs(dx)) return 'skip';
        if (dx > limit) return 'b';
        if (dx < -limit) return 'a';
        return '';
    }
    function readingText(target) {
        // On an opened card a vertical pan in the prose is always reading, even after the card is armed.
        // Picture and control surfaces remain available for the intentional swipe-up shortcut.
        var card = target.closest('.card');
        return !!card && opened(card) && !!target.closest('h3, .gist, .intro');
    }
    var tapPick = null, lastCardScroll = 0;
    function tapSurface(target) {
        if (target.closest('button, .info-text, summary, details')) return null;
        return target.closest('.half > .picture, .half h3');
    }
    document.addEventListener('scroll', function () {
        lastCardScroll = Date.now();
        if (tapPick) tapPick.moved = true;
    }, {capture:true, passive:true});
    deck.addEventListener('pointerdown', function (event) {
        var card = top();
        if (!event.isPrimary || event.button !== 0) return;
        tapPick = null;
        clearGlow();  // every fresh primary gesture starts with both viewport edges dark
        if (!card || busy || !card.contains(event.target)) return;
        if (event.target.closest('.info-text')) return;  // an open (i)'s text is for selecting and reading, never for a swipe; the (i) itself is a button like the rest
        var surface = tapSurface(event.target);
        if (surface) tapPick = {surface:surface, card:card, id:event.pointerId,
            x:event.clientX, y:event.clientY, moved:Date.now()-lastCardScroll<150, complete:false, valid:false};
        var bounds = card.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) return;
        drag = { card: card, id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, dy: 0,
                 eligible: event.pointerType === 'mouse' || mayDrag(card),
                 reading: event.pointerType !== 'mouse' && readingText(event.target),
                 state: 'pending' };
        dragged = false;  // a press only becomes a drag once it moves; until then a tap stays a tap on its button
    });
    function moveDrag(x, y) {
        // A keyboard vote can retire a card while its original finger is still down.
        if (drag.card !== top()) { release({ pointerId: drag.id, type: 'pointercancel' }); return; }
        drag.dx = x - drag.x;
        drag.dy = y - drag.y;
        if (drag.state === 'scroll' || drag.state === 'blocked') return;
        if (drag.state === 'pending' && Math.hypot(drag.dx, drag.dy) >= 10) {
            if ((drag.dy > 0 || drag.reading) && Math.abs(drag.dy) >= Math.abs(drag.dx)) { drag.state = 'scroll'; return; }
            if (!drag.eligible) { drag.state = Math.abs(drag.dy) >= Math.abs(drag.dx) ? 'scroll' : 'blocked'; return; }
            drag.state = 'dragging';
            dragged = true;  // page scrolling is not a card drag and must not suppress its next tap
            drag.card.setPointerCapture(drag.id);
            drag.card.classList.add('dragging');
        }
        if (!dragged) return;
        scheduleFeedback();
    }
    deck.addEventListener('pointermove', function (event) {
        if (tapPick && event.pointerId === tapPick.id && Math.hypot(event.clientX-tapPick.x,event.clientY-tapPick.y)>8) tapPick.moved=true;
        if (drag && event.pointerId === drag.id) moveDrag(event.clientX, event.clientY);
    });
    // Native vertical scrolling stays available for a downward pan and wherever the card may not be dragged.
    // A browser decides to pan on the first moves, before the 10 px that settle the gesture, so an upward press that
    // can still become a skip or a vote holds the page from its first move; this needs a non-passive touch listener.
    function mayClaim(d) {
        if (d.state !== 'pending') return d.state === 'dragging';
        return d.eligible && d.dy < 0 && !(d.reading && -d.dy >= Math.abs(d.dx));
    }
    deck.addEventListener('touchmove', function (event) {
        if (drag && event.touches.length === 1) moveDrag(event.touches[0].clientX, event.touches[0].clientY);
        if (drag && mayClaim(drag) && event.cancelable) event.preventDefault();
    }, { passive: false });
    function release(event) {
        if (tapPick && event.pointerId === tapPick.id) {
            tapPick.complete = true;
            if (event.type !== 'pointerup' || Math.hypot(event.clientX-tapPick.x,event.clientY-tapPick.y)>8) tapPick.moved = true;
            tapPick.valid = event.type === 'pointerup' && !tapPick.moved && tapPick.card === top();
        }
        if (!drag || event.pointerId !== drag.id) return;
        var done = drag;
        drag = null;
        clearGlow(done.state === 'dragging');  // hold the last geometry while a released glow fades
        if (done.card.hasPointerCapture(done.id)) done.card.releasePointerCapture(done.id);
        if (done.state !== 'dragging') return;  // a tap: its click does the work
        done.card.classList.remove('dragging');
        var choice = event.type === 'pointerup' ? aim(done.dx, done.dy, threshold(done.card)) : '';
        if (!choice || !choose(choice, done.card, true)) {  // a short drag snaps back and casts nothing
            if (!reduced && done.card.style.transform) {
                done.card.classList.add('returning');
                clearTimeout(done.card.returningTimer);
                done.card.returningTimer = setTimeout(function () { done.card.classList.remove('returning'); }, 360);
            }
            done.card.style.transform = '';
        }
    }
    deck.addEventListener('touchstart', function (event) {
        if (tapPick && event.touches.length > 1) tapPick.moved = true;
        if (drag && event.touches.length > 1) release({ pointerId: drag.id, type: 'pointercancel' });
        else if (drag && drag.state === 'pending') drag.eligible = drag.eligible && mayDrag(drag.card);
    }, { passive: true });
    deck.addEventListener('pointerup', release);
    deck.addEventListener('pointercancel', release);
    deck.addEventListener('lostpointercapture', function (event) {
        if (drag && event.target === drag.card) release(event);
    });
    deck.addEventListener('dragstart', function (event) { event.preventDefault(); });

    deck.addEventListener('click', function (event) {
        if (dragged) {
            dragged = false;
            if (event.detail !== 0) { event.preventDefault(); return; }  // suppress pointer clicks, preserve keyboard activation
        }
        var surface = tapSurface(event.target);
        if (surface && event.detail !== 0) {
            event.preventDefault();  // the picture's author/license link remains keyboard accessible
            var pick = tapPick; tapPick = null;
            if (pick && pick.complete && pick.valid && pick.surface === surface && pick.card === top()) {
                choose(surface.closest('.half-a') ? 'a' : 'b', pick.card);
            }
            return;
        }
        var button = event.target.closest('[data-choice]');
        if (button) choose(button.dataset.choice, button.closest('.card'));
        var share = event.target.closest('.share');
        if (share) {
            var card = share.closest('.card'), note = card.querySelector('.share-note');
            shareLink({ kind: 'pair', p: card.dataset.pair, daily: card.dataset.day || '', seed: card.dataset.seed || '' }, note);
        }
        var past = event.target.closest('[data-continue]') && event.target.closest('[data-past]');
        if (past) {  // after a shared pair already voted on: on in the mode the service said
            mode = past.dataset.mode || 'infinite';
            day = past.dataset.day || '';
            load();
        }
    });

    function closeResult() {
        dailyPrediction = null;
        modal.hidden = true;
        if (sharedActive) {
            sharedActive = false; sharedOwner = '';
            query.delete('p'); query.delete('c'); query.set('d', day); if (seed) query.set('seed', seed);
            history.replaceState(null, '', location.pathname + '?' + query + location.hash);
            if (deferredOwnResult) { var own = deferredOwnResult; deferredOwnResult = null; showResult(own); }
            else { var first = top(); if (first) first.querySelector('[data-choice]').focus({ preventScroll: true }); }
            return;
        }
        location.href = game.dataset.home + (staticMode ? '?mode=random' : '');
    }
    document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && !modal.hidden) closeResult();
    });
    document.addEventListener('click', function (event) {  // the result modal and its buttons
        if (event.target.closest('.modal-close, [data-play-shared], [data-go-random]') || event.target === modal) closeResult();
        // Play again: the day's next set, in this Daily 10. Its votes keep moving the day's score.
        if (event.target.closest('[data-play-again]') && staticClient && staticClient.again()) { modal.hidden = true; if (window.eupoiiaScore) window.eupoiiaScore.clear(); deck.innerHTML = ''; load(); }
        var shareResult = event.target.closest('[data-share-result]');
        if (shareResult && !shareResult.closest('[data-shared-result]')) {  // only one's own result is shared
            var owner = shareResult.closest('.result-card');
            shareChallenge({ day: owner.dataset.day }, shareResult.parentNode.querySelector('.copied'));
        }
    });

    var KEYS = { ArrowLeft: 'a', ArrowRight: 'b', ArrowDown: 'skip', '=': 'tie', ' ': 'tie' };
    document.addEventListener('keydown', function (event) {
        var choice = KEYS[event.key];
        if (!choice || event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.isComposing) return;
        if (document.getElementById('feedback-modal') && !document.getElementById('feedback-modal').hidden) return;
        if (event.target.closest('.account-menu') || (accountMenu && accountMenu.classList.contains('is-open'))) return;
        if (event.target.closest('input, textarea, select, [contenteditable], details')) return;  // typing, or reading an intro
        if (event.key === ' ' && event.target.closest('button, a')) return;  // Space presses a focused button
        event.preventDefault();
        choose(choice);
    });

    // A signed-in page waits for the account read (1.5 s at most) before its one pick, so the pick already leaves
    // out what the account voted on elsewhere and continues the account's Daily 10. A signed-out page picks at once.
    var firstPick = !staticClient || !(sessionToken() || returningToAccount) ? Promise.resolve()
        : defaultMode ? accountKnown : Promise.race([accountKnown, new Promise(function (resolve) { setTimeout(resolve, 1500); })]);
    function startCards() {
        if (challengeId) return startChallenge();
        if (!sharedOwner) return firstPick.then(function () {
            if (defaultMode && staticClient) {
                // If /me is unavailable, start a fresh Daily 10 rather than treating a
                // cached display identity as an account record or blocking the deck.
                var record;
                if (sessionToken()) record = accountDaily && accountDaily.day === window.eupoiiaStatic.today() ? accountDaily : null;
                else { try { record = JSON.parse(localStorage.getItem('eupoiia-daily-' + window.eupoiiaStatic.today() + '-' + tab)); } catch (e) {} }
                var finished = record && (record.finished || (!sessionToken() && record.done >= 10 && Array.isArray(record.pairs) && new Set((record.voted || []).concat(record.skipped || [])).size >= 10));
                mode = finished ? 'infinite' : 'daily';
                var links = document.querySelectorAll('.tab-group .sub-tabs a');
                if (links.length >= 2) { links[0].removeAttribute('aria-current'); links[1].removeAttribute('aria-current'); links[mode === 'daily' ? 0 : 1].setAttribute('aria-current', 'page'); }
            }
            return load();
        });
        if (staticClient) {
            sharedActive = true; applyShared(null,true);
            staticClient.shared(day,sharedOwner,seed).then(function (html) { if (!sharedFromAccount) applyShared(html,!html); });
            return firstPick.then(function () { return load(); });
        }
        var path = '/result?day=' + encodeURIComponent(day) + '&p=' + encodeURIComponent(sharedOwner) + (seed ? '&seed=' + encodeURIComponent(seed) : '');
        var sharedRequest = staticClient ? staticClient.shared(day,sharedOwner,seed) : send(path).then(function (response) { return response.text(); });
        return sharedRequest.then(function (html) {
            var fragment = document.createElement('div'); fragment.innerHTML = html;
            var shared = fragment.querySelector('[data-shared-result]');
            if (shared) {
                day = shared.dataset.day || day; seed = shared.dataset.seed || seed; showShared(shared);
            } else {
                var missing = document.createElement('div'); missing.className = 'result-card'; missing.dataset.sharedResult = '';
                var message = document.createElement('p'); message.className = 'note'; message.textContent = 'This shared result is unavailable.';
                var play = document.createElement('button'); play.className = 'btn'; play.dataset.playShared = ''; play.textContent = 'Play to find out your own score';
                missing.append(message, play); showShared(missing);
            }
            return load();
        }).catch(function () { if (!staticClient) result.innerHTML = offline(); return load(); });
    }
    if (staticClient) startCards();
    else authenticated.then(startCards);
})();
