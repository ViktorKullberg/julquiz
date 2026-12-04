// Team view. A phone starts in the lobby, signs its team up with a name, and from then on
// draws whatever state the server sends.
(() => {
  const $ = id => document.getElementById(id);
  const TOKEN_KEY = 'julsparet.token';

  // The token is what makes this phone its team. It is kept so a reload or a woken phone is
  // still the same team. (?t= is the host's per-team QR code, for a second or replaced phone.)
  const fromUrl = new URLSearchParams(location.search).get('t');
  if (fromUrl) save(fromUrl);
  let token = fromUrl || load();

  let state = null;       // the game, once this phone is in a team
  let lobby = null;       // what a phone without a team sees
  let screenKey = null;
  let shownClue = null;   // the clue the journey screen is showing
  let orderPick = [];     // the items tapped so far in an "order" question
  let viewUnit = 0;       // the part of the round this phone is looking at
  let seenCurrent = null; // the part the host had open, last time we looked
  let placeKey = null;
  let shownWho = null;    // the clue a "who" question is showing

  function load() { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } }
  function save(t) { try { localStorage.setItem(TOKEN_KEY, t); } catch { /* private mode */ } }
  function forget() {
    token = null; state = null; screenKey = null;
    try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
  }

  // ---- viewport: keep the layout inside what is actually visible (address bar, keyboard)
  function fitViewport() {
    const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    // Some browsers report 0 before the first layout: then the CSS default (100dvh) stands.
    if (!(h > 200)) { document.documentElement.style.removeProperty('--app-h'); return; }
    document.documentElement.style.setProperty('--app-h', h + 'px');
    window.scrollTo(0, 0);
  }
  if (window.visualViewport) window.visualViewport.addEventListener('resize', fitViewport);
  window.addEventListener('orientationchange', fitViewport);
  window.addEventListener('resize', fitViewport);
  fitViewport();

  // ---- connection
  const conn = new signalR.HubConnectionBuilder()
    .withUrl('/hub')
    .withAutomaticReconnect({ nextRetryDelayInMilliseconds: c => Math.min(500 + c.previousRetryCount * 500, 4000) })
    .build();

  // No contact with the server: say so, and stop taps that would be lost.
  const online = ok => { $('conn').hidden = ok; document.body.classList.toggle('offline', !ok); };

  conn.on('state', s => { if (!token) return; state = s; draw(); });
  conn.on('lobby', l => { lobby = l; if (!state) drawLobby(); });
  // The team is gone (removed, or the host started a new game): back to the lobby.
  conn.on('removed', () => { forget(); enter().catch(() => {}); });
  conn.onreconnecting(() => { online(false); });
  conn.onreconnected(() => enter().catch(() => {}));
  conn.onclose(() => { online(false); setTimeout(start, 1500); });

  // Into the team when this phone has one, otherwise into the lobby.
  async function enter() {
    online(true);
    if (token) {
      if (await conn.invoke('JoinTeam', token)) { resendSubs(); return; }
      forget(); // the token belongs to an earlier game
    }
    lobby = await conn.invoke('WatchLobby');
    drawLobby();
  }

  async function start() {
    if (conn.state !== signalR.HubConnectionState.Disconnected) return;
    try { await conn.start(); await enter(); }
    catch { online(false); setTimeout(start, 2000); }
  }

  // A phone that slept has a dead socket: reconnect the moment it is looked at again.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) start(); });
  start();

  // ---- the lobby
  function drawLobby() {
    const l = lobby;
    if (!l) return;
    $('head').innerHTML = `${firMark()}<span class="name">${esc(l.title)}</span>`;

    const mode = l.joinable ? 'join' : l.open ? 'started' : 'waiting';
    // Redrawn only when the mode changes: another team joining must not wipe a half-typed name.
    if (screenKey !== 'lobby:' + mode) {
      screenKey = 'lobby:' + mode;
      const [stage, actions] = lobbyScreen(mode);
      $('stage').innerHTML = stage;
      $('actions').innerHTML = actions;
    }
    const list = $('lobbyTeams');
    if (list) {
      list.innerHTML = l.teams.length
        ? l.teams.map(t => `<span class="chip"><span class="dot" style="background:${esc(t.color)}"></span>${esc(t.name)}</span>`).join('')
        : '<span class="muted">Inga lag ännu – bli först!</span>';
    }
  }

  function lobbyScreen(mode) {
    const train = `<div class="train-wrap">${trainSvg('idle', '')}</div>`;
    if (mode === 'waiting') {
      return [`${train}<div class="card center"><span class="badge">Välkommen</span>
        <h2>Väntar på spelledaren</h2>
        <p class="muted" style="margin-top:8px">Så fort spelledaren öppnar en spelomgång dyker den upp här. Ni behöver inte ladda om sidan.</p></div>`, ''];
    }
    if (mode === 'started') {
      return [`${train}<div class="card center"><span class="badge">Tåget har gått</span>
        <h2>Spelet är redan igång</h2>
        <p class="muted" style="margin-top:8px">Ska ni in i ett lag som redan spelar? Be spelledaren visa lagets QR-kod.</p></div>`, ''];
    }
    return [`${train}<div class="card center"><span class="badge">Spelomgången är öppen</span>
        <h2>Gå med med ert lag</h2>
        <p class="muted" style="margin-top:8px">En mobil per lag räcker. Välj ett lagnamn här nedanför.</p></div>
      <div class="card"><h3 style="margin-bottom:10px">Lag som är med</h3><div class="chips" id="lobbyTeams"></div></div>`,
      `<div class="sent error" id="joinError"></div>
       <form class="answer-row" id="joinForm" autocomplete="off">
         <input id="teamName" type="text" maxlength="24" placeholder="Lagnamn" enterkeyhint="go" autocapitalize="words">
         <button class="btn" type="submit">Gå med</button></form>`];
  }

  // ---- the game
  function draw() {
    const s = state;
    const me = teamOf(s, s.me);
    if (!me) return;

    $('head').innerHTML = `<span class="dot" style="background:${esc(me.color)}"></span>
      <span class="name">${esc(me.name)}</span><span class="score">${me.score} p</span>`;

    // The phone follows the host to a newly opened part, and is otherwise left where the team put it.
    if (s.phase === 'Question') {
      const now = s.roundIndex + ':' + s.current;
      if (now !== seenCurrent) { seenCurrent = now; viewUnit = s.current; }
      viewUnit = Math.max(0, Math.min(viewUnit, s.units.length - 1));
    } else seenCurrent = null;

    // Redraw the screen only when it really is another screen: a broadcast caused by another
    // team, or the next clue arriving, must not wipe a half-typed answer.
    const whole = ['Lobby', 'Standings', 'Final', 'Revealed', 'JourneyClosed', 'Grading'].includes(s.phase);
    const place = [s.phase, s.roundIndex, s.phase === 'Question' ? viewUnit : s.grade?.unit.index].join('|');
    const key = place + '|' + (whole ? JSON.stringify([s.teams, s.myJourney, s.answers]) : '');
    if (key !== screenKey) {
      flush();
      screenKey = key;
      shownClue = null;
      shownWho = null;
      orderPick = [];
      const [stage, actions] = screen(s, me);
      $('stage').innerHTML = stage;
      $('actions').innerHTML = actions;
      if (place !== placeKey) $('stage').scrollTop = 0;
      placeKey = place;
    }
    refresh(s);
  }

  // The things that change without the screen changing.
  function refresh(s) {
    if (s.phase === 'Journey') {
      if (shownClue !== s.clueIndex) {
        shownClue = s.clueIndex;
        $('trainBox').innerHTML = trainSvg('moving', s.clue.points);
        $('levelsBox').innerHTML = levelChips(s);
        $('clueBox').innerHTML = `<span class="badge">${s.clue.points} poäng</span><p>${esc(s.clue.text)}</p>`;
      }
      const mine = s.myJourney;
      $('journeyBtn').textContent = `${mine ? 'Byt svar' : 'Svara'} · ${s.clue.points} p`;
      $('journeyMine').hidden = !mine;
      if (mine) {
        $('journeyMine').innerHTML = `Ert svar: <b>${esc(mine.text)}</b> – låst på ${mine.points} poäng.`
          + (mine.points > s.clue.points ? ` <span class="muted">Byter ni nu gäller ${s.clue.points} poäng.</span>` : '');
      }
      const who = s.journeyAnswered || [];
      $('journeyWho').innerHTML = who.map(a => {
        const t = teamOf(s, a.teamId);
        return t ? `<span class="chip"><span class="dot" style="background:${esc(t.color)}"></span>${esc(t.name)} · ${a.points} p</span>` : '';
      }).join('');
      return;
    }

    if (s.phase !== 'Question') return;
    const u = s.units[viewUnit], mine = s.myAnswers || {};
    const text = i => mine[i]?.text || '';
    document.querySelectorAll('.option[data-q]').forEach(b => b.classList.toggle('chosen', text(b.dataset.q) === b.dataset.value));

    for (const q of u.questions) {
      // Another phone in the team may have written it: show that, unless this phone is typing here.
      const inputs = fieldsOf(q.index);
      if (inputs.length && !inputs.some(i => i.dataset.dirty || document.activeElement === i)) {
        const parts = splitAnswer(q.type, text(q.index));
        inputs.forEach((i, n) => { if (i.value !== (parts[n] || '')) i.value = parts[n] || ''; });
        const saved = $('saved' + q.index);
        if (saved) { saved.textContent = text(q.index) ? 'Sparat' : ''; saved.classList.remove('error'); }
      }

      // "Vem där?": the next clue arrives without touching the answer field.
      if (q.type === 'who' && q.clue && $('whoClue')) {
        if (shownWho !== q.clueIndex) {
          shownWho = q.clueIndex;
          $('whoLevels').innerHTML = levelChips({ levels: q.levels, clueIndex: q.clueIndex });
          $('whoClue').innerHTML = `<span class="badge">${q.clue.points} poäng</span><p>${esc(q.clue.text)}</p>`;
        }
        const a = mine[q.index];
        $('whoBtn').textContent = `${a ? 'Byt svar' : 'Svara'} · ${q.clue.points} p`;
        $('whoMine').textContent = a ? `Inskickat: ${a.text} – låst på ${a.awarded} poäng` : '';
      }
      if (q.type === 'order' && $('orderSent')) $('orderSent').textContent = text(q.index) ? `Inskickat: ${text(q.index)}` : '';
    }

    const done = u.questions.filter(q => text(q.index)).length;
    $('unitCount').innerHTML = `<b>Del ${viewUnit + 1} av ${s.unitCount}</b><br>${done} av ${u.questions.length} besvarade`;
    $('prevUnit').disabled = viewUnit <= 0;
    $('nextUnit').disabled = viewUnit >= s.units.length - 1;
  }

  const train = (mode, label) => `<div class="train-wrap">${trainSvg(mode, label)}</div>`;
  const roundLabel = s => `Omgång ${s.roundIndex + 1} av ${s.roundCount}`;
  const withUnit = (q, text) => q.type === 'number' && q.unit ? `${text} ${q.unit}` : text;

  function screen(s, me) {
    switch (s.phase) {
      case 'Lobby':
        return [`${train('idle', '')}
          <div class="card center"><span class="badge">Välkommen ombord</span>
            <h2>${esc(me.name)}</h2><p class="muted" style="margin-top:8px">Ni är med! Tåget avgår när spelledaren startar. Håll mobilen redo.</p></div>
          ${wagons(s, true)}`, ''];

      case 'RoundIntro':
        return [`${train('idle', '?')}
          <div class="card center"><span class="badge">${roundLabel(s)}</span>
            <h2>Vart är vi på väg?</h2>
            <p class="muted" style="margin-top:8px">Ledtrådarna börjar på 10 poäng och sjunker. Skriv ert svar när ni tror att ni vet: det låses på poängen som gäller just då.</p></div>`, ''];

      case 'Journey':
        // Filled in by refresh(), so the next clue can arrive without touching the answer field.
        return [`<div class="train-wrap" id="trainBox"></div><div id="levelsBox"></div>
          <div class="card" id="clueBox"></div>
          <div class="strip" id="journeyMine" hidden></div>
          <div class="chips" id="journeyWho"></div>`,
          `<div class="sent error" id="journeyError"></div>
           <form class="answer-row" id="journeyForm" autocomplete="off">
             <input id="journeyAnswer" type="text" maxlength="80" placeholder="Vart är vi på väg?" enterkeyhint="send" autocapitalize="words">
             <button class="btn" type="submit" id="journeyBtn">Svara</button></form>`];

      case 'JourneyClosed':
        return [`${train('idle', '')}
          <div class="card center"><span class="badge">Resan är slut</span>
            <h2>${s.myJourney ? `Ert svar: ${esc(s.myJourney.text)}` : 'Ni svarade inte'}</h2>
            ${s.myJourney ? `<p style="margin-top:8px">Låst på ${s.myJourney.points} poäng.</p>` : ''}
            <p class="muted" style="margin-top:8px">Spelledaren rättar…</p></div>`, ''];

      case 'Revealed': {
        const results = s.journeyResults || {};
        const mine = results[s.me];
        return [`${train('idle', '')}
          <div class="card center"><span class="badge">Vi är framme i</span>
            <div class="big">${esc(s.destination)}</div>
            <p style="margin-top:10px">${mine?.correct === true ? `Rätt! +${mine.points} poäng`
              : mine ? 'Tyvärr, fel resmål' : 'Ni svarade inte'}</p>
            ${s.fact ? `<p class="muted" style="margin-top:8px">${esc(s.fact)}</p>` : ''}</div>
          <div class="card result-list">${s.teams.map(t => {
            const a = results[t.id];
            return `<div class="res"><span class="dot" style="background:${esc(t.color)}"></span>
              <div class="who"><b>${esc(t.name)}</b><span class="ans">${a ? `${esc(a.text)} · ${a.points} p` : 'Inget svar'}</span></div>
              ${mark(a?.correct === true)}</div>`;
          }).join('')}</div>`, ''];
      }

      case 'Question':
        return unitScreen(s);

      case 'Standings':
        return [`${train('idle', '')}
          <div class="card center"><span class="badge">${roundLabel(s)} klar</span><h2>Svaren är låsta</h2>
            <p class="muted" style="margin-top:8px">Frågorna rättas i slutet av kvällen. Än så länge syns bara poängen från resorna.</p></div>${wagons(s)}`, ''];

      case 'Grading':
        return gradingScreen(s);

      case 'Final': {
        const top = Math.max(...s.teams.map(t => t.score));
        const winners = s.teams.filter(t => t.score === top).map(t => t.name).join(' och ');
        return [`${train('idle', '')}
          <div class="card center"><span class="badge">Slutstation</span>
            <div class="big">${esc(winners)}</div><p style="margin-top:8px">vinner JulSpåret. God jul!</p></div>${wagons(s)}`, ''];
      }
    }
    return ['', ''];
  }

  // ---- the questions: one part of the round on screen, a single question or several that share a number
  const PH = '<span class="ph">Platshållare – inte en riktig fråga</span>';
  const partial = q => q.type === 'list' || q.type === 'fill';
  const worth = q => q.type === 'who' ? '' : partial(q) ? `upp till ${q.max} p` : `${q.points} p`;
  const kindName = q => q.isMusic ? 'Musikfråga' : q.type === 'who' ? 'Vem där?' : 'Fråga';
  const subBadge = (u, q) => `${q.placeholder ? PH : ''}<span class="badge">${[
    q.label ? esc(u.name || '') + q.label : kindName(q),
    q.theme && (!q.label || q.theme !== u.title) ? esc(q.theme) : '',
    worth(q)].filter(Boolean).join(' · ')}</span>`;
  const shown = (q, text) => q.type === 'fill' ? text.split('|').map(x => x.trim() || '–').join(' · ') : withUnit(q, text);

  function unitScreen(s) {
    const u = s.units[viewUnit], mine = s.myAnswers || {}, live = viewUnit === s.current;
    const head = u.questions.length > 1 ? `<div class="card"><span class="badge">${esc(u.title || 'Frågor')}</span>
        <h2>${u.questions.length} frågor på en gång</h2>
        <p class="muted" style="margin-top:6px">Svara i vilken ordning ni vill. Ni kan bläddra tillbaka och ändra tills omgången stängs.</p></div>` : '';
    const cards = u.questions.map(q => `<div class="card sub">${subBadge(u, q)}<p class="subq">${esc(q.text)}</p>
      ${questionImage(q, live)}${q.isMusic ? '<p class="muted" style="margin-bottom:8px">Lyssna på musiken!</p>' : ''}${control(q, mine[q.index], live)}</div>`).join('');
    return [head + cards, `<div class="unit-nav"><button class="btn ghost" id="prevUnit">‹ Förra</button>
      <span id="unitCount"></span><button class="btn ghost" id="nextUnit">Nästa ›</button></div>`];
  }

  function control(q, a, live) {
    const saved = `<div class="saved" id="saved${q.index}"></div>`;
    const field = (kind, more) => `<input class="sub-input" data-q="${q.index}" data-kind="${kind}" type="text" autocomplete="off" enterkeyhint="done" ${more}>`;
    switch (q.type) {
      case 'choice':
        return `<div class="options">${(q.options || []).map(o =>
          `<button class="option" data-q="${q.index}" data-value="${esc(o)}">${esc(o)}</button>`).join('')}</div>`;
      case 'order':
        return `<p class="muted" style="margin-bottom:8px">Tryck på alternativen i rätt ordning.</p>
          <div class="options">${(q.options || []).map(o =>
            `<button class="order-item" data-q="${q.index}" data-value="${esc(o)}"><span class="num"></span>${esc(o)}</button>`).join('')}
            <button class="btn ghost" id="orderReset">Börja om</button></div><div class="saved" id="orderSent"></div>`;
      case 'who':
        // Answered while its clues are read out; afterwards it is only shown.
        if (!live || !q.clue) return `<p>${a ? `Ert svar: <b>${esc(a.text)}</b> – låst på ${a.awarded} poäng` : 'Ni svarade inte.'}</p>`;
        return `<p class="muted" style="margin-bottom:8px">Ledtrådarna blir lättare och poängen färre. Svara när ni vet.</p>
          <div id="whoLevels"></div><div class="who-clue" id="whoClue"></div><div class="saved" id="whoMine"></div>
          <div class="sent error" id="whoError"></div>
          <form class="answer-row" id="whoForm" data-q="${q.index}" autocomplete="off">
            <input id="whoAnswer" type="text" maxlength="120" placeholder="Vem eller vad?" enterkeyhint="send" autocapitalize="words">
            <button class="btn" type="submit" id="whoBtn">Svara</button></form>`;
      case 'list':
        return `<p class="muted" style="margin-bottom:8px">Ett svar per rad. Ett poäng per rätt.</p>
          <ol class="rows">${Array.from({ length: q.max }, () => `<li>${field('list', 'maxlength="40" autocapitalize="words"')}</li>`).join('')}</ol>${saved}`;
      case 'fill':
        return `<p class="muted" style="margin-bottom:8px">Fyll i de tomma raderna. Ett poäng per rätt.</p>
          <div class="rows">${(q.slots || []).map(x => `<div class="row${x.given ? ' given' : ''}"><span class="lab">${esc(x.label)}</span>
            ${x.given ? `<span class="val">${esc(x.answer || '')}</span>` : field('fill', 'maxlength="60" autocapitalize="sentences"')}</div>`).join('')}</div>${saved}`;
      case 'number':
        return field('number', `maxlength="20" inputmode="decimal" placeholder="Ert tal${q.unit ? ` (${esc(q.unit)})` : ''} – närmast vinner"`) + saved;
      default:
        return field('text', 'maxlength="200" autocapitalize="sentences" placeholder="Ert svar"') + saved;
    }
  }

  // A written answer may be spread over several fields: the rows of a list, the gaps of a fill-in.
  const fieldsOf = index => [...document.querySelectorAll(`.sub-input[data-q="${index}"]`)];
  function joinAnswer(kind, inputs) {
    if (kind === 'list') return inputs.map(i => i.value.replace(/[;,|]/g, ' ').trim()).filter(Boolean).join('; ');
    if (kind === 'fill') return inputs.map(i => i.value.replace(/\|/g, ' ').trim()).join(' | ');
    return inputs[0].value;
  }
  function splitAnswer(kind, text) {
    if (kind === 'list') return text.split(';').map(x => x.trim()).filter(Boolean);
    if (kind === 'fill') return text.split('|').map(x => x.trim());
    return [text];
  }

  // It is saved a moment after the typing stops, and when the field is left.
  const timers = {};
  async function saveQ(index) {
    clearTimeout(timers[index]);
    const inputs = fieldsOf(index);
    if (!inputs.length) return;
    const kind = inputs[0].dataset.kind, sent = joinAnswer(kind, inputs);
    const note = (text, error) => {
      const saved = $('saved' + index), now = fieldsOf(index);
      if (!saved || !now.length || joinAnswer(kind, now) !== sent) return; // typed on since, or another screen
      saved.textContent = text;
      saved.classList.toggle('error', error);
    };
    try {
      const ok = await conn.invoke('SubmitAnswer', Number(index), sent);
      const now = fieldsOf(index);
      if (ok && now.length && joinAnswer(kind, now) === sent) now.forEach(i => delete i.dataset.dirty);
      note(ok ? (sent.replace(/[|\s]/g, '') ? 'Sparat' : '') : kind === 'number' ? 'Skriv ett tal, till exempel 190.' : 'Inte sparat. Omgången kan vara stängd.', !ok);
    } catch {
      note('Ingen kontakt. Svaret skickas när ni är tillbaka.', true);
    }
  }
  const dirtyOnes = () => [...new Set([...document.querySelectorAll('.sub-input[data-dirty]')].map(i => i.dataset.q))];
  // Before the screen is replaced: send what is typed but not yet saved.
  function flush() { dirtyOnes().forEach(saveQ); }
  // Back after a lost connection: send what was typed meanwhile.
  function resendSubs() { setTimeout(flush, 300); }

  document.addEventListener('input', e => {
    const input = e.target.closest?.('.sub-input');
    if (!input) return;
    const index = input.dataset.q;
    input.dataset.dirty = '1';
    const saved = $('saved' + index);
    if (saved) { saved.textContent = 'Sparar…'; saved.classList.remove('error'); }
    clearTimeout(timers[index]);
    timers[index] = setTimeout(() => saveQ(index), 700);
  });
  document.addEventListener('change', e => { const input = e.target.closest?.('.sub-input'); if (input && input.dataset.dirty) saveQ(input.dataset.q); });
  document.addEventListener('keydown', e => {
    const input = e.key === 'Enter' && e.target.closest?.('.sub-input');
    if (!input) return;
    // Enter goes to the next row of the same question, and leaves the last one.
    const rows = fieldsOf(input.dataset.q), next = rows[rows.indexOf(input) + 1];
    if (next) next.focus(); else input.blur();
  });

  // ---- the end of the evening: the host goes through every part, and the points are dealt
  function gradingScreen(s) {
    const g = s.grade, u = g.unit, all = s.answers || {};
    const got = (q, a) => a && a.correct === true ? (a.awarded ?? q.points) : 0;
    const total = id => u.questions.reduce((sum, q) => sum + got(q, (all[q.index] || {})[id]), 0);
    const verdict = (q, a) => !a ? ''
      : a.correct == null ? '<span class="mark wait">Rättas…</span>'
      : partial(q) || q.type === 'who' ? `<span class="mark ${got(q, a) ? 'ok' : 'no'}">${got(q, a)} p</span>` : mark(a.correct === true);
    const right = q => q.type === 'fill'
      ? `<div class="rows">${(q.slots || []).map(x => `<div class="row${x.given ? ' given' : ''}"><span class="lab">${esc(x.label)}</span><span class="val">${esc(x.answer || '')}</span></div>`).join('')}</div>`
      : `<p>Rätt svar: <b>${esc(withUnit(q, q.answer || ''))}</b></p>`;
    return [`<div class="card center"><span class="badge">Rättning · ${esc(g.destination)} · Del ${u.index + 1} av ${g.unitCount}</span>
        <h2>${esc(u.title || 'Frågor')}</h2><p class="muted" style="margin-top:6px">Poängen delas ut när spelledaren går vidare.</p></div>
      ${u.questions.map(q => {
        const a = (all[q.index] || {})[s.me];
        return `<div class="card sub">${subBadge(u, q)}<p class="subq">${esc(q.text)}</p>${questionImage(q, false)}${right(q)}
          <div class="res" style="margin-top:8px"><div class="who"><span class="ans">${a ? 'Ert svar: ' + esc(shown(q, a.text)) : 'Inget svar'}</span></div>${verdict(q, a)}</div></div>`;
      }).join('')}
      <div class="card result-list">${s.teams.map(t => `<div class="res"><span class="dot" style="background:${esc(t.color)}"></span>
        <div class="who"><b>${esc(t.name)}</b></div><span class="mark ${total(t.id) ? 'ok' : 'no'}">+${total(t.id)} p</span></div>`).join('')}</div>`, ''];
  }

  // ---- input
  document.addEventListener('click', e => {
    if (e.target.closest('#prevUnit')) { viewUnit--; draw(); return; }
    if (e.target.closest('#nextUnit')) { viewUnit++; draw(); return; }

    // A second tap on the chosen option takes the answer back.
    const option = e.target.closest('.option[data-q]');
    if (option) {
      if (navigator.vibrate) navigator.vibrate(20);
      const taken = option.classList.contains('chosen');
      conn.invoke('SubmitAnswer', Number(option.dataset.q), taken ? '' : option.dataset.value).catch(() => {});
      return;
    }

    // An "order" question: each tap takes the next place; when all are placed it is sent.
    const item = e.target.closest('.order-item');
    if (item) {
      if (orderPick.includes(item.dataset.value)) return;
      orderPick.push(item.dataset.value);
      paintOrder();
      const total = document.querySelectorAll('.order-item').length;
      if (orderPick.length === total) conn.invoke('SubmitAnswer', Number(item.dataset.q), orderPick.join(' › ')).catch(() => {});
      return;
    }
    if (e.target.closest('#orderReset')) { orderPick = []; paintOrder(); }
  });

  function paintOrder() {
    document.querySelectorAll('.order-item').forEach(b => {
      const at = orderPick.indexOf(b.dataset.value);
      b.classList.toggle('picked', at >= 0);
      b.querySelector('.num').textContent = at >= 0 ? at + 1 : '';
    });
  }

  document.addEventListener('submit', async e => {
    if (e.target.id === 'journeyForm') {
      e.preventDefault();
      const input = $('journeyAnswer');
      const text = input.value.trim();
      if (!text) return;
      try {
        if (await conn.invoke('SubmitJourney', text)) { input.value = ''; input.blur(); $('journeyError').textContent = ''; }
        else $('journeyError').textContent = 'Svaret kom inte in. Försök igen.';
      } catch { $('journeyError').textContent = 'Ingen kontakt med spelledaren. Försök igen.'; }
      return;
    }

    if (e.target.id === 'whoForm') {
      e.preventDefault();
      const input = $('whoAnswer');
      const text = input.value.trim();
      if (!text) return;
      try {
        if (await conn.invoke('SubmitAnswer', Number(e.target.dataset.q), text)) { input.value = ''; input.blur(); $('whoError').textContent = ''; }
        else $('whoError').textContent = 'Svaret kom inte in. Försök igen.';
      } catch { $('whoError').textContent = 'Ingen kontakt med spelledaren. Försök igen.'; }
      return;
    }

    if (e.target.id === 'joinForm') {
      e.preventDefault();
      const input = $('teamName');
      const button = e.target.querySelector('button');
      button.disabled = true;
      try {
        const result = await conn.invoke('CreateTeam', input.value);
        if (result.token) {
          input.blur();
          token = result.token;
          save(token);
          await enter();
          return;
        }
        $('joinError').textContent = result.error || 'Det gick inte att gå med.';
      } catch {
        $('joinError').textContent = 'Ingen kontakt med spelledaren. Försök igen.';
      }
      button.disabled = false;
    }
  });
})();
