(function () {
    'use strict';
    var button = document.getElementById('feedback-toggle'), modal = document.getElementById('feedback-modal');
    var form = document.getElementById('feedback-form'), message = document.getElementById('feedback-message');
    var thanks = document.getElementById('feedback-thanks'), error = document.getElementById('feedback-error');
    var sending = false;
    function close() { modal.hidden = true; button.focus(); }
    button.addEventListener('click', function () {
        form.reset(); form.hidden = false; thanks.hidden = true; error.textContent = '';
        modal.hidden = false; message.focus();
    });
    modal.querySelector('.feedback-close').addEventListener('click', close);
    modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !modal.hidden) { e.preventDefault(); close(); } });
    form.addEventListener('submit', async function (e) {
        e.preventDefault(); if (sending) return;
        if (!message.value.trim()) { error.textContent = 'Please enter your feedback.'; message.focus(); return; }
        sending = true; form.querySelector('[type=submit]').disabled = true; error.textContent = '';
        var data = new URLSearchParams(new FormData(form)); data.set('path', location.pathname);
        try { data.set('session', sessionStorage.getItem('cgi_tab') || ''); } catch (_) {}
        try {
            var response = await fetch(document.getElementById('game').dataset.api + '/feedback', {method: 'POST', body: data});
            if (!response.ok) throw new Error();
            form.hidden = true; thanks.hidden = false;
        } catch (_) { error.textContent = 'Could not send feedback. Please try again.'; }
        finally { sending = false; form.querySelector('[type=submit]').disabled = false; }
    });
}());
