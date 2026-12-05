// Host view: the game leader's script and buttons. Redrawn from the state the server sends.
(() => {
  const $ = id => document.getElementById(id);
  const PIN_KEY = 'julsparet.pin';
  const URL_KEY = 'julsparet.baseUrl';

  let state = null;
  let lastAnswers = null;   // who had answered the journey, last time we looked
  let pin = new URLSearchParams(location.search).get('pin') || localStorage.getItem(PIN_KEY) || '';

  // ---- the whistle that sounds when a team locks in its journey answer:
  //      sound/answer.mp3 when the file is there, otherwise a generated one
  let audioCtx = null;
  const soundFile = new Audio('sound/answer.mp3');
  let hasFile = false;
  soundFile.addEventListener('canplaythrough', () => { hasFile = true; });
  soundFile.addEventListener('error', () => { hasFile = false; });
  soundFile.preload = 'auto';

  // Browsers only allow sound after a click on the page: the first click anywhere unlocks it.
  document.addEventListener('click', () => {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  }, true);

  function playWhistle() {
    if (hasFile) { soundFile.currentTime = 0; soundFile.play().catch(synthWhistle); return; }
    synthWhistle();
  }

  // A short steam whistle: two tones a third apart, with a soft start and end.
  function synthWhistle() {
    if (!audioCtx) return;
    const t = audioCtx.currentTime;
    const out = audioCtx.createGain();
    out.gain.value = 0.4;
    out.connect(audioCtx.destination);
    for (const f of [880, 1108]) {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(f, t);
      o.frequency.linearRampToValueAtTime(f * 0.97, t + 0.6);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.5, t + 0.04);
      g.gain.setValueAtTime(0.5, t + 0.45);
      g.gain.linearRampToValueAtTime(0, t + 0.65);
      o.connect(g).connect(out);
      o.start(t); o.stop(t + 0.7);
    }
  }

  $('testSound').addEventListener('click', () => setTimeout(playWhistle, 0));
  $('brand').innerHTML = firMark();

  // ---- connection
  const conn = new signalR.HubConnectionBuilder()
    .withUrl('/hub')
    .withAutomaticReconnect({ nextRetryDelayInMilliseconds: c => Math.min(500 + c.previousRetryCount * 500, 4000) })
    .build();

  // No contact with the server: say so, and stop taps that would be lost.
  const online = ok => { $('conn').hidden = ok; document.body.classList.toggle('offline', !ok); };

  conn.on('state', s => {
    // The whistle sounds when a team sends or changes its journey answer, not when the page
    // is opened in the middle of a journey.
    const answers = s.phase === 'Journey' ? JSON.stringify(s.journeyAnswers || {}) : null;
    if (answers !== null && lastAnswers !== null && answers !== lastAnswers && answers !== '{}') playWhistle();
    lastAnswers = answers;
    state = s;
    draw();
  });
  conn.onreconnecting(() => online(false));
  conn.onreconnected(join);
  conn.onclose(() => { online(false); setTimeout(start, 1500); });

  async function join() {
    for (;;) {
      if (pin && await conn.invoke('JoinHost', pin)) {
        localStorage.setItem(PIN_KEY, pin);
        online(true);
        return;
      }
      pin = prompt('PIN för spelledarvyn (står i serverns konsolfönster):') || '';
      if (!pin) { $('where').textContent = 'Ingen PIN angiven. Ladda om sidan för att försöka igen.'; return; }
    }
  }

  async function start() {
    if (conn.state !== signalR.HubConnectionState.Disconnected) return;
    try { await conn.start(); await join(); }
    catch { online(false); setTimeout(start, 2000); }
  }
  start();

  const send = (method, ...args) => conn.invoke(method, ...args).catch(err => { $('toolMsg').textContent = String(err); });

  // ---- QR codes
  function baseUrl() {
    const typed = $('baseUrl').value.trim().replace(/\/+$/, '');
    if (typed) return typed;
    // Opened by LAN address: that address is the right one. Opened on localhost: use the server's guess.
    return /^(localhost|127\.|\[::1\])/.test(location.hostname) ? (state?.lanUrl || location.origin) : location.origin;
  }
  const teamUrl = t => `${baseUrl()}/?t=${encodeURIComponent(t.token)}`;

  function qrSvg(text) {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }

  $('baseUrl').value = localStorage.getItem(URL_KEY) || '';
  $('baseUrl').addEventListener('input', () => {
    localStorage.setItem(URL_KEY, $('baseUrl').value.trim());
    if (state) draw();
  });

  function showQr(title, url) {
    $('qrName').textContent = title;
    $('qrBig').innerHTML = qrSvg(url);
    $('qrUrl').textContent = url;
    $('qrDialog').showModal();
  }

  // ---- drawing
  const roundLabel = s => `Omgång ${s.roundIndex + 1} av ${s.roundCount}`;
  const withUnit = (q, text) => q.type === 'number' && q.unit ? `${text} ${q.unit}` : text;

  function draw() {
    const s = state;
    if (!$('baseUrl').value) $('baseUrl').placeholder = baseUrl();
    $('undo').disabled = !s.canUndo;
    $('addWrap').hidden = s.phase !== 'Lobby';
    $('teams').innerHTML = teamsHtml(s);
    const [where, main, bar] = screen(s);
    $('where').textContent = where;
    $('main').innerHTML = main;
    $('bar').innerHTML = bar;
  }

  function teamsHtml(s) {
    if (!s.teams.length) return '<p class="muted">Inga lag ännu.</p>';
    return s.teams.map(t => `
      <div class="team-line">
        <div class="who">
          <span class="dot" style="background:${esc(t.color)}"></span>
          <span class="name">${esc(t.name)}</span>
          ${t.connected ? '' : '<span class="mark no">frånkopplad</span>'}
          <span class="score">${t.score} p</span>
        </div>
        <div class="ctl">
          <button class="btn ghost small" data-act="adjust" data-team="${t.id}" data-delta="-1" title="Minus en poäng">−1</button>
          <button class="btn ghost small" data-act="adjust" data-team="${t.id}" data-delta="1" title="Plus en poäng">+1</button>
          <button class="btn ghost small" data-act="qr" data-team="${t.id}" title="Lagets egen QR-kod, för en extra eller utbytt mobil">QR</button>
          ${s.phase === 'Lobby' ? `<button class="btn ghost small" data-act="remove" data-team="${t.id}">Ta bort</button>` : ''}
        </div>
      </div>`).join('');
  }

  const nextBtn = (label, disabled) => `<button class="btn next" data-act="next" ${disabled ? 'disabled' : ''}>${label}</button>`;

  function facit(s) {
    const sc = s.script;
    return sc ? `<div class="card facit"><span class="badge">Facit – bara du ser detta</span>
      <p>Resmål: <b>${esc(sc.destination)}</b></p></div>` : '';
  }

  function cluesHtml(s) {
    return `<ol class="clues">${s.script.clues.map((c, i) =>
      `<li class="${i < s.clueIndex ? 'passed' : i === s.clueIndex ? 'now' : ''}"><span class="pts">${c.points} p</span><span>${esc(c.text)}</span></li>`).join('')}</ol>`;
  }

  // The teams' guesses at the destination. gradable: with Rätt/Fel buttons.
  function journeyHtml(s, answers, gradable) {
    return `<div class="grade">${s.teams.map(t => {
      const a = answers[t.id];
      const buttons = !a ? '' : gradable ? `
        <button class="btn good small ${a.correct === true ? 'on' : ''}" data-act="gradej" data-team="${t.id}" data-ok="1">Rätt</button>
        <button class="btn bad small ${a.correct === false ? 'on' : ''}" data-act="gradej" data-team="${t.id}" data-ok="0">Fel</button>`
        : s.phase === 'Journey' ? '' : mark(a.correct === true);
      return `<div class="line"><span class="dot" style="background:${esc(t.color)}"></span><b>${esc(t.name)}</b>
        <span class="ans">${a ? esc(a.text) : '<span class="muted">– inget svar –</span>'}</span>
        ${a ? `<span class="points">${a.points} p</span>` : ''}${buttons}</div>`;
    }).join('')}</div>`;
  }

  const partial = q => q.type === 'list' || q.type === 'fill';
  const shown = (q, text) => q.type === 'fill' ? text.split('|').map(x => x.trim() || '–').join(' · ') : withUnit(q, text);

  // What the teams wrote on one question. gradable: with Rätt/Fel, or plus and minus where each hit is a point.
  function answersHtml(s, gradable, q, answers) {
    return `<div class="grade">${s.teams.map(t => {
      const a = answers[t.id];
      const points = a && (q.type === 'who' || partial(q)) && a.awarded != null ? `<span class="points">${a.awarded} p</span>` : '';
      const buttons = !a || !gradable ? '' : partial(q) ? `
        <button class="btn ghost small" data-act="award" data-q="${q.index}" data-team="${t.id}" data-points="${(a.awarded || 0) - 1}" title="Ett rätt mindre">−</button>
        <button class="btn ghost small" data-act="award" data-q="${q.index}" data-team="${t.id}" data-points="${(a.awarded || 0) + 1}" title="Ett rätt mer">+</button>` : `
        <button class="btn good small ${a.correct === true ? 'on' : ''}" data-act="grade" data-q="${q.index}" data-team="${t.id}" data-ok="1">Rätt</button>
        <button class="btn bad small ${a.correct === false ? 'on' : ''}" data-act="grade" data-q="${q.index}" data-team="${t.id}" data-ok="0">Fel</button>`;
      return `<div class="line"><span class="dot" style="background:${esc(t.color)}"></span><b>${esc(t.name)}</b>
        <span class="ans">${a ? esc(shown(q, a.text)) : '<span class="muted">– inget svar –</span>'}</span>${points}${buttons}</div>`;
    }).join('')}</div>`;
  }

  const kinds = { choice: 'Flerval', text: 'Fritext', number: 'Närmast vinner', order: 'Rätt ordning', who: 'Vem där?', list: 'Listan', fill: 'Fyll i luckorna' };
  const PH = '<span class="ph">Platshållare – inte en riktig fråga</span>';

  // One part of the round: every question in it with its right answer and what the teams wrote.
  // What the host reads out before a part: the first question's note, when it is an intro.
  function introOf(u) {
    const note = u.questions[0]?.hostNote || '';
    return /^Intro:/.test(note) ? note.replace(/^Intro:\s*/, '') : '';
  }

  function unitCards(s, u, answers, gradable, introShown) {
    const many = u.questions.length > 1;
    const intro = introShown ? '' : introOf(u);
    const head = many || intro ? `<div class="card">${many ? `<span class="badge">${u.questions.length} frågor på en skärm hos lagen</span>
        <h2>${esc(u.name ? u.name + '. ' : '')}${esc(u.title || 'Frågor')}</h2>` : ''}
        ${intro ? `<p class="intro">${esc(intro)}</p>` : ''}</div>` : '';
    return head + u.questions.map(q => {
      const worth = q.type === 'who' ? 'poäng enligt ledtråden' : partial(q) ? `upp till ${q.max} p` : `${q.points} p`;
      const name = many ? esc(u.name || '') + q.label : q.isMusic ? 'Musikfråga' : 'Fråga';
      const clues = q.clues ? `<ol class="clues" style="margin-top:10px">${q.clues.map((c, i) =>
        `<li class="${gradable || q.clueIndex == null ? '' : i < q.clueIndex ? 'passed' : i === q.clueIndex ? 'now' : ''}"><span class="pts">${c.points} p</span><span>${esc(c.text)}</span></li>`).join('')}</ol>` : '';
      const right = q.type === 'fill'
        ? `<div class="rows${(q.slots || []).some(x => (x.label || '').length > 6) ? ' long' : ''}" style="margin:8px 0 10px">${(q.slots || []).map(x => `<div class="row${x.given ? ' given' : ''}"><span class="lab">${esc(x.label)}</span>
            <span class="val">${esc(x.answer || '')}${x.given ? ' <span class="muted">(lagen får den)</span>' : ''}</span></div>`).join('')}</div>`
        : `<p style="margin:6px 0 10px">Rätt svar: <b class="gold">${esc(withUnit(q, q.answer || ''))}</b></p>`;
      return `<div class="card">${q.placeholder ? PH : ''}
        <span class="badge">${[name, q.theme ? esc(q.theme) : '', worth, kinds[q.type] || q.type, q.image ? 'bild' : ''].filter(Boolean).join(' · ')}</span>
        <${many ? 'p class="subq"' : 'h2'}>${esc(q.text)}</${many ? 'p' : 'h2'}>${questionImage(q, false)}${clues}
        ${q.options && q.type === 'choice' ? `<p class="muted" style="margin-top:6px">${q.options.map(esc).join(' · ')}</p>` : ''}
        ${q.hostNote && !(q === u.questions[0] && introOf(u)) ? `<p class="gold" style="margin-top:6px">${esc(q.hostNote.replace(/^Intro:\s*/, ''))}</p>` : ''}
        ${right}${answersHtml(s, gradable, q, answers[q.index] || {})}</div>`;
    }).join('');
  }

  // -> [where we are, main column, bottom bar]
  function screen(s) {
    switch (s.phase) {
      case 'Lobby': {
        if (s.roundCount === 0) {
          return ['Lobby', '<div class="card"><h2>Inga omgångar</h2><p>content/quiz.json har inget resmål med ledtrådar. Rätta filen och tryck "Ladda om frågor".</p></div>', ''];
        }
        const joinQr = `<div class="qr" data-act="joinqr">${qrSvg(baseUrl() + '/')}</div>`;
        if (!s.open) {
          return ['Ingen spelomgång är öppen',
            `<div class="card qr-one">${joinQr}<div>
              <h2>Skapa en spelomgång</h2>
              <p style="margin-top:8px">Lagen kan redan nu skanna QR-koden och hamnar då i en lobby där de väntar. När du trycker på <b>Skapa ny spelomgång</b> dyker den upp hos dem och de kan gå med med ett lagnamn.</p>
              <p class="muted" style="margin-top:8px">${esc(baseUrl())} · ${s.roundCount} omgång(ar) är laddade.</p></div></div>`,
            `<button class="btn next" data-act="newgame">Skapa ny spelomgång</button>`];
        }
        return ['Lobby – lagen går med',
          `<div class="card qr-one">${joinQr}<div>
              <span class="badge">Spelomgången är öppen</span>
              <h2>Skanna och gå med</h2>
              <p style="margin-top:8px">Lagen skannar koden med mobilkameran, väljer ett lagnamn och dyker upp här. Klicka på koden för att visa den stort.</p>
              <p class="muted" style="margin-top:8px">${esc(baseUrl())}</p>
              <h3 style="margin:16px 0 10px">${s.teams.length} lag är med</h3>
              <div class="chips">${s.teams.length ? s.teams.map(t =>
                `<span class="chip"><span class="dot" style="background:${esc(t.color)}"></span>${esc(t.name)}${t.connected ? '' : ' <span class="muted">(frånkopplad)</span>'}</span>`).join('')
                : '<span class="muted">Väntar på första laget…</span>'}</div></div></div>`,
          nextBtn(s.teams.length ? `Starta spelet med ${s.teams.length} lag` : 'Starta spelet', !s.teams.length)];
      }

      case 'RoundIntro':
        return [`${roundLabel(s)} – strax avgång`,
          `${facit(s)}<div class="card"><h2>Vart är vi på väg?</h2>
            <p style="margin-top:8px">${esc(s.script.intro || 'Presentera resan. Första ledtråden är värd 10 poäng.')}</p>
            <p class="muted" style="margin-top:8px">Lagen skriver sitt svar på mobilen när de vill. Svaret låses på poängen som gäller då, och du rättar allt när resan är slut.</p></div>
           <div class="card">${cluesHtml({ ...s, clueIndex: -1 })}</div>`,
          nextBtn(`Avgång – visa första ledtråden (${s.levels[0]} p)`)];

      case 'Journey': {
        const last = s.clueIndex >= s.levels.length - 1;
        const answers = s.journeyAnswers || {};
        const count = Object.keys(answers).length;
        const everyone = s.teams.length > 0 && count === s.teams.length;
        return [`${roundLabel(s)} – resan, ${s.clue.points} poäng`,
          `${facit(s)}<div class="card"><span class="badge">Läs upp ledtråden</span>${cluesHtml(s)}</div>
           <div class="card"><h3 style="margin-bottom:8px">Svar hittills – ${count} av ${s.teams.length} lag</h3>${journeyHtml(s, answers, false)}</div>`,
          nextBtn(last ? 'Stäng resan och rätta' : `Nästa ledtråd (${s.levels[s.clueIndex + 1]} p)`)
            + (everyone && !last ? '<button class="btn ghost" data-act="closejourney">Alla har svarat – stäng resan</button>' : '')];
      }

      case 'JourneyClosed':
        return [`${roundLabel(s)} – rätta resan`,
          `${facit(s)}<div class="card"><h3 style="margin-bottom:8px">Rätta resan</h3>
            <p class="muted" style="margin-bottom:10px">Svar som stämmer exakt med resmålet är redan markerade. Ändra det som behövs – svar utan markering räknas som fel.</p>
            ${journeyHtml(s, s.journeyAnswers || {}, true)}</div>`,
          nextBtn('Avslöja resmålet och dela ut poäng')];

      case 'Revealed':
        return [`${roundLabel(s)} – framme`,
          `<div class="card"><span class="badge">Vi är framme i</span><div class="big">${esc(s.destination)}</div>
</div>
           <div class="card">${journeyHtml(s, s.journeyResults || {}, false)}</div>`,
          nextBtn('Första frågan')];

      case 'Question': {
        const u = s.units[s.current], first = u.questions[0], n = u.questions.length;
        const more = first.type === 'who' && first.levels && first.clueIndex < first.levels.length - 1;
        const done = s.teams.filter(t => (s.answered || {})[t.id] === n).length;
        const last = s.current >= s.unitCount - 1;
        const tally = `${done} av ${s.teams.length} lag har svarat${n > 1 ? ' på allt' : ''}`;
        if (!s.sent) {
          return [`${roundLabel(s)} – del ${s.current + 1} av ${s.unitCount}, läs upp`,
            `<div class="card"><span class="badge">Lagen ser inte detta än · läs upp</span>
               ${introOf(u) ? `<p class="intro">${esc(introOf(u))}</p>` : '<p>Läs upp frågorna. När du är klar skickar du dem till mobilerna.</p>'}</div>
             ${unitCards(s, u, s.answers || {}, false, true)}`,
            nextBtn('Skicka frågorna till mobilerna')];
        }
        return [`${roundLabel(s)} – del ${s.current + 1} av ${s.unitCount}`,
          `${unitCards(s, u, s.answers || {}, false)}
           <p class="muted" style="margin:4px 2px">Lagen kan bläddra tillbaka och ändra sina svar tills omgången stängs. Inget rättas förrän i slutet av kvällen.</p>`,
          nextBtn(more ? `Nästa ledtråd (${first.levels[first.clueIndex + 1]} p)`
            : last ? `Stäng omgången – svaren låses (${tally})` : `Nästa fråga (${tally})`)];
      }

      case 'Standings': {
        const lastRound = s.roundIndex + 1 >= s.roundCount;
        return [`${roundLabel(s)} – omgången är stängd`,
          `<div class="card"><h2>Ställningen efter ${esc(s.destination)}</h2>
            <p class="muted" style="margin-top:6px">Bara poängen från resorna. Svaren på frågorna är låsta och rättas ${lastRound ? 'nu' : 'i slutet av kvällen'}.</p></div>${wagons(s)}`,
          nextBtn(lastRound ? 'Börja rätta frågorna' : 'Nästa omgång')];
      }

      case 'Grading': {
        const g = s.grade, u = g.unit;
        return [`Rättning – ${g.destination}, del ${u.index + 1} av ${g.unitCount}`,
          `<div class="card"><span class="badge">Rättning · omgång ${s.roundIndex + 1} av ${s.roundCount} · ${esc(g.destination)}</span>
            <h3 style="margin:6px 0">Läs upp facit och rätta</h3>
            <p class="muted">Lagen ser rätt svar och sitt eget svar nu. Flerval och exakta träffar är redan markerade; svar utan markering räknas som fel.</p></div>
           ${unitCards(s, u, s.answers || {}, true)}`,
          nextBtn('Dela ut poängen och gå vidare')];
      }

      case 'Final': {
        const top = Math.max(...s.teams.map(t => t.score));
        const winners = s.teams.filter(t => t.score === top).map(t => t.name).join(' och ');
        return ['Slutresultat',
          `<div class="card center"><span class="badge">Vinnare</span><div class="big">${esc(winners)}</div></div>${wagons(s)}`, ''];
      }
    }
    return ['', '', ''];
  }

  // ---- input
  document.addEventListener('click', async e => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const team = el.dataset.team;
    switch (el.dataset.act) {
      case 'next': send('Next'); break;
      case 'undo': send('Undo'); break;
      case 'closejourney': send('CloseJourney'); break;
      case 'gradej': send('GradeJourney', team, el.dataset.ok === '1'); break;
      case 'grade':
        send('Grade', Number(el.dataset.q), team, el.dataset.ok === '1');
        break;
      case 'award':
        send('SetAwarded', Number(el.dataset.q), team, Number(el.dataset.points));
        break;
      case 'adjust': send('AdjustScore', team, Number(el.dataset.delta)); break;
      case 'qr': {
        const t = teamOf(state, team);
        if (t) showQr(t.name, teamUrl(t));
        break;
      }
      case 'joinqr': showQr('Skanna för att gå med', baseUrl() + '/'); break;
      case 'export': location.href = '/export?pin=' + encodeURIComponent(pin); break;
      case 'newgame':
        if (!state.teams.length || confirm('Starta en ny spelomgång? Alla lag och poäng tas bort.')) send('NewGame');
        break;
      case 'remove':
        if (confirm(`Ta bort ${teamOf(state, team)?.name}?`)) send('RemoveTeam', team);
        break;
      case 'reset':
        if (confirm('Nollställa alla poäng och gå tillbaka till lobbyn? Lagen finns kvar.')) send('ResetGame');
        break;
      case 'reload': {
        const error = await send('ReloadContent');
        $('toolMsg').textContent = error ? `quiz.json kunde inte läsas: ${error}` : 'Frågorna är omladdade.';
        break;
      }
    }
  });

  $('addTeam').addEventListener('submit', e => {
    e.preventDefault();
    send('AddTeam', $('teamName').value);
    $('teamName').value = '';
    $('teamName').focus();
  });
})();
